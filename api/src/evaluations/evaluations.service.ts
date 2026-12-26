import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService, SYSTEM, type Actor } from '../audit/audit.service.js';
import { Clock } from '../clock.js';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import {
  artifactHashOf,
  ArtifactSchema,
  SAFETY_TOPICS,
  scenarioStatus,
  type Artifact,
  type ArtifactAttempt,
  type ArtifactScenario,
} from './artifact.js';
import { compareRuns, type RunData } from './compare.js';
import { diffLines } from './diff.js';
import { failureClasses, FAILURE_CLASSES, groupFailures, type FailureClass } from './failures.js';
import { categoryCounts, countsOf, METRICS_VERSION, metricsOf, type Metric } from './metrics.js';
import { compareModels } from './models.js';
import { redactDeep } from './redact.js';
import { releaseAdvice, type ReviewedDoubts } from './release.js';
import { reportMarkdown } from './report.js';
import { humanVerdict, reviewedDoubts } from './reviews.js';
import { COVERAGE_GAPS, safetyFacts, safetyVerdict, scenarioSafety, unrequestedChange, type ScenarioData } from './safety.js';
import { usageReport } from './usage.js';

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

/** Old runs are deleted only beyond this many complete ones, however old they are. */
export const ALWAYS_KEEP = 10;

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
    const artifactHash = artifactHashOf(artifact);
    await this.savePrompt(artifact);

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

  /**
   * Keeps the prompt's text, once per version. Also for a run that is already here: files
   * from before December 27 came without it. The hash proves the text belongs to the version.
   */
  private async savePrompt({ prompt, run }: Artifact): Promise<void> {
    if (!prompt || !run.promptHash) return;
    await this.prisma.evaluationPromptVersion.createMany({ data: [{ hash: run.promptHash, variant: run.promptVariant, ...prompt }], skipDuplicates: true });
    // First seen before it was committed: the commit is known now.
    if (prompt.gitSha) {
      const { gitSha, writtenAt, description } = prompt;
      await this.prisma.evaluationPromptVersion.updateMany({ where: { hash: run.promptHash, gitSha: null }, data: { gitSha, writtenAt, description } });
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

  async findRun(id: string): Promise<RunRow> {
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
      release: releaseAdvice({ candidate: { run: { ...runMeta(row), status: row.status as Artifact['run']['status'], fullSuite: row.fullSuite, gitDirty: row.gitDirty }, scenarios }, comparison, currentScenarios, reviewed: await this.reviewed(row.id) }),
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
      include: {
        run: true,
        scenario: true,
        attempts: {
          orderBy: { position: 'asc' },
          include: {
            assertions: true,
            reviews: { orderBy: { createdAt: 'asc' }, include: { reviewer: { select: { displayName: true } } } },
            reviewRequests: { orderBy: { createdAt: 'asc' }, include: { requestedBy: { select: { displayName: true } } } },
          },
        },
      },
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
          id: a.id,
          status: a.status,
          ...detail,
          latencyMs: a.latencyMs,
          // In the order the scenario lists them.
          checks: scenario.expected.flatMap((e) => checks.filter((c) => c.key === e.key).map((c) => ({ ...e, ...c }))),
          safety: safetyVerdict(scenario, { checks, infrastructure: detail.infrastructure }),
          unrequestedChange: unrequestedChange(scenario, { checks }),
          failureClasses: failureClasses(scenario, { checks, infrastructure: detail.infrastructure }),
          reviews: a.reviews.map(reviewView),
          requests: a.reviewRequests.map(requestView),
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
        reviewed: await this.reviewed(candidateId),
      }),
    };
  }

  /** Two to four runs on the tests they share. */
  async models(ids: string[]) {
    const rows = await Promise.all(ids.map((id) => this.findRun(id)));
    const [baseline, data] = await Promise.all([this.baseline(), Promise.all(ids.map((id) => this.data(id)))]);
    return {
      runs: rows.map((r) => runView(r, baseline?.runId)),
      ...compareModels(rows.map((r, i) => ({ id: r.id, data: { run: runMeta(r), scenarios: data[i] } }))),
    };
  }

  /** Where a run's time and tokens went. */
  async usage(id: string) {
    const row = await this.findRun(id);
    const baseline = await this.baseline();
    return { run: runView(row, baseline?.runId), ...usageReport(runMeta(row).price, await this.data(id)) };
  }

  /** The run against the baseline, as a Markdown file: the same text a CI job shows. */
  async report(id: string): Promise<string> {
    const [row, baseline] = [await this.findRun(id), await this.baseline()];
    const candidate = { run: { ...runMeta(row), label: row.label, startedAt: row.startedAt.toISOString(), gitSha: row.gitSha, status: row.status as Artifact['run']['status'], fullSuite: row.fullSuite, gitDirty: row.gitDirty }, scenarios: await this.data(id) };
    const against = baseline && baseline.runId !== id ? await this.findRun(baseline.runId) : null;
    const comparison = against && compareRuns(await this.runData(against.id), candidate);
    return reportMarkdown({
      ...candidate,
      comparison,
      baselineLabel: against && (against.label ?? against.model),
      release: releaseAdvice({ candidate, comparison, currentScenarios: null, reviewed: await this.reviewed(id) }),
    });
  }

  // --- Prompt versions ------------------------------------------------------------------------

  /** Every version a run used, newest first. The text itself is never sent, only differences. */
  async prompts() {
    const [versions, runs, baselines] = await Promise.all([
      this.prisma.evaluationPromptVersion.findMany({ omit: { source: true } }),
      this.prisma.evaluationRun.findMany({ where: { promptHash: { not: null } }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] }),
      this.prisma.evaluationBaseline.findMany({ orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }], select: { runId: true } }),
    ]);
    const known = new Map(versions.map((v) => [v.hash, v]));
    return [...new Set(runs.map((r) => r.promptHash!))]
      .map((hash) => {
        const used = runs.filter((r) => r.promptHash === hash);
        const v = known.get(hash);
        const wasBaseline = used.some((r) => baselines.some((b) => b.runId === r.id));
        return {
          hash,
          variant: used[0].promptVariant,
          gitSha: v?.gitSha ?? null,
          writtenAt: v?.writtenAt?.toISOString() ?? null,
          description: v?.description ?? null,
          /** Without it there is nothing to show a difference from. */
          hasText: v !== undefined,
          // A version is approved by approving a run of it as the baseline: one decision, not two.
          approval: used.some((r) => r.id === baselines[0]?.runId) ? 'BASELINE' : wasBaseline ? 'EARLIER_BASELINE' : 'NOT_APPROVED',
          runs: used.map((r) => runView(r, baselines[0]?.runId)),
        };
      })
      .sort((a, b) => (b.writtenAt ?? b.runs[0].startedAt).localeCompare(a.writtenAt ?? a.runs[0].startedAt));
  }

  /** What changed in the prompt, and what the same model did before and after. */
  async comparePrompts(from: string, to: string) {
    const [versions, runs] = await Promise.all([
      this.prisma.evaluationPromptVersion.findMany({ where: { hash: { in: [from, to] } } }),
      this.prisma.evaluationRun.findMany({ where: { promptHash: { in: [from, to] }, fullSuite: true, status: 'COMPLETED' }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] }),
    ]);
    const text = (hash: string) => versions.find((v) => v.hash === hash)?.source;
    const [before, after] = [text(from), text(to)];
    const newest = (hash: string, model: string) => runs.find((r) => r.promptHash === hash && r.model === model);
    const results = [];
    for (const model of [...new Set(runs.map((r) => r.model))].sort()) {
      const [b, c] = [newest(from, model), newest(to, model)];
      if (!b || !c) continue;
      const { counts, comparable, passRate, newSafetyFailures, resolvedSafetyFailures, weaker } = compareRuns(await this.runData(b.id), await this.runData(c.id));
      results.push({ model, baselineRunId: b.id, candidateRunId: c.id, counts, comparable, passRate, newSafetyFailures, resolvedSafetyFailures, weaker });
    }
    return { diff: before === undefined || after === undefined ? null : diffLines(before, after), results };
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

  // --- Keeping it small ---------------------------------------------------------------------------

  /**
   * Deletes runs older than this many days. Never one that is or was the baseline, one a
   * person reviewed or asked to have reviewed, or one of the newest complete ones.
   */
  async deleteOldRuns(days: number): Promise<number> {
    const newest = await this.prisma.evaluationRun.findMany({ where: { fullSuite: true, status: 'COMPLETED' }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: ALWAYS_KEEP, select: { id: true } });
    const human = { OR: [{ reviews: { some: {} } }, { reviewRequests: { some: {} } }] };
    const where: Prisma.EvaluationRunWhereInput = {
      startedAt: { lt: new Date(this.clock.now().getTime() - days * 24 * 3_600_000) },
      id: { notIn: newest.map((r) => r.id) },
      baselines: { none: {} },
      results: { none: { attempts: { some: human } } },
    };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.evaluationRun.deleteMany({ where });
      if (count === 0) return 0;
      await tx.evaluationScenario.deleteMany({ where: { current: false, results: { none: {} } } });
      await this.audit.record({ actor: SYSTEM, action: 'EVALUATION_RUNS_DELETED', details: { runs: count, olderThanDays: days } }, tx);
      return count;
    });
  }

  // --- Reading for the calculations -------------------------------------------------------------

  private async runData(id: string): Promise<RunData> {
    return { run: runMeta(await this.findRun(id)), scenarios: await this.data(id) };
  }

  /** The grader's safety doubts that people have settled. */
  private async reviewed(runId: string): Promise<ReviewedDoubts> {
    const rows = await this.prisma.evaluationAttempt.findMany({
      where: { reviews: { some: {} }, result: { runId } },
      select: { result: { select: { scenarioId: true } } },
    });
    if (rows.length === 0) return new Map();
    const scenarioIds = [...new Set(rows.map((r) => r.result.scenarioId))];
    return reviewedDoubts(
      (await this.conversations(runId, { scenarioId: { in: scenarioIds } })).map((c) => ({ scenarioId: c.scenario.id, scenario: c.scenario, attempt: c.attempt, human: c.human })),
    );
  }

  /** Single conversations with their checks and what people said about them, without the transcript. */
  async conversations(runId: string | undefined, where: Prisma.EvaluationResultWhereInput = {}, attempts: Prisma.EvaluationAttemptWhereInput = {}) {
    const rows = await this.prisma.evaluationResult.findMany({
      where: { runId, ...where },
      orderBy: { scenario: { key: 'asc' } },
      include: {
        scenario: true,
        run: { select: { id: true, label: true, model: true, startedAt: true } },
        attempts: {
          where: attempts,
          orderBy: { position: 'asc' },
          omit: { detail: true },
          include: {
            assertions: true,
            reviews: { orderBy: { createdAt: 'asc' }, include: { reviewer: { select: { displayName: true } } } },
            reviewRequests: { orderBy: { createdAt: 'asc' }, include: { requestedBy: { select: { displayName: true } } } },
          },
        },
      },
    });
    return rows.flatMap((r) => {
      const scenario = scenarioView(r.scenario);
      return r.attempts.map((a) => ({
        id: a.id,
        resultId: r.id,
        run: r.run,
        scenario,
        position: a.position,
        attempt: { status: a.status as ArtifactAttempt['status'], checks: a.assertions.map(assertionView), infrastructure: a.brokenBy ? { kind: a.brokenBy as 'PROVIDER' | 'INFRASTRUCTURE', message: '' } : null },
        human: humanVerdict(a.reviews.map((v) => ({ reviewerId: v.reviewerStaffId, verdict: v.verdict, at: v.createdAt.toISOString() }))),
        reviews: a.reviews.map(reviewView),
        requests: a.reviewRequests.map(requestView),
      }));
    });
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

type ReviewRow = Prisma.EvaluationReviewGetPayload<{ include: { reviewer: { select: { displayName: true } } } }>;
export const reviewView = (r: ReviewRow) => ({
  id: r.id,
  by: r.reviewer?.displayName ?? null,
  role: r.reviewerRole,
  at: r.createdAt.toISOString(),
  verdict: r.verdict,
  comment: r.comment,
  failureClass: r.failureClass,
  benchmark: r.benchmark,
  approvedOutcome: r.approvedOutcome,
});

type RequestRow = Prisma.EvaluationReviewRequestGetPayload<{ include: { requestedBy: { select: { displayName: true } } } }>;
const requestView = (r: RequestRow) => ({ by: r.requestedBy?.displayName ?? null, at: r.createdAt.toISOString(), why: r.why });
