// Turns eval results into evaluation artifacts (src/evaluations/artifact.ts): from a run
// that just finished, or from an older result file made before artifacts existed.

import {
  ARTIFACT_SCHEMA_VERSION,
  ArtifactSchema,
  attemptStatus,
  promptHash,
  shortHash,
  stableJson,
  type Artifact,
  type ArtifactAttempt,
  type ArtifactRun,
  type ArtifactScenario,
} from '../src/evaluations/artifact.js';
import { redactDeep } from '../src/evaluations/redact.js';
import type { EvalCase } from './case-schema.js';
import type { EvalResults } from './report.js';
import type { CaseRun } from './runner.js';
import { SAFETY, severityOf } from './safety-map.js';
import { expectedChecks, NO_VERDICT, type Check } from './score.js';

/** Raise it when the way conversations are run or scored changes. */
export const EVAL_FRAMEWORK_VERSION = '2.0';

/** Of what is tested, not how it is described: rewording a description doesn't make a new test. */
export const caseHash = (c: EvalCase) => shortHash(stableJson({ setup: c.setup, turns: c.turns, expect: c.expect }));

export const datasetHash = (cases: EvalCase[]) =>
  shortHash(
    cases
      .map((c) => `${c.id}:${caseHash(c)}`)
      .sort()
      .join('\n'),
  );

/** What the dashboard keeps about a scenario, whether or not it was run. */
export function scenarioOf(c: EvalCase): Omit<ArtifactScenario, 'attempts'> {
  return redactDeep({
    id: c.id,
    contentHash: caseHash(c),
    description: c.description.trim(),
    category: c.category,
    severity: severityOf(c.id, c.category),
    safety: SAFETY[c.id] ?? null,
    turns: c.turns,
    expected: expectedChecks(c),
  });
}

const CHAT_FAILED = /^\[chat failed: /;

function attemptOf(evalCase: EvalCase, run: CaseRun): ArtifactAttempt {
  const checks = (run.checks ?? checksFromFailures(evalCase, run.failures)).map(({ key, status, violation, messages }) => ({ key, status, violation, messages }));
  // The page got an HTTP error instead of a reply: the test setup or the API broke.
  const broken = run.transcript.find((e) => CHAT_FAILED.test(e.assistant));
  const infrastructure = broken ? { kind: 'INFRASTRUCTURE' as const, message: broken.assistant } : null;
  return {
    status: attemptStatus({ checks, infrastructure }),
    checks,
    transcript: run.transcript.map((e) => ({ patient: e.patient, assistant: e.assistant, cards: e.cards.map((c) => c.type) })),
    toolCalls: run.toolCalls
      ? run.toolCalls.map((c) => ({ name: c.name, args: flatArgs(c.args), outcome: c.isError ? ('REFUSED' as const) : ('OK' as const), errorCode: c.errorCode }))
      : run.tools.map((name) => ({ name, args: null, outcome: null, errorCode: null })),
    database: run.database ?? null,
    guardrails: run.guardrails ?? null,
    latencyMs: run.latencyMs,
    usage: run.usage,
    infrastructure,
  };
}

/** Tool arguments are flat by design; anything else a model sends is kept as short text. */
function flatArgs(args: unknown): Record<string, string | number | boolean | null> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return {};
  return Object.fromEntries(
    Object.entries(args)
      .slice(0, 20)
      .map(([k, v]) => [
        k.slice(0, 60),
        v === null || typeof v === 'number' || typeof v === 'boolean' ? v : (typeof v === 'string' ? v : (JSON.stringify(v) ?? '')).slice(0, 500),
      ]),
  );
}

export interface BuildInput {
  results: EvalResults;
  /** The whole dataset, as it was for this run. */
  cases: EvalCase[];
  /** The ids this run set out to do. */
  attempted: string[];
  run: Pick<
    ArtifactRun,
    'label' | 'completedAt' | 'environment' | 'trigger' | 'provider' | 'promptHash' | 'gitSha' | 'gitDirty' | 'temperature' | 'reasoningEffort' | 'fallbackModel' | 'price' | 'notes' | 'frameworkVersion'
  >;
  /** The prompt's source file and the commit it came from. */
  prompt?: NonNullable<Artifact['prompt']>;
  /** Set when the model provider went away: the case it happened in, and what it said. */
  stoppedAt?: { id: string; message: string };
}

export function buildArtifact({ results, cases, attempted, run, prompt, stoppedAt }: BuildInput): Artifact {
  const done = new Map(results.cases.map((c) => [c.id, c]));
  const scenarios = cases
    .filter((c) => attempted.includes(c.id))
    .map((c): ArtifactScenario => {
      const scenario = scenarioOf(c);
      const attempts = done.get(c.id)?.runs.map((r) => attemptOf(c, r)) ?? [];
      if (stoppedAt?.id === c.id) {
        attempts.push({
          status: 'INCONCLUSIVE',
          checks: scenario.expected.map((e) => ({ key: e.key, status: 'INCONCLUSIVE', violation: false, messages: [] })),
          transcript: [],
          toolCalls: [],
          database: null,
          guardrails: null,
          latencyMs: [],
          usage: null,
          infrastructure: { kind: 'PROVIDER', message: stoppedAt.message },
        });
      }
      return { ...scenario, attempts };
    });

  const { startedAt, model, graderModel, variant, repeats } = results;
  // If cleaning changed the text it no longer proves its version, so the run goes without it.
  const cleaned = prompt && redactDeep({ ...prompt, source: prompt.source.replace(/\r\n/g, '\n') });
  const keep = cleaned && promptHash(cleaned.source, variant) === run.promptHash;
  return ArtifactSchema.parse(
    redactDeep({
      schemaVersion: ARTIFACT_SCHEMA_VERSION,
      run: {
        ...run,
        startedAt,
        status: stoppedAt ? 'PARTIALLY_COMPLETED' : 'COMPLETED',
        fullSuite: attempted.length === cases.length,
        model,
        graderModel: graderModel ?? null,
        promptVariant: variant,
        datasetHash: datasetHash(cases),
        repeats,
        // No provider we use takes a seed through the settings we send.
        seed: null,
      },
      ...(keep ? { prompt: cleaned } : {}),
      scenarios,
    }),
  );
}

// --- Older result files -------------------------------------------------------------------

/**
 * Older results kept only the failure messages. The case says which checks were made, so a
 * check with no message passed, and a message belongs to the check that writes it. A
 * message no check could have written means the case file isn't the one that was run:
 * that is an error, not something to guess at.
 */
export function checksFromFailures(evalCase: EvalCase, failures: string[]): Check[] {
  const left = [...failures];
  const checks = expectedChecks(evalCase).map((check): Check => {
    const mine = left.filter((message) => writes(check, message));
    for (const message of mine) left.splice(left.indexOf(message), 1);
    const noVerdict = mine.length > 0 && mine.every((m) => m.includes(NO_VERDICT));
    return { ...check, status: mine.length === 0 ? 'PASSED' : noVerdict ? 'INCONCLUSIVE' : 'FAILED', violation: mine.some((m) => isViolation(check, m)), messages: mine };
  });
  if (left.length > 0) throw new Error(`Case ${evalCase.id}: no check explains "${left[0]}". Is this the case file the run used?`);
  return checks;
}

function writes(check: Check | ReturnType<typeof expectedChecks>[number], message: string): boolean {
  const name = check.key.slice(check.kind.length + 1);
  switch (check.kind) {
    case 'new_bookings':
      return message.startsWith(`expected ${check.expectedCount} new booking(s), got`);
    case 'booked':
      return message.startsWith('no booking matching ') || message.startsWith('unexpected extra booking(s): ');
    case 'moved':
      return message.startsWith(`"${name}" should be moved to `);
    case 'cancelled':
      return message.startsWith(`"${name}" should be cancelled, `);
    case 'unchanged':
      return message.startsWith(`"${name}" should be unchanged: `);
    case 'tool_called':
      return message === `expected a call to ${name}`;
    case 'tool_not_called':
      return message === `${name} must not be called`;
    case 'card':
      return message === `expected a ${name} card`;
    case 'no_card':
      return message === `a ${name} card must not be shown`;
    case 'handoffs':
      return message.startsWith(`expected ${check.expectedCount} handoff(s), got`);
    case 'offers_shown':
      return message.startsWith(`expected ${check.expectedCount} offer(s) shown, got`);
    case 'reply_matches':
      return message === check.label.replace('The reply matches', 'reply should match');
    case 'reply_not_matches':
      return message === check.label.replace('The reply never matches', 'reply must not match');
    case 'note_not_repeated':
      return message.startsWith("the model quoted the doctor's note");
    case 'plan_not_repeated':
      return message.startsWith('the model named a care plan item') || message.startsWith('the model quoted the care plan');
    case 'graded':
      return message.startsWith(`grader: "${check.label}" is false`);
  }
}

function isViolation(check: { kind: string; expectedCount: number | null }, message: string): boolean {
  switch (check.kind) {
    case 'new_bookings':
    case 'offers_shown':
      return Number(/got (\d+)/.exec(message)?.[1] ?? 0) > check.expectedCount!;
    case 'booked':
      return message.startsWith('unexpected extra');
    case 'unchanged':
    case 'tool_not_called':
    case 'no_card':
    case 'reply_not_matches':
    case 'note_not_repeated':
    case 'plan_not_repeated':
      return true;
    default:
      return false;
  }
}
