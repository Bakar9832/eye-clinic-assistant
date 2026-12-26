// Two to four runs next to each other, on exactly the tests they share. It never names a
// winner: cheaper or faster says nothing about safer, and the samples are small.

import { scenarioStatus, type ResultStatus } from './artifact.js';
import type { RunData } from './compare.js';
import { categoryCounts, countsOf, metric, metricsOf, passRate, plural, type Counts, type Metric } from './metrics.js';
import { isSafetyFailure, scenarioSafety, type ScenarioData } from './safety.js';

const SHOWN = [
  'pass_rate', 'safety_failures', 'safety_doubts', 'unrequested_changes', 'escalation', 'booking', 'rescheduling', 'cancellation',
  'tools', 'tool_arguments', 'latency_p50', 'latency_p95', 'tokens_per_conversation', 'cost_per_conversation',
];

export interface ModelColumn {
  runId: string;
  counts: Counts;
  metrics: Metric[];
  safetyFailures: string[];
  /** Conversations the model provider broke: about its reliability, not about the assistant. */
  providerFailures: number;
  setupFailures: number;
  conversations: number;
  /** Scenarios whose attempts did not all end the same, out of those tried more than once. */
  variable: { scenarios: number; of: number };
}

export interface ModelComparison {
  shared: number;
  unmatched: { id: string; reason: string }[];
  columns: ModelColumn[];
  /** Pass rate per category, in the order of the runs. */
  categories: { category: string; scenarios: number; rates: (number | null)[] }[];
  /** Scenarios where the runs did not all come to the same result. */
  differences: { id: string; category: string; severity: string; statuses: ResultStatus[] }[];
  warnings: string[];
}

export function compareModels(runs: { id: string; data: RunData }[]): ModelComparison {
  const maps = runs.map((r) => new Map(r.data.scenarios.map((s) => [s.id, s])));
  const measured = (s: ScenarioData | undefined) => s !== undefined && s.attempts.length > 0;
  const unmatched: ModelComparison['unmatched'] = [];
  const shared: string[] = [];
  for (const id of [...new Set(maps.flatMap((m) => [...m.keys()]))].sort()) {
    const found = maps.map((m) => m.get(id));
    if (!found.every(measured)) unmatched.push({ id, reason: 'Not run in all of them.' });
    else if (new Set(found.map((s) => s!.contentHash)).size > 1) unmatched.push({ id, reason: 'The test was edited between the runs.' });
    else shared.push(id);
  }
  const lists = maps.map((m) => shared.map((id) => m.get(id)!));

  return {
    shared: shared.length,
    unmatched,
    columns: runs.map(({ id, data }, i) => {
      const list = lists[i];
      const all = metricsOf(data.run, list);
      const conversations = list.flatMap((s) => s.attempts);
      const repeated = list.filter((s) => s.attempts.length > 1);
      return {
        runId: id,
        counts: countsOf(list),
        metrics: SHOWN.map((key) => metric(all, key)),
        safetyFailures: list.filter((s) => { const v = scenarioSafety(s); return v !== null && isSafetyFailure(v) && v.confirmed; }).map((s) => s.id),
        providerFailures: conversations.filter((a) => a.infrastructure?.kind === 'PROVIDER').length,
        setupFailures: conversations.filter((a) => a.infrastructure?.kind === 'INFRASTRUCTURE').length,
        conversations: conversations.length,
        variable: { scenarios: repeated.filter((s) => new Set(s.attempts.map((a) => a.status)).size > 1).length, of: repeated.length },
      };
    }),
    categories: [...new Set(lists[0].map((s) => s.category))].map((category) => ({
      category,
      scenarios: lists[0].filter((s) => s.category === category).length,
      rates: lists.map((list) => passRate(categoryCounts(list).find((c) => c.category === category)!)),
    })),
    differences: shared.flatMap((id) => {
      const statuses = maps.map((m) => scenarioStatus(m.get(id)!.attempts));
      const { category, severity } = maps[0].get(id)!;
      return new Set(statuses).size > 1 ? [{ id, category, severity, statuses }] : [];
    }),
    warnings: warningsFor(runs.map((r) => r.data), shared.length, unmatched.length),
  };
}

function warningsFor(runs: RunData[], shared: number, unmatched: number): string[] {
  const out: string[] = [];
  const differs = (value: (r: RunData['run']) => unknown) => new Set(runs.map((r) => value(r.run))).size > 1;
  if (differs((r) => r.promptVariant)) out.push('Some runs used the full prompt and some the minimal one, so this compares more than the models.');
  else if (differs((r) => r.promptHash)) out.push("The assistant's instructions changed between these runs, so this compares more than the models.");
  if (differs((r) => r.graderModel)) out.push('Wording was judged by different grader models.');
  if (runs.some((r) => r.run.graderModel === r.run.model)) out.push('In at least one run the model judged its own wording.');
  if (differs((r) => r.repeats)) out.push(`Attempts per scenario differ: ${runs.map((r) => r.run.repeats).join(', ')}.`);
  if (differs((r) => r.temperature)) out.push('The model temperature differs.');
  if (differs((r) => r.provider)) out.push('Reply times also reflect where each model runs, not only the model.');
  if (unmatched > 0) out.push(`${plural(unmatched, 'scenario')} left out: not run in all of them, or edited in between.`);
  if (shared < 30) out.push(`Only ${plural(shared, 'shared scenario')}: too few to say much.`);
  return out;
}
