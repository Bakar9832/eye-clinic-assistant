// npm run eval:gate -- evals/results/<run>.artifact.json [--baseline <run>] [--mode report|enforce]
// npm run eval:gate -- --latest
//
// The release decision for CI, from files alone: no model, no database, no secret. A run is
// an .artifact.json file, or the name of an older result listed in results/history/runs.json.
// --latest judges the last run saved in this repo against today's prompt and scenarios.
//
// Exit codes: 0 fine (always, in report mode) · 1 blocked · 2 the gate itself failed ·
// 3 needs a review (only with --fail-on-review). Report mode is the default.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findRun, latestSavedRun } from './history.js';
import { gate, modeFrom } from './gate-rules.js';
import { scenarioOf } from './artifact.js';
import { currentPrompt, loadCases } from './load-cases.js';

const HERE = path.join(process.cwd(), 'evals');

function main(): number {
  const { values, positionals } = parseArgs({
    options: {
      latest: { type: 'boolean', default: false },
      baseline: { type: 'string' },
      mode: { type: 'string' },
      'fail-on-review': { type: 'boolean', default: false },
      out: { type: 'string', default: path.join('evals', 'results', 'release-summary.json') },
    },
    allowPositionals: true,
  });
  if (values.latest === (positionals.length > 0) || positionals.length > 1) throw new Error('Name one run, or use --latest.');
  const mode = modeFrom(values.mode ?? process.env.EVAL_GATE_MODE);
  const candidate = values.latest ? latestSavedRun(HERE) : findRun(HERE, positionals[0]);
  const { markdown, summary, exitCode } = gate({
    candidate,
    baseline: values.baseline ? findRun(HERE, values.baseline) : approvedBaseline(),
    mode,
    failOnReview: values['fail-on-review'],
    current: { scenarios: loadCases(HERE).map(scenarioOf), promptSource: currentPrompt(path.resolve(HERE, '..', '..')).source },
    heading: values.latest ? 'The last evaluated version of the assistant' : 'Release check',
  });

  fs.mkdirSync(path.dirname(values.out), { recursive: true });
  fs.writeFileSync(values.out, JSON.stringify(summary, null, 2) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
  return exitCode;
}

/** evals/results/baseline.json: { "run": "<file or saved name>" }. Committing it is the approval. */
function approvedBaseline() {
  const file = path.join(HERE, 'results', 'baseline.json');
  if (!fs.existsSync(file)) return null;
  const { run } = JSON.parse(fs.readFileSync(file, 'utf8')) as { run: string };
  return findRun(HERE, run);
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`The release check could not run: ${(error as Error).message}`);
  process.exitCode = 2;
}
