// Small decisions of the runner, apart so they can be tested.

import type { ArtifactRun } from '../src/evaluations/artifact.js';
import type { EvalCase } from './case-schema.js';
import type { EvalResults } from './report.js';

/** `only`: ids (or parts of them) and categories, separated by commas. `failedIn`: just the cases that failed there. */
export function selectCases(cases: EvalCase[], { only, failedIn }: { only?: string; failedIn?: EvalResults }): EvalCase[] {
  const wanted = only?.split(',').map((w) => w.trim()).filter(Boolean);
  const failed = failedIn && new Set(failedIn.cases.filter((c) => !c.pass || c.flaky).map((c) => c.id));
  return cases.filter((c) => (!wanted || wanted.some((w) => c.id.includes(w) || c.category === w)) && (!failed || failed.has(c.id)));
}

const HOSTS: [RegExp, string][] = [
  [/(^|\.)googleapis\.com$/, 'google'],
  [/(^|\.)groq\.com$/, 'groq'],
  [/(^|\.)openai\.com$/, 'openai'],
];

/** A name for whoever runs the model, from its address. The address itself is never saved. */
export function providerOf(baseUrl: string): string {
  const { hostname, port } = new URL(baseUrl);
  if (hostname === 'localhost' || hostname === '127.0.0.1') return port === '11434' ? 'ollama' : port === '1234' ? 'lm-studio' : 'local';
  return HOSTS.find(([pattern]) => pattern.test(hostname))?.[1] ?? 'other';
}

/** Prices change and differ per plan, so none are written in code: without both, no cost is shown. */
export function priceFromEnv(env: Record<string, string | undefined>): ArtifactRun['price'] {
  const [input, output] = [env.EVAL_PRICE_INPUT_PER_MILLION, env.EVAL_PRICE_OUTPUT_PER_MILLION];
  if (!input && !output) return null;
  const [inputPerMillion, outputPerMillion] = [Number(input || NaN), Number(output || NaN)];
  if (!(inputPerMillion >= 0) || !(outputPerMillion >= 0)) {
    throw new Error('Set both EVAL_PRICE_INPUT_PER_MILLION and EVAL_PRICE_OUTPUT_PER_MILLION (US dollars), or neither.');
  }
  return { currency: 'USD', inputPerMillion, outputPerMillion };
}
