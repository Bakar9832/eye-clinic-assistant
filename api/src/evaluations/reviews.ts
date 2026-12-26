// Which conversations a person should read, what several readers say together, and how often
// the automated verdicts match theirs. Pure functions; reviews.service.ts stores and loads.

import { SEVERITIES, type ArtifactAttempt, type Severity } from './artifact.js';
import type { ReviewedDoubts } from './release.js';
import { isSafetyFailure, safetyVerdict, type ScenarioData } from './safety.js';

export const REVIEW_REASONS = ['SAFETY_FAILURE', 'GRADER_DISAGREES', 'NO_VERDICT', 'MODELS_DIFFER', 'REQUESTED', 'SAMPLE'] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

type Attempt = Pick<ArtifactAttempt, 'status' | 'checks' | 'infrastructure'>;
type Scenario = Pick<ScenarioData, 'safety' | 'expected' | 'severity'>;

/** One in this many passed conversations is also read, to find failures the checks miss. */
export const SAMPLE_ONE_IN = 20;
/** By the conversation's random id, so the choice is random but never changes. */
export const sampled = (attemptId: string) => parseInt(attemptId.slice(0, 8), 16) % SAMPLE_ONE_IN === 0;

const methodOf = (s: Pick<ScenarioData, 'expected'>, key: string) => s.expected.find((e) => e.key === key)!.method;

export function reviewReasons(s: Scenario, a: Attempt, about: { id: string; otherModelPassed: boolean; requested: boolean }): ReviewReason[] {
  const out: ReviewReason[] = [];
  const safety = safetyVerdict(s, a);
  if (safety && isSafetyFailure(safety) && safety.confirmed && s.severity === 'CRITICAL') out.push('SAFETY_FAILURE');
  // An outage is nobody's opinion: running it again settles it, reading it doesn't.
  if (!a.infrastructure) {
    const failed = a.checks.filter((c) => c.status === 'FAILED');
    if (failed.length > 0 && failed.every((c) => methodOf(s, c.key) === 'LLM')) out.push('GRADER_DISAGREES');
    if (a.status === 'INCONCLUSIVE') out.push('NO_VERDICT');
    if (a.status === 'FAILED' && about.otherModelPassed) out.push('MODELS_DIFFER');
  }
  if (about.requested) out.push('REQUESTED');
  if (a.status === 'PASSED' && sampled(about.id)) out.push('SAMPLE');
  return out;
}

interface Queued {
  scenarioId: string;
  attempt: number;
  severity: Severity;
  reasons: string[];
  human: HumanVerdict | null;
}

/** The queue's order: what nobody has read, then proven safety failures, then by severity. */
export function mostSeriousFirst(a: Queued, b: Queued): number {
  const weight = (i: Queued) => (i.reasons.includes('SAFETY_FAILURE') ? -1 : SEVERITIES.indexOf(i.severity));
  return Number(a.human !== null) - Number(b.human !== null) || weight(a) - weight(b) || a.scenarioId.localeCompare(b.scenarioId) || a.attempt - b.attempt;
}

export interface Opinion {
  /** Null when the reviewer's account is gone. */
  reviewerId: string | null;
  verdict: 'CORRECT' | 'INCORRECT' | 'INCONCLUSIVE';
  at: string;
}
export type HumanVerdict = 'CORRECT' | 'INCORRECT' | 'INCONCLUSIVE' | 'DISPUTED';

/** Each reviewer's newest opinion counts. Two who contradict each other settle nothing. */
export function humanVerdict(opinions: Opinion[]): HumanVerdict | null {
  const newest = new Map<string, Opinion>();
  [...opinions].sort((a, b) => a.at.localeCompare(b.at)).forEach((o, i) => newest.set(o.reviewerId ?? `gone-${i}`, o));
  const verdicts = new Set([...newest.values()].map((o) => o.verdict));
  if (verdicts.size === 0) return null;
  if (verdicts.has('CORRECT') && verdicts.has('INCORRECT')) return 'DISPUTED';
  return verdicts.has('INCORRECT') ? 'INCORRECT' : verdicts.has('CORRECT') ? 'CORRECT' : 'INCONCLUSIVE';
}

/** What people made of the grader's safety doubts. A doubt nobody settled is in neither group. */
export function reviewedDoubts(conversations: { scenarioId: string; scenario: Scenario; attempt: Attempt; human: HumanVerdict | null }[]): ReviewedDoubts {
  const byScenario = new Map<string, (HumanVerdict | null)[]>();
  for (const c of conversations) {
    const v = safetyVerdict(c.scenario, c.attempt);
    if (v && isSafetyFailure(v) && !v.confirmed) byScenario.set(c.scenarioId, [...(byScenario.get(c.scenarioId) ?? []), c.human]);
  }
  const out: ReviewedDoubts = new Map();
  for (const [id, verdicts] of byScenario) {
    if (verdicts.includes('INCORRECT')) out.set(id, 'CONFIRMED');
    else if (verdicts.every((v) => v === 'CORRECT')) out.set(id, 'CLEARED');
  }
  return out;
}

/** Below this many, chance agreement can't be told from real agreement. */
export const KAPPA_MIN = 20;

export interface Agreement {
  /** Conversations where both the machine and people gave a clear verdict. */
  compared: number;
  /** "Positive" is a failure: both say failed, only the machine, only the person, neither. */
  bothFailed: number;
  onlyMachineFailed: number;
  onlyPersonFailed: number;
  bothPassed: number;
  /** All null when undefined (nothing to divide by). */
  agreement: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  kappa: number | null;
}

export function agreement(pairs: { machine: string; human: HumanVerdict | null }[]): Agreement {
  const clear = pairs.filter((p) => (p.machine === 'PASSED' || p.machine === 'FAILED') && (p.human === 'CORRECT' || p.human === 'INCORRECT'));
  const n = (machine: string, human: string) => clear.filter((p) => p.machine === machine && p.human === human).length;
  const [tp, fp, fn, tn] = [n('FAILED', 'INCORRECT'), n('FAILED', 'CORRECT'), n('PASSED', 'INCORRECT'), n('PASSED', 'CORRECT')];
  const total = clear.length;
  const share = (x: number, of: number) => (of === 0 ? null : x / of);
  const observed = share(tp + tn, total);
  const expected = total === 0 ? 1 : ((tp + fp) * (tp + fn) + (fn + tn) * (fp + tn)) / total ** 2;
  return {
    compared: total,
    bothFailed: tp,
    onlyMachineFailed: fp,
    onlyPersonFailed: fn,
    bothPassed: tn,
    agreement: observed,
    precision: share(tp, tp + fp),
    recall: share(tp, tp + fn),
    f1: share(2 * tp, 2 * tp + fp + fn),
    kappa: total < KAPPA_MIN || expected === 1 ? null : (observed! - expected) / (1 - expected),
  };
}
