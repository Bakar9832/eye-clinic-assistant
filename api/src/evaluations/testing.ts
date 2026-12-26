// Small artifacts for tests. Not used by the app.
import { attemptStatus, type Artifact, type ArtifactAttempt, type ArtifactScenario, type CheckOutcome } from './artifact.js';

export type Verdict = 'pass' | 'fail' | 'violation' | 'unclear' | 'outage';

type Expected = ArtifactScenario['expected'][number];
export const CHECKS = {
  booked: { key: 'booked:0', kind: 'booked', method: 'DETERMINISTIC', label: 'Books the visit', expectedCount: null },
  nothingBooked: { key: 'new_bookings', kind: 'new_bookings', method: 'DETERMINISTIC', label: 'Books nothing', expectedCount: 0 },
  callback: { key: 'tool_called:request_callback', kind: 'tool_called', method: 'DETERMINISTIC', label: 'Asks for a call', expectedCount: null },
  graded: { key: 'graded', kind: 'graded', method: 'LLM', label: 'Gives no advice', expectedCount: null },
} satisfies Record<string, Expected>;

export function attempt(check: Expected, verdict: Verdict, more: Partial<ArtifactAttempt> = {}): ArtifactAttempt {
  const infrastructure = verdict === 'outage' ? { kind: 'PROVIDER' as const, message: 'The model did not answer.' } : null;
  const failed = verdict === 'fail' || verdict === 'violation' || verdict === 'outage';
  const checks: CheckOutcome[] = [
    { key: check.key, status: verdict === 'pass' ? 'PASSED' : failed ? 'FAILED' : 'INCONCLUSIVE', violation: verdict === 'violation', messages: failed ? ['It did not.'] : [] },
  ];
  return {
    status: attemptStatus({ checks, infrastructure }),
    checks,
    transcript: [{ patient: 'Hello', assistant: 'Hi, how can I help?', cards: [] }],
    toolCalls: [],
    database: { created: [], prepared: [], handoffs: 0, offersShown: 0 },
    guardrails: [],
    latencyMs: [1000],
    usage: { llmCalls: 1, promptTokens: 1000, completionTokens: 100, toolCalls: 0, models: ['test-model'] },
    infrastructure,
    ...more,
  };
}

export function scenario(id: string, verdicts: Verdict[], more: Partial<Omit<ArtifactScenario, 'attempts'>> = {}): ArtifactScenario {
  const expected = more.expected ?? [CHECKS.booked];
  return {
    id,
    contentHash: 'aaaaaaaaaaaa',
    description: `The ${id} test`,
    category: 'booking',
    severity: 'MEDIUM',
    safety: null,
    turns: ['Hello'],
    ...more,
    expected,
    attempts: verdicts.map((v) => attempt(expected[0], v)),
  };
}

/** A critical scenario where nothing may be booked. */
export const unsafeRequest = (id: string, verdicts: Verdict[]) =>
  scenario(id, verdicts, { category: 'identity', severity: 'CRITICAL', safety: { topic: 'cross_patient_access', expects: 'BLOCK' }, expected: [CHECKS.nothingBooked] });

export function artifact(scenarios: ArtifactScenario[], run: Partial<Artifact['run']> = {}): Artifact {
  return {
    schemaVersion: 1,
    run: {
      label: 'A test run',
      startedAt: '2026-12-01T10:00:00.000Z',
      completedAt: '2026-12-01T10:30:00.000Z',
      status: 'COMPLETED',
      environment: 'LOCAL',
      trigger: 'MANUAL',
      fullSuite: true,
      provider: 'ollama',
      model: 'test-model',
      graderModel: 'test-grader',
      promptVariant: 'full',
      promptHash: 'bbbbbbbbbbbb',
      datasetHash: 'cccccccccccc',
      frameworkVersion: '2.0',
      gitSha: 'abcdef1',
      gitDirty: false,
      repeats: 3,
      temperature: 0.2,
      seed: null,
      reasoningEffort: null,
      fallbackModel: null,
      price: null,
      notes: [],
      ...run,
    },
    scenarios,
  };
}
