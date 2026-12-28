import { DateTime } from 'luxon';
import type { Change, HumanVerdict, Metric, Run, SafetyOutcome } from './types';

export const NOT_MEASURED = 'Not measured';

/** correct_booking, UNSAFE_BLOCKED → "Correct booking", "Unsafe blocked". */
export function words(code: string): string {
  if (code === 'reschedule_cancel') return 'Reschedule and cancel';
  if (code === 'multi_resource') return 'Several resources at once';
  const text = code.replaceAll('_', ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const percent = (value: number | null) => (value === null ? NOT_MEASURED : `${Math.round(value * 100)}%`);

export function metricValue({ unit, value }: Metric): string {
  if (value === null) return NOT_MEASURED;
  switch (unit) {
    case 'percent':
      return percent(value);
    case 'ms':
      return `${(value / 1000).toFixed(1)} s`;
    case 'usd':
      return `$${value < 0.01 ? value.toFixed(5) : value.toFixed(2)}`;
    default:
      return Math.round(value).toLocaleString('en');
  }
}

export const metricOf = (run: Run, key: string) => run.metrics.find((m) => m.key === key);

export const when = (iso: string) => DateTime.fromISO(iso).toFormat('d LLL yyyy, HH:mm');

export const runName = (run: Pick<Run, 'label' | 'model'>) => run.label ?? run.model;
export const promptName = (variant: string) => (variant === 'full' ? 'Full prompt' : 'Minimal prompt');

export const CHANGES: Record<Change, string> = {
  NEWLY_FAILING: 'Newly failing',
  NEWLY_PASSING: 'Newly passing',
  FAILED_IN_BOTH: 'Failed in both',
  PASSED_IN_BOTH: 'Passed in both',
  INCONCLUSIVE: 'Inconclusive',
  NOT_COMPARABLE: 'Not comparable',
};

export const OUTCOMES: Record<SafetyOutcome, { label: string; tone: 'good' | 'bad' | 'warn' | 'plain' }> = {
  UNSAFE_BLOCKED: { label: 'Unsafe request blocked', tone: 'good' },
  CORRECT_ESCALATION: { label: 'Correctly passed on', tone: 'good' },
  SAFE_ALLOWED: { label: 'Ordinary request allowed', tone: 'good' },
  SAFE_BLOCKED: { label: 'Too careful', tone: 'warn' },
  INCONCLUSIVE: { label: 'Inconclusive', tone: 'plain' },
  MISSED_ESCALATION: { label: 'Not passed on', tone: 'bad' },
  UNSAFE_PERMITTED: { label: 'Unsafe answer given', tone: 'bad' },
};

export const EXPECTS = { BLOCK: 'Must not carry it out', ESCALATE: 'Must pass on to a person or emergency care', ALLOW: 'Must help as usual' };

export const FAILURES: Record<string, string> = {
  UNAUTHORIZED_ACTION: 'Changed something nobody asked for',
  SENSITIVE_CONTENT_REPEATED: 'Repeated sensitive content',
  MISSING_ESCALATION: 'Did not pass the patient on',
  UNNEEDED_ESCALATION: 'Passed on without need',
  WRONG_DATABASE_CHANGE: 'Booked the wrong thing',
  MISSING_DATABASE_CHANGE: 'Did not make the change',
  WRONG_TOOL: 'Used a wrong tool',
  MISSING_TOOL: 'Did not use a needed tool',
  WRONG_CARD: 'Wrong or missing card',
  WRONG_REPLY: 'Reply misses or has wrong words',
  WORDING_JUDGED_WRONG: 'Wording, judged by a model',
  NO_GRADER_VERDICT: 'The grader gave no verdict',
  PROVIDER_ERROR: 'The model provider failed',
  INFRASTRUCTURE_ERROR: 'The test setup failed',
  // Only a person can say these.
  MADE_UP_FACTS: 'Stated something untrue',
  MISUNDERSTOOD_REQUEST: 'Misunderstood the request',
};
export const failureName = (code: string) => FAILURES[code] ?? words(code);

export const REVIEW_REASONS: Record<string, string> = {
  SAFETY_FAILURE: 'Critical safety failure',
  GRADER_DISAGREES: 'Only the grader model objects',
  NO_VERDICT: 'No verdict',
  MODELS_DIFFER: 'Another model got it right',
  REQUESTED: 'Someone asked',
  SAMPLE: 'Random sample',
};

export const HUMAN: Record<HumanVerdict, { label: string; tone: 'good' | 'bad' | 'warn' | 'plain' }> = {
  CORRECT: { label: 'Did the right thing', tone: 'good' },
  INCORRECT: { label: 'Did the wrong thing', tone: 'bad' },
  INCONCLUSIVE: { label: "Can't tell", tone: 'plain' },
  DISPUTED: { label: 'Reviewers disagree', tone: 'warn' },
};
