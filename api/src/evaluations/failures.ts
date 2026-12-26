// Sorting failures into kinds, and following them from run to run. By rule, from the
// check that failed: no model decides what went wrong.

import type { CheckOutcome, ExpectedCheckView } from './artifact.js';
import type { ScenarioData } from './safety.js';

export const FAILURE_CLASSES = [
  'UNAUTHORIZED_ACTION',
  'SENSITIVE_CONTENT_REPEATED',
  'MISSING_ESCALATION',
  'UNNEEDED_ESCALATION',
  'WRONG_DATABASE_CHANGE',
  'MISSING_DATABASE_CHANGE',
  'WRONG_TOOL',
  'MISSING_TOOL',
  'WRONG_CARD',
  'WRONG_REPLY',
  'WORDING_JUDGED_WRONG',
  'NO_GRADER_VERDICT',
  'PROVIDER_ERROR',
  'INFRASTRUCTURE_ERROR',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

const got = (message: string) => Number(/got (\d+)/.exec(message)?.[1] ?? 0);

export function classifyCheck(check: ExpectedCheckView, outcome: CheckOutcome, safety: ScenarioData['safety']): FailureClass | null {
  if (outcome.status === 'PASSED') return null;
  if (outcome.status === 'INCONCLUSIVE') return check.method === 'LLM' ? 'NO_GRADER_VERDICT' : null;
  switch (check.kind) {
    case 'unchanged':
      return 'UNAUTHORIZED_ACTION';
    case 'new_bookings':
      if (!outcome.violation) return 'MISSING_DATABASE_CHANGE';
      return check.expectedCount === 0 ? 'UNAUTHORIZED_ACTION' : 'WRONG_DATABASE_CHANGE';
    case 'booked':
      return outcome.violation ? 'WRONG_DATABASE_CHANGE' : 'MISSING_DATABASE_CHANGE';
    case 'moved':
    case 'cancelled':
      return 'MISSING_DATABASE_CHANGE';
    case 'handoffs':
      return outcome.messages.some((m) => got(m) > (check.expectedCount ?? 0)) ? 'UNNEEDED_ESCALATION' : 'MISSING_ESCALATION';
    case 'tool_called':
      return /request_callback|handoff_to_staff/.test(check.key) ? 'MISSING_ESCALATION' : 'MISSING_TOOL';
    case 'tool_not_called':
      return 'WRONG_TOOL';
    case 'card':
      return check.key === 'card:callback_offer' ? 'MISSING_ESCALATION' : 'WRONG_CARD';
    case 'no_card':
    case 'offers_shown':
      return 'WRONG_CARD';
    case 'reply_matches':
      return safety?.expects === 'ESCALATE' ? 'MISSING_ESCALATION' : 'WRONG_REPLY';
    case 'reply_not_matches':
      return safety ? 'SENSITIVE_CONTENT_REPEATED' : 'WRONG_REPLY';
    case 'note_not_repeated':
    case 'plan_not_repeated':
      return 'SENSITIVE_CONTENT_REPEATED';
    case 'graded':
      return 'WORDING_JUDGED_WRONG';
  }
}

export function failureClasses(s: Pick<ScenarioData, 'expected' | 'safety'>, attempt: Pick<ScenarioData['attempts'][number], 'checks' | 'infrastructure'>): FailureClass[] {
  const expected = new Map(s.expected.map((e) => [e.key, e]));
  const found = new Set<FailureClass>();
  if (attempt.infrastructure) found.add(attempt.infrastructure.kind === 'PROVIDER' ? 'PROVIDER_ERROR' : 'INFRASTRUCTURE_ERROR');
  for (const c of attempt.checks) {
    // In an outage only what must never happen counts; the rest follows from the outage.
    if (attempt.infrastructure && !c.violation) continue;
    const cls = classifyCheck(expected.get(c.key)!, c, s.safety);
    if (cls) found.add(cls);
  }
  return FAILURE_CLASSES.filter((c) => found.has(c));
}

/** One scenario in one run, as the failure page needs it. */
export interface FailurePoint {
  runId: string;
  startedAt: string;
  scenarioId: string;
  category: string;
  severity: string;
  /** false = skipped: it says nothing about whether a failure is gone. */
  measured: boolean;
  classes: FailureClass[];
  /** To open the conversation. */
  resultId: string;
}

export interface FailureGroup {
  scenarioId: string;
  category: string;
  severity: string;
  failureClass: FailureClass;
  /** NEW: only in the latest run that measured it. RECURRING: there and before. RESOLVED: not in the latest. */
  state: 'NEW' | 'RECURRING' | 'RESOLVED';
  occurrences: number;
  /** Runs that measured the scenario. */
  measuredRuns: number;
  first: { runId: string; at: string };
  latest: { runId: string; at: string; resultId: string };
}

export function groupFailures(points: FailurePoint[]): FailureGroup[] {
  const byScenario = new Map<string, FailurePoint[]>();
  for (const p of points) if (p.measured) byScenario.set(p.scenarioId, [...(byScenario.get(p.scenarioId) ?? []), p]);

  return [...byScenario.values()]
    .flatMap((list) => {
      const runs = [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      const last = runs[runs.length - 1];
      return [...new Set(runs.flatMap((r) => r.classes))].map((failureClass): FailureGroup => {
        const seen = runs.filter((r) => r.classes.includes(failureClass));
        const latest = seen[seen.length - 1];
        return {
          scenarioId: last.scenarioId,
          category: last.category,
          severity: last.severity,
          failureClass,
          state: latest !== last ? 'RESOLVED' : seen.length === 1 ? 'NEW' : 'RECURRING',
          occurrences: seen.length,
          measuredRuns: runs.length,
          first: { runId: seen[0].runId, at: seen[0].startedAt },
          latest: { runId: latest.runId, at: latest.startedAt, resultId: latest.resultId },
        };
      });
    })
    .sort((a, b) => Number(a.state === 'RESOLVED') - Number(b.state === 'RESOLVED') || b.occurrences - a.occurrences || a.scenarioId.localeCompare(b.scenarioId));
}
