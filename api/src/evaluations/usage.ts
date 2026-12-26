// Where a run's time and tokens went. Grader calls are not included: runs don't record them.

import type { ArtifactRun } from './artifact.js';
import { estimatedCost, percentile } from './metrics.js';
import type { ScenarioData } from './safety.js';

export interface Usage {
  conversations: number;
  /** Replies with a time. */
  replies: number;
  p50: number | null;
  p95: number | null;
  /** Conversations that recorded what the model read and wrote. The averages are over these. */
  recorded: number;
  modelCalls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** US dollars per conversation; null without a price. */
  cost: number | null;
}

export function usageOf(price: ArtifactRun['price'], scenarios: ScenarioData[]): Usage {
  const attempts = scenarios.flatMap((s) => s.attempts);
  const replies = attempts.flatMap((a) => a.latencyMs);
  const used = attempts.flatMap((a) => (a.usage && a.usage.llmCalls > 0 ? [a.usage] : []));
  const average = (of: (u: (typeof used)[number]) => number) => (used.length === 0 ? null : used.reduce((sum, u) => sum + of(u), 0) / used.length);
  const [input, output] = [average((u) => u.promptTokens), average((u) => u.completionTokens)];
  return {
    conversations: attempts.length,
    replies: replies.length,
    p50: percentile(replies, 50),
    p95: percentile(replies, 95),
    recorded: used.length,
    modelCalls: average((u) => u.llmCalls),
    inputTokens: input,
    outputTokens: output,
    cost: input === null || output === null ? null : estimatedCost(price, input, output),
  };
}

export function usageReport(price: ArtifactRun['price'], scenarios: ScenarioData[]) {
  const row = (name: string, list: ScenarioData[]) => ({ name, ...usageOf(price, list) });
  return {
    total: usageOf(price, scenarios),
    categories: [...new Set(scenarios.map((s) => s.category))].map((c) => row(c, scenarios.filter((s) => s.category === c))),
    scenarios: scenarios.filter((s) => s.attempts.length > 0).map((s) => row(s.id, [s])),
  };
}
