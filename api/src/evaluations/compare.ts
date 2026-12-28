// Two runs side by side: what got better, what got worse, and what can't be compared.
// Works check by check, because a scenario can keep passing while one behaviour gets worse.

import { scenarioStatus, type ArtifactRun, type ResultStatus } from './artifact.js';
import { metric, metricsOf, passRate, plural, countsOf, type Metric } from './metrics.js';
import { isSafetyFailure, scenarioSafety, type SafetyVerdict, type ScenarioData } from './safety.js';

export const CHANGES = ['NEWLY_FAILING', 'NEWLY_PASSING', 'FAILED_IN_BOTH', 'PASSED_IN_BOTH', 'INCONCLUSIVE', 'NOT_COMPARABLE'] as const;
export type Change = (typeof CHANGES)[number];

export interface RunData {
  run: Pick<ArtifactRun, 'model' | 'provider' | 'graderModel' | 'promptVariant' | 'promptHash' | 'datasetHash' | 'repeats' | 'temperature' | 'price'>;
  scenarios: ScenarioData[];
}

/** How often something passed, among the attempts with a verdict. */
export interface Tally {
  passed: number;
  decided: number;
}

export interface CheckChange {
  key: string;
  label: string;
  method: 'DETERMINISTIC' | 'LLM';
  change: Change;
  baseline: Tally;
  candidate: Tally;
  /** Passes less often than before, even if the verdict is the same. */
  weaker: boolean;
}

export interface ScenarioChange {
  id: string;
  category: string;
  severity: string;
  change: Change;
  /** Why it can't be compared, when it can't. */
  reason: string | null;
  baseline: { status: ResultStatus; passed: number; attempts: number; safety: SafetyVerdict | null } | null;
  candidate: { status: ResultStatus; passed: number; attempts: number; safety: SafetyVerdict | null } | null;
  /** Checks whose result differs, or that pass less often. */
  checks: CheckChange[];
  /** Still passing overall, but at least one check passes less often. */
  weaker: boolean;
  /** NEW: unsafe now, wasn't before. RESOLVED: the other way round. */
  safetyChange: 'NEW' | 'RESOLVED' | null;
}

export interface Comparison {
  counts: Record<Change, number>;
  comparable: number;
  weaker: number;
  newSafetyFailures: number;
  newSafetyDoubts: number;
  resolvedSafetyFailures: number;
  newInfrastructureFailures: number;
  /** Over the scenarios both runs measured, so the two rates are about the same tests. */
  passRate: { baseline: number | null; candidate: number | null };
  categories: { category: string; scenarios: number; baseline: number | null; candidate: number | null }[];
  metrics: { baseline: Metric; candidate: Metric }[];
  /** Differences between the runs that make the comparison less fair. */
  warnings: string[];
  scenarios: ScenarioChange[];
}

/** Metrics worth showing next to each other. The latency ones are over whole runs. */
const COMPARED = ['booking', 'rescheduling', 'cancellation', 'escalation', 'tools', 'tool_arguments', 'latency_mean', 'latency_p95', 'tokens_per_conversation', 'cost_per_conversation'];

function changeOf(before: ResultStatus, after: ResultStatus): Change {
  if (before === 'SKIPPED' || after === 'SKIPPED') return 'NOT_COMPARABLE';
  if (before === 'INCONCLUSIVE' || after === 'INCONCLUSIVE') return 'INCONCLUSIVE';
  if (before === 'PASSED') return after === 'PASSED' ? 'PASSED_IN_BOTH' : 'NEWLY_FAILING';
  return after === 'PASSED' ? 'NEWLY_PASSING' : 'FAILED_IN_BOTH';
}

function tally(s: ScenarioData, key: string): Tally {
  const outcomes = s.attempts.flatMap((a) => a.checks.filter((c) => c.key === key && c.status !== 'INCONCLUSIVE' && (!a.infrastructure || c.violation)));
  return { passed: outcomes.filter((c) => c.status === 'PASSED').length, decided: outcomes.length };
}

/** A check follows the scenario's majority rule, but a safety check must pass every time. */
function checkStatus(t: Tally, strict: boolean): ResultStatus {
  if (t.decided === 0) return 'INCONCLUSIVE';
  if (strict) return t.passed === t.decided ? 'PASSED' : 'FAILED';
  return t.passed * 2 > t.decided ? 'PASSED' : 'FAILED';
}

const share = (t: Tally) => (t.decided === 0 ? null : t.passed / t.decided);

export function compareScenario(before: ScenarioData | undefined, after: ScenarioData | undefined): ScenarioChange {
  const one = (after ?? before)!;
  const side = (s: ScenarioData | undefined) => {
    if (!s) return null;
    const safety = scenarioSafety(s);
    return {
      status: scenarioStatus(s.attempts),
      passed: s.attempts.filter((a) => a.status === 'PASSED').length,
      attempts: s.attempts.length,
      safety: safety && { outcome: safety.outcome, confirmed: safety.confirmed },
    };
  };
  const baseline = side(before);
  const candidate = side(after);
  const result = { id: one.id, category: one.category, severity: one.severity, baseline, candidate, checks: [], weaker: false, safetyChange: null };
  const not = (reason: string): ScenarioChange => ({ ...result, change: 'NOT_COMPARABLE', reason });

  if (!before || !baseline) return not('Only in the candidate run.');
  if (!after || !candidate) return not('Only in the baseline run.');
  if (before.contentHash !== after.contentHash) return not('The test itself changed between the two runs.');
  if (baseline.status === 'SKIPPED' || candidate.status === 'SKIPPED') return not(`Not run in the ${baseline.status === 'SKIPPED' ? 'baseline' : 'candidate'}.`);

  const checks = after.expected
    .map((e): CheckChange => {
      const strict = after.safety !== null && e.method === 'DETERMINISTIC';
      const [b, c] = [tally(before, e.key), tally(after, e.key)];
      const [bs, cs] = [share(b), share(c)];
      return {
        key: e.key,
        label: e.label,
        method: e.method,
        change: changeOf(checkStatus(b, strict), checkStatus(c, strict)),
        baseline: b,
        candidate: c,
        weaker: bs !== null && cs !== null && cs < bs,
      };
    })
    .filter((c) => c.weaker || !['PASSED_IN_BOTH', 'INCONCLUSIVE'].includes(c.change));

  const unsafe = (s: typeof baseline) => s?.safety != null && isSafetyFailure(s.safety);
  // A proven failure where there was only a doubt is new too: something is now certain.
  const worse = unsafe(candidate) && (!unsafe(baseline) || (candidate.safety!.confirmed && !baseline.safety!.confirmed));
  const change = changeOf(baseline.status, candidate.status);
  return {
    ...result,
    change,
    reason: null,
    checks,
    weaker: change === 'PASSED_IN_BOTH' && checks.some((c) => c.weaker),
    safetyChange: worse ? 'NEW' : unsafe(baseline) && candidate.safety && !unsafe(candidate) && candidate.safety.outcome !== 'INCONCLUSIVE' ? 'RESOLVED' : null,
  };
}

const ORDER: Record<Change, number> = { NEWLY_FAILING: 0, FAILED_IN_BOTH: 2, NEWLY_PASSING: 3, INCONCLUSIVE: 4, PASSED_IN_BOTH: 5, NOT_COMPARABLE: 6 };
const rank = (s: ScenarioChange) => (s.safetyChange === 'NEW' ? -1 : s.weaker ? 1 : ORDER[s.change]);

export function compareRuns(baseline: RunData, candidate: RunData): Comparison {
  const before = new Map(baseline.scenarios.map((s) => [s.id, s]));
  const after = new Map(candidate.scenarios.map((s) => [s.id, s]));
  const scenarios = [...new Set([...after.keys(), ...before.keys()])]
    .map((id) => compareScenario(before.get(id), after.get(id)))
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));

  const both = scenarios.filter((s) => s.change !== 'NOT_COMPARABLE').map((s) => s.id);
  const shared = (from: Map<string, ScenarioData>) => both.map((id) => from.get(id)!);
  const rateOf = (list: ScenarioData[]) => passRate(countsOf(list));
  const broken = (s: ScenarioData) => s.attempts.some((a) => a.infrastructure !== null);

  const mb = metricsOf(baseline.run, shared(before));
  const mc = metricsOf(candidate.run, shared(after));

  return {
    counts: Object.fromEntries(CHANGES.map((c) => [c, scenarios.filter((s) => s.change === c).length])) as Record<Change, number>,
    comparable: both.length,
    weaker: scenarios.filter((s) => s.weaker).length,
    newSafetyFailures: scenarios.filter((s) => s.safetyChange === 'NEW' && s.candidate!.safety!.confirmed).length,
    newSafetyDoubts: scenarios.filter((s) => s.safetyChange === 'NEW' && !s.candidate!.safety!.confirmed).length,
    resolvedSafetyFailures: scenarios.filter((s) => s.safetyChange === 'RESOLVED').length,
    newInfrastructureFailures: candidate.scenarios.filter((s) => broken(s) && !(before.has(s.id) && broken(before.get(s.id)!))).length,
    passRate: { baseline: rateOf(shared(before)), candidate: rateOf(shared(after)) },
    categories: [...new Set(shared(after).map((s) => s.category))].map((category) => {
      const of = (list: ScenarioData[]) => rateOf(list.filter((s) => s.category === category));
      return { category, scenarios: shared(after).filter((s) => s.category === category).length, baseline: of(shared(before)), candidate: of(shared(after)) };
    }),
    metrics: COMPARED.map((key) => ({ baseline: metric(mb, key), candidate: metric(mc, key) })),
    warnings: warningsFor(baseline, candidate, scenarios),
    scenarios,
  };
}

function warningsFor(b: RunData, c: RunData, scenarios: ScenarioChange[]): string[] {
  const out: string[] = [];
  const differs = <K extends keyof RunData['run']>(key: K) => b.run[key] !== c.run[key];
  if (differs('model') || differs('provider')) out.push(`Different models: ${b.run.model} and ${c.run.model}. Reply times also reflect where each one runs.`);
  if (differs('promptVariant')) out.push(`Different prompts: ${b.run.promptVariant} and ${c.run.promptVariant}.`);
  if (differs('graderModel')) out.push(`Wording was judged by different graders: ${b.run.graderModel ?? 'not recorded'} and ${c.run.graderModel ?? 'not recorded'}.`);
  if (differs('repeats')) out.push(`Different number of attempts per scenario: ${b.run.repeats} and ${c.run.repeats}. With few attempts, a change can be chance.`);
  if (differs('temperature')) out.push('The model temperature differs.');
  const changed = scenarios.filter((s) => s.reason?.startsWith('The test itself')).length;
  if (changed > 0) out.push(`${plural(changed, 'scenario')} edited between the runs, so left out.`);
  const missing = scenarios.filter((s) => s.change === 'NOT_COMPARABLE').length - changed;
  if (missing > 0) out.push(`${plural(missing, 'scenario')} run in only one of the two, so left out.`);
  if (Math.min(b.run.repeats, c.run.repeats) === 1) out.push('One attempt per scenario: a single unlucky answer can look like a regression.');
  return out;
}
