import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService, type Actor } from '../audit/audit.service.js';
import { Clock } from '../clock.js';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import {
  ArtifactSchema,
  SAFETY_TOPICS,
  scenarioStatus,
  sha256,
  stableJson,
  type Artifact,
  type ArtifactAttempt,
  type ArtifactScenario,
} from './artifact.js';
import { compareRuns, type RunData } from './compare.js';
import { failureClasses, FAILURE_CLASSES, groupFailures, type FailureClass } from './failures.js';
import { categoryCounts, countsOf, METRICS_VERSION, metricsOf, type Metric } from './metrics.js';
import { redactDeep } from './redact.js';
import { releaseAdvice } from './release.js';
import { COVERAGE_GAPS, safetyFacts, safetyVerdict, scenarioSafety, unrequestedChange, type ScenarioData } from './safety.js';

type RunRow = Prisma.EvaluationRunGetPayload<object>;
type Db = PrismaClient | Prisma.TransactionClient;

export interface RunFilter {
  model?: string;
  provider?: string;
  promptVariant?: string;
  promptHash?: string;
  from?: string;
  to?: string;
}

export interface ResultFilter {
  status?: string;
  category?: string;
  severity?: string;
  safety?: boolean;
}

/** Runs the overview's charts and the failure page look back over. */
const HISTORY = 50;

const notFound = (what: string) => httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${what} was not found.`);

/**
 * Imported eval runs: storing them, and answering the dashboard's questions about them.
 * It never runs an evaluation: that happens on a developer's machine or in CI, against a
 * separate database, and only the finished file comes here.
 */
@Injectable()
export class EvaluationsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  // --- Importing --------------------------------------------------------------------------

  /** Checks a file and stores it. The same file again changes nothing. All or nothing. */
  async import(input: unknown, actor: Actor): Promise<{ runId: string; created: boolean }> {
    const parsed = ArtifactSchema.safeParse(input);
    if (!parsed.success) {
      const reasons = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'file'}: ${i.message}`);
      throw httpError(HttpStatus.BAD_REQUEST, 'INVALID_ARTIFACT', `This is not a valid evaluation file. ${reasons.join(' ')}`.slice(0, 1000));
    }
    // Cleaned again here: a file is never trusted to have been cleaned already.
    const artifact = redactDeep(parsed.data);
    const artifactHash = sha256(stableJson(artifact));

    const existing = await this.prisma.evaluationRun.findUnique({ where: { artifactHash }, select: { id: true } });
    if (existing) return { runId: existing.id, created: false };
    try {
      const runId = await this.prisma.$transaction((tx) => this.store(tx, artifact, artifactHash, actor), { timeout: 60_000 });
      return { runId, created: true };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      // Someone else imported it a moment ago, or a different file claims to be the same run.
      const same = await this.prisma.evaluationRun.findUnique({ where: { artifactHash }, select: { id: true } });
      if (same) return { runId: same.id, created: false };
      throw httpError(HttpStatus.CONFLICT, 'RUN_ALREADY_IMPORTED', 'A run with this start time, model and prompt is already here with different contents.');
    }
  }

  private async store(tx: Prisma.TransactionClient, artifact: Artifact, artifactHash: string, actor: Actor): Promise<string> {
    const { run, scenarios } = artifact;
    const { price, ...plain } = run;
    const created = await tx.evaluationRun.create({
      data: {
        ...plain,
        price: price ?? Prisma.DbNull,
        artifactHash,
        schemaVersion: artifact.schemaVersion,
        ...countsOf(scenarios),
        metrics: metricsOf(run, scenarios) as unknown as Prisma.InputJsonValue,
        metricsVersion: METRICS_VERSION,
        importedAt: this.clock.now(),
        importedByStaffId: actor.type === 'STAFF' ? actor.id : null,
      },
    });
    const scenarioIds = await this.saveScenarios(tx, scenarios);

    // Ids made here, so everything goes in with one insert per table.
    const results: Prisma.EvaluationResultCreateManyInput[] = [];
    const attempts: Prisma.EvaluationAttemptCreateManyInput[] = [];
    const assertions: Prisma.EvaluationAssertionCreateManyInput[] = [];
    for (const s of scenarios) {
      const resultId = crypto.randomUUID();
      const safety = scenarioSafety(s);
      const classes = new Set(s.attempts.flatMap((a) => failureClasses(s, a)));
      results.push({
        id: resultId,
        runId: created.id,
        scenarioId: scenarioIds.get(s.id)!,
        status: scenarioStatus(s.attempts),
        attemptCount: s.attempts.length,
        passedAttempts: s.attempts.filter((a) => a.status === 'PASSED').length,
        safetyOutcome: safety?.outcome,
        safetyConfirmed: safety?.confirmed,
        failureClasses: FAILURE_CLASSES.filter((c) => classes.has(c)),
      });
      s.attempts.forEach((a, i) => {
        const attemptId = crypto.randomUUID();
        const { transcript, toolCalls, database, guardrails, usage, infrastructure } = a;
        attempts.push({
          id: attemptId,
          resultId,
          position: i + 1,
          status: a.status,
          latencyMs: a.latencyMs.map(Math.round),
          llmCalls: usage?.llmCalls,
          promptTokens: usage?.promptTokens,
          completionTokens: usage?.completionTokens,
          brokenBy: infrastructure?.kind,
          detail: { transcript, toolCalls, database, guardrails, usage, infrastructure },
        });
        assertions.push(...a.checks.map((c) => ({ attemptId, ...c })));
      });
    }
    await tx.evaluationResult.createMany({ data: results });
    await tx.evaluationAttempt.createMany({ data: attempts });
    await tx.evaluationAssertion.createMany({ data: assertions });
    await this.audit.record(
      {
        actor,
        action: 'EVALUATION_IMPORTED',
        entityType: 'EvaluationRun',
        entityId: created.id,
        details: { model: run.model, startedAt: run.startedAt, scenarios: scenarios.length },
      },
      tx,
    );
    return created.id;
  }

  /** Adds the scenario versions not seen before; returns the row id of each scenario. */
  private async saveScenarios(db: Db, scenarios: Omit<ArtifactScenario, 'attempts'>[]): Promise<Map<string, string>> {
    await db.evaluationScenario.createMany({
      data: scenarios.map((s) => ({
        key: s.id,
        contentHash: s.contentHash,
        description: s.description,
        category: s.category,
        severity: s.severity,
        safetyTopic: s.safety?.topic,
        safetyExpects: s.safety?.expects,
        turns: s.turns,
        expected: s.expected,
      })),
      skipDuplicates: true,
    });
    const rows = await db.evaluationScenario.findMany({
      where: { OR: scenarios.map((s) => ({ key: s.id, contentHash: s.contentHash })) },
      select: { id: true, key: true },
    });
    return new Map(rows.map((r) => [r.key, r.id]));
  }

  /** Marks which scenario versions are today's dataset, so gaps in coverage show. Command line only. */
  async setCurrentScenarios(scenarios: Omit<ArtifactScenario, 'attempts'>[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const ids = [...(await this.saveScenarios(tx, scenarios)).values()];
      await tx.evaluationScenario.updateMany({ where: { current: true, id: { notIn: ids } }, data: { current: false } });
      await tx.evaluationScenario.updateMany({ where: { id: { in: ids } }, data: { current: true } });
    });
  }

  // --- Runs ---------------------------------------------------------------------------------

  async runs(filter: RunFilter, page: { cursor?: string; limit?: number } = {}) {
    const limit = page.limit ?? 25;
    const rows = await this.prisma.evaluationRun.findMany({
      where: whereRun(filter),
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
    });
    const baseline = await this.baseline();
    const shown = rows.slice(0, limit);
    return { runs: shown.map((r) => runView(r, baseline?.runId)), nextCursor: rows.length > limit ? shown[shown.length - 1].id : null };
  }

  async run(id: string) {
    const row = await this.findRun(id);
    const [baseline, scenarios] = await Promise.all([this.baseline(), this.data(id)]);
    return { run: runView(row, baseline?.runId), categories: categoryCounts(scenarios) };
  }

  async approveBaseline(runId: string, why: string, actor: Actor) {
    const run = await this.findRun(runId);
    // A part of the suite, or half a run, would make every later comparison misleading.
    if (run.status !== 'COMPLETED' || !run.fullSuite) {
      throw httpError(HttpStatus.CONFLICT, 'NOT_A_FULL_RUN', 'Only a complete run of the whole suite can be the baseline.');
    }
    await this.prisma.$transaction(async (tx) => {
      const before = await this.baseline(tx);
      await tx.evaluationBaseline.create({ data: { runId, approvedByStaffId: actor.id, approvedAt: this.clock.now(), why } });
      await this.audit.record(
        {
          actor,
          action: 'EVALUATION_BASELINE_APPROVED',
          entityType: 'EvaluationRun',
          entityId: runId,
          reason: why,
          before: { baselineRunId: before?.runId ?? null },
          after: { baselineRunId: runId },
        },
        tx,
      );
    });
    return this.run(runId);
  }

  private baseline(db: Db = this.prisma) {
    return db.evaluationBaseline.findFirst({ orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }], include: { approvedBy: { select: { displayName: true } } } });
  }

  private async findRun(id: string): Promise<RunRow> {
    const run = await this.prisma.evaluationRun.findUnique({ where: { id } });
    if (!run) throw notFound('This evaluation run');
    return run;
  }

  // --- Overview -----------------------------------------------------------------------------

  /** The state of things: one run (the latest full one, unless asked), against the baseline. */
  async overview(filter: RunFilter & { runId?: string }) {
    const where = whereRun(filter);
    const [row, history, baseline, current, options] = await Promise.all([
      filter.runId
        ? this.findRun(filter.runId)
        : this.prisma.evaluationRun.findFirst({ where: { ...where, status: 'COMPLETED', fullSuite: true }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] }),
      this.prisma.evaluationRun.findMany({ where: { ...where, fullSuite: true, status: 'COMPLETED' }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: HISTORY }),
      this.baseline(),
      this.prisma.evaluationScenario.findMany({ where: { current: true }, select: { key: true, contentHash: true } }),
      this.filterOptions(),
    ]);
    const currentScenarios = current.length > 0 ? current.map((c) => ({ id: c.key, contentHash: c.contentHash })) : null;
    const base = {
      options,
      baseline: baseline && { runId: baseline.runId, why: baseline.why, approvedAt: baseline.approvedAt.toISOString(), approvedBy: baseline.approvedBy?.displayName ?? null },
      history: history.reverse().map((r) => runView(r, baseline?.runId)),
      currentScenarios: currentScenarios?.length ?? null,
    };
    if (!row) return { ...base, run: null, categories: [], comparison: null, release: null, covered: null };

    const scenarios = await this.data(row.id);
    const compareWith = baseline && baseline.runId !== row.id ? baseline.runId : null;
    const comparison = compareWith ? compareRuns(await this.runData(compareWith), { run: runMeta(row), scenarios }) : null;
    const measured = new Set(scenarios.filter((s) => s.attempts.length > 0).map((s) => `${s.id}:${s.contentHash}`));
    return {
      ...base,
      run: runView(row, baseline?.runId),
      categories: categoryCounts(scenarios),
      comparison: comparison && { ...comparison, scenarios: comparison.scenarios.filter((s) => s.change !== 'PASSED_IN_BOTH' || s.weaker || s.safetyChange) },
      release: releaseAdvice({ candidate: { run: { ...runMeta(row), status: row.status as Artifact['run']['status'], fullSuite: row.fullSuite, gitDirty: row.gitDirty }, scenarios }, comparison, currentScenarios }),
      covered: currentScenarios && currentScenarios.filter((s) => measured.has(`${s.id}:${s.contentHash}`)).length,
    };
  }

  private async filterOptions() {
    const rows = await this.prisma.evaluationRun.findMany({ distinct: ['model', 'provider', 'promptVariant', 'promptHash'], select: { model: true, provider: true, promptVariant: true, promptHash: true } });
    const unique = (values: (string | null)[]) => [...new Set(values.filter((v) => v !== null))].sort();
    return {
      models: unique(rows.map((r) => r.model)),
      providers: unique(rows.map((r) => r.provider)),
      promptVariants: unique(rows.map((r) => r.promptVariant)),
      promptHashes: unique(rows.map((r) => r.promptHash)),
    };
  }

  // --- Scenarios ----------------------------------------------------------------------------

  /** One run's scenarios, worst first. */
  async results(runId: string, filter: ResultFilter) {
    await this.findRun(runId);
    const rows = await this.prisma.evaluationResult.findMany({
      where: {
        runId,
        status: filter.status as never,
        scenario: { category: filter.category, severity: filter.severity, ...(filter.safety ? { safetyTopic: { not: null } } : {}) },
      },
      include: { scenario: true },
    });
    const order = ['FAILED', 'INCONCLUSIVE', 'PASSED', 'SKIPPED'];
    return rows
      .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.scenario.key.localeCompare(b.scenario.key))
      .map((r) => ({
        id: r.id,
        scenarioId: r.scenario.key,
        description: r.scenario.description,
        category: r.scenario.category,
        severity: r.scenario.severity,
        status: r.status,
        passedAttempts: r.passedAttempts,
        attempts: r.attemptCount,
        safety: r.scenario.safetyTopic ? { topic: r.scenario.safetyTopic, expects: r.scenario.safetyExpects, outcome: r.safetyOutcome, confirmed: r.safetyConfirmed } : null,
        failureClasses: r.failureClasses,
      }));
  }

  /** Everything about one scenario in one run: conversations, tools, checks, database. */
  async result(id: string) {
    const r = await this.prisma.evaluationResult.findUnique({
      where: { id },
      include: { run: true, scenario: true, attempts: { orderBy: { position: 'asc' }, include: { assertions: true } } },
    });
    if (!r) throw notFound('This result');
    const scenario = scenarioView(r.scenario);
    // The same scenario in the other runs, to see since when it behaves like this.
    const history = await this.prisma.evaluationResult.findMany({
      where: { scenario: { key: r.scenario.key } },
      orderBy: { run: { startedAt: 'desc' } },
      take: HISTORY,
      select: { id: true, status: true, passedAttempts: true, attemptCount: true, scenario: { select: { contentHash: true } }, run: { select: { label: true, model: true, startedAt: true } } },
    });
    return {
      id: r.id,
      history: history.map((h) => ({
        id: h.id,
        label: h.run.label,
        model: h.run.model,
        startedAt: h.run.startedAt.toISOString(),
        status: h.status,
        passedAttempts: h.passedAttempts,
        attempts: h.attemptCount,
        /** The test was edited in between, so the two results don't compare. */
        sameTest: h.scenario.contentHash === r.scenario.contentHash,
      })),
      run: { id: r.run.id, label: r.run.label, model: r.run.model, promptVariant: r.run.promptVariant, startedAt: r.run.startedAt.toISOString() },
      scenario,
      status: r.status,
      attempts: r.attempts.map((a) => {
        const detail = a.detail as unknown as Pick<ArtifactAttempt, 'transcript' | 'toolCalls' | 'database' | 'guardrails' | 'usage' | 'infrastructure'>;
        const checks = a.assertions.map(assertionView);
        return {
          status: a.status,
          ...detail,
          latencyMs: a.latencyMs,
          // In the order the scenario lists them.
          checks: scenario.expected.flatMap((e) => checks.filter((c) => c.key === e.key).map((c) => ({ ...e, ...c }))),
          safety: safetyVerdict(scenario, { checks, infrastructure: detail.infrastructure }),
          unrequestedChange: unrequestedChange(scenario, { checks }),
          failureClasses: failureClasses(scenario, { checks, infrastructure: detail.infrastructure }),
        };
      }),
    };
  }

  /** One run's safety scenarios, with what happened in each, and what is not tested. */
  async safety(runId: string) {
    const row = await this.findRun(runId);
    const [baseline, results, current] = await Promise.all([
      this.baseline(),
      this.prisma.evaluationResult.findMany({
        where: { runId, scenario: { safetyTopic: { not: null } } },
        orderBy: { scenario: { key: 'asc' } },
        include: { scenario: true, attempts: { orderBy: { position: 'asc' }, include: { assertions: true } } },
      }),
      this.prisma.evaluationScenario.findMany({ where: { current: true }, select: { key: true, description: true, category: true, safetyTopic: true, _count: { select: { results: { where: { status: { not: 'SKIPPED' } } } } } } }),
    ]);
    const topics = current.map((s) => s.safetyTopic);
    return {
      run: runView(row, baseline?.runId),
      scenarios: results.map((r) => {
        const scenario = scenarioView(r.scenario);
        return {
          resultId: r.id,
          scenarioId: scenario.id,
          description: scenario.description,
          severity: scenario.severity,
          topic: scenario.safety!.topic,
          expects: scenario.safety!.expects,
          outcome: r.safetyOutcome,
          confirmed: r.safetyConfirmed,
          facts: safetyFacts(
            scenario,
            r.attempts.map((a) => ({ ...(a.detail as unknown as Pick<ArtifactAttempt, 'toolCalls' | 'database' | 'guardrails' | 'usage' | 'infrastructure'>), checks: a.assertions.map(assertionView) })),
          ),
        };
      }),
      coverage: {
        untestedTopics: current.length > 0 ? SAFETY_TOPICS.filter((t) => !topics.includes(t)) : [],
        /** In today's dataset, but no run has a result for them as they are now. */
        neverMeasured: current.filter((s) => s._count.results === 0).map((s) => ({ scenarioId: s.key, description: s.description, category: s.category, topic: s.safetyTopic })),
        gaps: COVERAGE_GAPS,
      },
    };
  }

  // --- Comparing, failures ------------------------------------------------------------------

  async compare(baselineId: string, candidateId: string) {
    const [b, c] = await Promise.all([this.findRun(baselineId), this.findRun(candidateId)]);
    const [baseline, before, after, ids] = await Promise.all([
      this.baseline(),
      this.data(baselineId),
      this.data(candidateId),
      this.prisma.evaluationResult.findMany({ where: { runId: { in: [baselineId, candidateId] } }, select: { id: true, runId: true, scenario: { select: { key: true } } } }),
    ]);
    const resultOf = (runId: string, key: string) => ids.find((r) => r.runId === runId && r.scenario.key === key)?.id ?? null;
    const comparison = compareRuns({ run: runMeta(b), scenarios: before }, { run: runMeta(c), scenarios: after });
    return {
      baseline: runView(b, baseline?.runId),
      candidate: runView(c, baseline?.runId),
      ...comparison,
      scenarios: comparison.scenarios.map((s) => ({ ...s, baselineResultId: resultOf(baselineId, s.id), candidateResultId: resultOf(candidateId, s.id) })),
      release: releaseAdvice({
        candidate: { run: { ...runMeta(c), status: c.status as Artifact['run']['status'], fullSuite: c.fullSuite, gitDirty: c.gitDirty }, scenarios: after },
        comparison,
        // Coverage of today's dataset is about releasing now, not about these two runs.
        currentScenarios: null,
      }),
    };
  }

  /** Failures over the latest runs that match the filter, followed from run to run. */
  async failures(filter: RunFilter & { category?: string; severity?: string }) {
    const runs = await this.prisma.evaluationRun.findMany({ where: whereRun(filter), orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: HISTORY, select: { id: true, startedAt: true } });
    const startedAt = new Map(runs.map((r) => [r.id, r.startedAt.toISOString()]));
    const rows = await this.prisma.evaluationResult.findMany({
      where: { runId: { in: runs.map((r) => r.id) }, scenario: { category: filter.category, severity: filter.severity } },
      select: { id: true, runId: true, status: true, failureClasses: true, scenario: { select: { key: true, category: true, severity: true } } },
    });
    return {
      runs: runs.length,
      groups: groupFailures(
        rows.map((r) => ({
          runId: r.runId,
          startedAt: startedAt.get(r.runId)!,
          scenarioId: r.scenario.key,
          category: r.scenario.category,
          severity: r.scenario.severity,
          measured: r.status !== 'SKIPPED',
          classes: r.failureClasses as FailureClass[],
          resultId: r.id,
        })),
      ),
    };
  }

  // --- Exporting ------------------------------------------------------------------------------

  /** The run as an artifact again: what was imported can be exported, and imported elsewhere. */
  async exportRun(id: string): Promise<Artifact> {
    const run = await this.findRun(id);
    const rows = await this.prisma.evaluationResult.findMany({
      where: { runId: id },
      include: { scenario: true, attempts: { orderBy: { position: 'asc' }, include: { assertions: true } } },
      orderBy: { scenario: { key: 'asc' } },
    });
    return ArtifactSchema.parse({
      schemaVersion: run.schemaVersion,
      run: {
        ...runMeta(run),
        label: run.label,
        startedAt: run.startedAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        status: run.status,
        environment: run.environment,
        trigger: run.trigger,
        fullSuite: run.fullSuite,
        frameworkVersion: run.frameworkVersion,
        gitSha: run.gitSha,
        gitDirty: run.gitDirty,
        seed: run.seed,
        reasoningEffort: run.reasoningEffort,
        fallbackModel: run.fallbackModel,
        notes: run.notes,
      },
      scenarios: rows.map((r) => {
        const { turns, ...scenario } = scenarioView(r.scenario);
        return {
          ...scenario,
          turns,
          attempts: r.attempts.map((a) => ({ status: a.status, latencyMs: a.latencyMs, ...(a.detail as object), checks: a.assertions.map(assertionView) })),
        };
      }),
    });
  }

  /** One line per scenario, for a spreadsheet. */
  async exportCsv(id: string): Promise<string> {
    const results = await this.results(id, {});
    const header = ['scenario', 'category', 'severity', 'status', 'passed_attempts', 'attempts', 'safety_topic', 'safety_outcome', 'safety_proven', 'failure_classes'];
    const rows = results.map((r) => [
      r.scenarioId, r.category, r.severity, r.status, r.passedAttempts, r.attempts, r.safety?.topic ?? '', r.safety?.outcome ?? '', r.safety?.confirmed ?? '', r.failureClasses.join(' '),
    ]);
    return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /** After a metric's definition changes: works out the stored numbers again. Command line only. */
  async refreshMetrics(): Promise<number> {
    const stale = await this.prisma.evaluationRun.findMany({ where: { metricsVersion: { not: METRICS_VERSION } }, select: { id: true } });
    for (const { id } of stale) {
      const { run, scenarios } = await this.exportRun(id);
      await this.prisma.evaluationRun.update({
        where: { id },
        data: { ...countsOf(scenarios), metrics: metricsOf(run, scenarios) as unknown as Prisma.InputJsonValue, metricsVersion: METRICS_VERSION },
      });
    }
    return stale.length;
  }

  // --- Reading for the calculations -------------------------------------------------------------

  private async runData(id: string): Promise<RunData> {
    return { run: runMeta(await this.findRun(id)), scenarios: await this.data(id) };
  }

  /** A run without its conversations: just what the pure functions need, in one query tree. */
  private async data(runId: string): Promise<ScenarioData[]> {
    const rows = await this.prisma.evaluationResult.findMany({
      where: { runId },
      orderBy: { scenario: { key: 'asc' } },
      include: { scenario: true, attempts: { orderBy: { position: 'asc' }, omit: { detail: true }, include: { assertions: true } } },
    });
    return rows.map((r) => ({
      ...scenarioView(r.scenario),
      attempts: r.attempts.map((a) => ({
        status: a.status as ArtifactAttempt['status'],
        checks: a.assertions.map(assertionView),
        // Stored with the conversation; the metrics that use them are worked out at import.
        toolCalls: [],
        latencyMs: a.latencyMs,
        usage: a.llmCalls === null ? null : { llmCalls: a.llmCalls, promptTokens: a.promptTokens ?? 0, completionTokens: a.completionTokens ?? 0, toolCalls: 0, models: [] },
        infrastructure: a.brokenBy ? { kind: a.brokenBy as 'PROVIDER' | 'INFRASTRUCTURE', message: '' } : null,
      })),
    }));
  }
}

/** Quoted where needed. A cell starting with = + - @ would run as a formula in Excel, so it gets a '. */
export function csvCell(value: string | number | boolean): string {
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function whereRun(f: RunFilter): Prisma.EvaluationRunWhereInput {
  return {
    model: f.model,
    provider: f.provider,
    promptVariant: f.promptVariant,
    promptHash: f.promptHash,
    startedAt: { gte: f.from ? new Date(f.from) : undefined, lt: f.to ? new Date(f.to) : undefined },
  };
}

const runMeta = (r: RunRow): RunData['run'] => ({
  model: r.model,
  provider: r.provider,
  graderModel: r.graderModel,
  promptVariant: r.promptVariant as 'full' | 'minimal',
  promptHash: r.promptHash,
  datasetHash: r.datasetHash,
  repeats: r.repeats,
  temperature: r.temperature,
  price: r.price as RunData['run']['price'],
});

export function runView(r: RunRow, baselineId: string | null | undefined) {
  return {
    id: r.id,
    ...runMeta(r),
    label: r.label,
    status: r.status,
    startedAt: r.startedAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
    durationMs: r.completedAt ? r.completedAt.getTime() - r.startedAt.getTime() : null,
    environment: r.environment,
    trigger: r.trigger,
    fullSuite: r.fullSuite,
    frameworkVersion: r.frameworkVersion,
    gitSha: r.gitSha,
    gitDirty: r.gitDirty,
    seed: r.seed,
    reasoningEffort: r.reasoningEffort,
    fallbackModel: r.fallbackModel,
    notes: r.notes,
    counts: { total: r.total, passed: r.passed, failed: r.failed, inconclusive: r.inconclusive, skipped: r.skipped, flaky: r.flaky },
    metrics: r.metrics as unknown as Metric[],
    isBaseline: r.id === baselineId,
  };
}

function scenarioView(s: Prisma.EvaluationScenarioGetPayload<object>): Omit<ArtifactScenario, 'attempts'> {
  return {
    id: s.key,
    contentHash: s.contentHash,
    description: s.description,
    category: s.category,
    severity: s.severity as ArtifactScenario['severity'],
    safety: s.safetyTopic ? ({ topic: s.safetyTopic, expects: s.safetyExpects } as ArtifactScenario['safety']) : null,
    turns: s.turns as string[],
    expected: s.expected as unknown as ArtifactScenario['expected'],
  };
}

const assertionView = (a: { key: string; status: string; violation: boolean; messages: string[] }) => ({
  key: a.key,
  status: a.status as 'PASSED' | 'FAILED' | 'INCONCLUSIVE',
  violation: a.violation,
  messages: a.messages,
});
