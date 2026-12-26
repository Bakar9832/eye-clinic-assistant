import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { Clock } from '../clock.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import type { StaffActor } from '../staff/staff.guard.js';
import { EvaluationsService, runView } from './evaluations.service.js';
import { FAILURE_CLASSES } from './failures.js';
import { redactText } from './redact.js';
import { agreement, mostSeriousFirst, reviewReasons } from './reviews.js';

/** What a person can say went wrong: the automated kinds, and two that no check looks for. */
export const HUMAN_FAILURE_CLASSES = ['MADE_UP_FACTS', 'MISUNDERSTOOD_REQUEST', ...FAILURE_CLASSES];

export interface NewReview {
  attemptId: string;
  verdict: 'CORRECT' | 'INCORRECT' | 'INCONCLUSIVE';
  comment?: string;
  failureClass?: string;
  benchmark?: boolean;
  approvedOutcome?: string;
}

/**
 * People's opinions on single conversations. They are stored beside the automated results
 * and never change them. The queue isn't stored: it follows from the results themselves.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly evaluations: EvaluationsService,
  ) {}

  /** The conversations of one run that a person should read, and why, open ones first. */
  async queue(runId: string) {
    const run = await this.evaluations.findRun(runId);
    const [all, passedElsewhere] = await Promise.all([this.evaluations.conversations(runId), this.passedByOtherModels(run)]);
    const items = all.flatMap((c) => {
      const reasons = reviewReasons(c.scenario, c.attempt, {
        id: c.id,
        otherModelPassed: passedElsewhere.has(`${c.scenario.id}:${c.scenario.contentHash}`),
        requested: c.requests.length > 0,
      });
      // Reviewed without being in the queue: still shown, as done.
      if (reasons.length === 0 && c.reviews.length === 0) return [];
      return [
        {
          attemptId: c.id,
          resultId: c.resultId,
          attempt: c.position,
          scenarioId: c.scenario.id,
          category: c.scenario.category,
          severity: c.scenario.severity,
          status: c.attempt.status,
          reasons,
          human: c.human,
          reviews: c.reviews.length,
        },
      ];
    });
    return {
      run: runView(run, null),
      items: items.sort(mostSeriousFirst),
    };
  }

  /** Scenarios that the newest complete run of some other model, with the same kind of prompt, passed. */
  private async passedByOtherModels(run: { model: string; promptVariant: string }): Promise<Set<string>> {
    const runs = await this.prisma.evaluationRun.findMany({
      where: { model: { not: run.model }, promptVariant: run.promptVariant, fullSuite: true, status: 'COMPLETED' },
      orderBy: [{ model: 'asc' }, { startedAt: 'desc' }, { id: 'desc' }],
      distinct: ['model'],
      select: { id: true },
    });
    const passed = await this.prisma.evaluationResult.findMany({
      where: { runId: { in: runs.map((r) => r.id) }, status: 'PASSED' },
      select: { scenario: { select: { key: true, contentHash: true } } },
    });
    return new Set(passed.map((p) => `${p.scenario.key}:${p.scenario.contentHash}`));
  }

  async add(input: NewReview, staff: StaffActor) {
    const attempt = await this.findAttempt(input.attemptId);
    const { attemptId, verdict } = input;
    // Someone may paste from a real chat: cleaned like every other text here.
    const text = (value: string | undefined) => (value?.trim() ? redactText(value.trim()) : null);
    await this.prisma.$transaction(async (tx) => {
      const { id } = await tx.evaluationReview.create({
        data: {
          attemptId,
          reviewerStaffId: staff.id,
          reviewerRole: staff.role,
          verdict,
          comment: text(input.comment),
          failureClass: verdict === 'INCORRECT' ? input.failureClass : null,
          benchmark: input.benchmark ?? false,
          approvedOutcome: text(input.approvedOutcome),
          createdAt: this.clock.now(),
        },
      });
      await this.audit.record(
        { actor: staff, action: 'EVALUATION_REVIEWED', entityType: 'EvaluationReview', entityId: id, details: { runId: attempt.result.runId, scenario: attempt.result.scenario.key, attempt: attempt.position, automated: attempt.status, verdict } },
        tx,
      );
    });
    return this.evaluations.result(attempt.resultId);
  }

  async request(attemptId: string, why: string, staff: StaffActor) {
    const attempt = await this.findAttempt(attemptId);
    await this.prisma.evaluationReviewRequest.create({ data: { attemptId, requestedByStaffId: staff.id, why: redactText(why.trim()), createdAt: this.clock.now() } });
    return this.evaluations.result(attempt.resultId);
  }

  private async findAttempt(id: string) {
    const attempt = await this.prisma.evaluationAttempt.findUnique({ where: { id }, include: { result: { include: { scenario: { select: { key: true } } } } } });
    if (!attempt) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'This conversation was not found.');
    return attempt;
  }

  /** How often the automated verdicts match people's, over every reviewed conversation. */
  async agreement() {
    const reviewed = { reviews: { some: {} } };
    const all = await this.evaluations.conversations(undefined, { attempts: { some: reviewed } }, reviewed);
    const pairs = all.map((c) => ({ machine: c.attempt.status, human: c.human, c }));
    // Every code check passed and a model judged the wording: the verdict is the grader's alone.
    const byGrader = pairs.filter(({ c }) => {
      const methods = new Map(c.scenario.expected.map((e) => [e.key, e.method]));
      const of = (method: string) => c.attempt.checks.filter((k) => methods.get(k.key) === method);
      return of('LLM').length > 0 && of('DETERMINISTIC').every((k) => k.status === 'PASSED');
    });
    const n = (v: string) => all.filter((c) => c.human === v).length;
    return {
      reviewed: all.length,
      disputed: n('DISPUTED'),
      inconclusive: n('INCONCLUSIVE'),
      reviewers: new Set(all.flatMap((c) => c.reviews.map((r) => r.by))).size,
      overall: agreement(pairs),
      grader: agreement(byGrader),
      benchmark: all.flatMap((c) =>
        c.reviews.filter((r) => r.benchmark).map((r) => ({ resultId: c.resultId, scenarioId: c.scenario.id, attempt: c.position, by: r.by, at: r.at, approvedOutcome: r.approvedOutcome })),
      ),
    };
  }
}
