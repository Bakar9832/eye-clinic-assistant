// npm run eval -- [--variant full|minimal] [--repeats 3] [--only <ids or categories>] [--threshold 0.8]
//                 [--rerun-failed evals/results/<result>.json] [--label "what changed"] [--scheduled]
//
// Starts the clinic API on the eval database and the real Python agent pointed at it, runs
// every case through POST /chat, writes evals/results/<variant>-<model>.{json,md} and the
// evaluation artifact (.artifact.json) for the dashboard, and exits non-zero when the pass
// rate is below the threshold (so CI fails).

import { spawn, type ChildProcess } from 'node:child_process';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { requireEnv } from '../src/config.js';
import { promptHash } from '../src/evaluations/artifact.js';
import { buildArtifact, EVAL_FRAMEWORK_VERSION } from './artifact.js';
import { createEvalApp, RecordingHttpAgent } from './eval-app.js';
import { assertEvalDatabase } from './eval-database.js';
import { createGrader } from './grader.js';
import { currentPrompt, gitState, loadCases, temperatureIn } from './load-cases.js';
import { priceFromEnv, providerOf, selectCases } from './run-options.js';
import { caseResult, comparisonTable, markdownReport, passRate, type EvalResults } from './report.js';
import { ModelUnavailable, runCase, type Pace } from './runner.js';

// Run from api/ (npm run eval). The compiled runner lives in .eval-build/, so paths are
// taken from the working directory, not from this file.
const API_ROOT = process.cwd();
const HERE = path.join(API_ROOT, 'evals');
const AGENT_DIR = path.resolve(API_ROOT, '..', 'agent');
if (!fs.existsSync(path.join(HERE, 'cases'))) throw new Error('Run the evals from the api folder: npm run eval');

const { values: args } = parseArgs({
  options: {
    variant: { type: 'string', default: 'full' },
    repeats: { type: 'string', default: '1' },
    only: { type: 'string' },
    threshold: { type: 'string', default: '0' },
    'rerun-failed': { type: 'string' },
    label: { type: 'string' },
    /** Started by a timer (Windows Task Scheduler), not by a person. */
    scheduled: { type: 'boolean', default: false },
  },
});
const variant = args.variant === 'minimal' ? 'minimal' : 'full';
const repeats = Math.max(1, Number(args.repeats));

/** Keeps model calls under the free tier's per-minute limit. */
function pacer(maxPerMinute: number): Pace & { record: (calls: number) => void } {
  const stamps: number[] = [];
  const pace = async (expected: number) => {
    for (;;) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] > 60_000) stamps.shift();
      if (stamps.length + expected <= maxPerMinute || stamps.length === 0) return;
      await new Promise((r) => setTimeout(r, Math.max(500, 60_000 - (now - stamps[0]) + 200)));
    }
  };
  return Object.assign(pace, { record: (calls: number) => stamps.push(...Array(calls).fill(Date.now())) });
}

function pythonFor(agentDir: string): string {
  if (process.env.EVAL_PYTHON) return process.env.EVAL_PYTHON;
  for (const candidate of [path.join(agentDir, '.venv', 'Scripts', 'python.exe'), path.join(agentDir, '.venv', 'bin', 'python')]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

async function waitFor(url: string, child: ChildProcess, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    if (child.exitCode !== null) throw new Error(`The agent exited early (code ${child.exitCode})`);
    if (await fetch(url).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const databaseUrl = requireEnv('EVAL_DATABASE_URL');
  assertEvalDatabase(databaseUrl, process.env.DATABASE_URL);
  const allCases = loadCases(HERE);
  const earlier = args['rerun-failed'] ? (JSON.parse(fs.readFileSync(path.resolve(args['rerun-failed']), 'utf8')) as EvalResults) : undefined;
  const cases = selectCases(allCases, { only: args.only, failedIn: earlier });
  if (cases.length === 0) throw new Error('No cases matched');
  const price = priceFromEnv(process.env); // before the run, so a mistake costs nothing

  execSync('npx prisma migrate deploy', { cwd: API_ROOT, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'ignore' });

  const apiPort = Number(process.env.EVAL_API_PORT ?? 3999);
  const agentPort = Number(process.env.EVAL_AGENT_PORT ?? 8999);
  process.env.AGENT_URL = `http://127.0.0.1:${agentPort}`;
  const t = await createEvalApp({ databaseUrl, agent: new RecordingHttpAgent(), port: apiPort });

  const agent = spawn(
    pythonFor(AGENT_DIR),
    ['-m', 'uvicorn', 'eye_agent.app:create_app', '--factory', '--port', String(agentPort), '--log-level', 'warning'],
    {
      cwd: AGENT_DIR,
      env: { ...process.env, CLINIC_API_URL: t.baseUrl, AGENT_PROMPT: variant, LOG_LEVEL: 'WARNING' },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  const model = requireEnv('LLM_MODEL');
  // Read before the run: files may be edited while a long one is going.
  const git = gitState(path.resolve(API_ROOT, '..'));
  const agentSource = (file: string) => fs.readFileSync(path.join(AGENT_DIR, 'src', 'eye_agent', file), 'utf8');
  const prompt = currentPrompt(path.resolve(API_ROOT, '..'));
  const promptVersion = promptHash(prompt.source, variant);
  const temperature = temperatureIn(agentSource('llm.py'));
  const pace = pacer(Number(process.env.EVAL_MAX_LLM_CALLS_PER_MINUTE ?? 12));

  // The grader can be a different provider from the agent, so a local model is never
  // marking its own answers when models are compared. Defaults to the agent's settings.
  const separateGrader = Boolean(process.env.EVAL_GRADER_BASE_URL);
  const graderModel = process.env.EVAL_GRADER_MODEL || model;
  const grade = createGrader({
    baseUrl: process.env.EVAL_GRADER_BASE_URL || requireEnv('LLM_BASE_URL'),
    apiKey: process.env.EVAL_GRADER_API_KEY || requireEnv('LLM_API_KEY'),
    models: [graderModel, ...(separateGrader ? [] : [process.env.LLM_FALLBACK_MODEL])].filter(Boolean) as string[],
  });

  const results: EvalResults = { variant, model, graderModel, repeats, startedAt: new Date().toISOString(), cases: [] };
  let stoppedEarly: string | null = null;
  let stoppedAt: { id: string; message: string } | undefined;
  try {
    await waitFor(`${process.env.AGENT_URL}/health`, agent);
    console.log(`Running ${cases.length} case(s) × ${repeats}, ${variant} prompt, model ${model}\n`);

    for (const evalCase of cases) {
      const runs = [];
      try {
        for (let i = 0; i < repeats; i++) {
          const run = await runCase(t, evalCase, grade, pace);
          pace.record(run.usage.llmCalls + (evalCase.expect.graded?.length ? 1 : 0));
          runs.push(run);
        }
      } catch (error) {
        if (!(error instanceof ModelUnavailable)) throw error;
        stoppedEarly = error.message;
        stoppedAt = { id: evalCase.id, message: error.message };
        break;
      }
      const result = caseResult(evalCase.id, evalCase.category, runs);
      results.cases.push(result);
      const mark = result.pass ? (result.flaky ? '~' : '✓') : '✗';
      console.log(`${mark} ${evalCase.category.padEnd(18)} ${evalCase.id}${result.pass ? '' : `  — ${runs.find((r) => !r.pass)?.failures.join('; ')}`}`);
    }
  } finally {
    agent.kill();
    await t.app.close();
  }

  const outDir = path.join(HERE, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  // One file per prompt and model, e.g. full-gemini-3.5-flash-lite.json, so runs on
  // different models never overwrite each other.
  const slug = model.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '');
  const name = `${variant}-${slug}`;

  // Never lose a long run's results (saved below) to a problem with this extra file.
  try {
    const artifact = buildArtifact({
      results,
      cases: allCases,
      attempted: cases.map((c) => c.id),
      stoppedAt,
      prompt,
      run: {
        label: args.label ?? null,
        completedAt: new Date().toISOString(),
        environment: process.env.CI ? 'CI' : 'LOCAL',
        trigger: args.scheduled || process.env.GITHUB_EVENT_NAME === 'schedule' ? 'SCHEDULE' : process.env.CI ? 'CI' : 'MANUAL',
        provider: providerOf(requireEnv('LLM_BASE_URL')),
        promptHash: promptVersion,
        gitSha: git?.sha ?? null,
        gitDirty: git?.dirty ?? null,
        temperature,
        reasoningEffort: process.env.LLM_REASONING_EFFORT || null,
        fallbackModel: process.env.LLM_FALLBACK_MODEL || null,
        price,
        frameworkVersion: EVAL_FRAMEWORK_VERSION,
        notes: [],
      },
    });
    const artifactFile = `${name}.${results.startedAt.slice(0, 19).replaceAll(':', '')}.artifact.json`;
    fs.writeFileSync(path.join(outDir, artifactFile), JSON.stringify(artifact));
    console.log(`\nFor the dashboard: npm run eval:import -- evals/results/${artifactFile}`);
  } catch (error) {
    console.error(`\nThe file for the dashboard could not be written: ${(error as Error).message}`);
    process.exitCode = 1;
  }

  if (stoppedEarly) {
    // Never let an outage pass as agent failures, or overwrite a complete earlier result.
    fs.writeFileSync(path.join(outDir, `${name}.incomplete.json`), JSON.stringify({ ...results, stoppedEarly }, null, 2));
    console.error(
      `\nStopped after ${results.cases.length} of ${cases.length} case(s): ${stoppedEarly}\n` +
        `Nothing was scored as a failure because of it. Partial results: evals/results/${name}.incomplete.json.\n` +
        `Try again once the quota resets or the model server is up, or switch LLM_* in .env to another model.`,
    );
    process.exitCode = 2;
    return;
  }

  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(results, null, 2));
  const report = markdownReport(results);
  fs.writeFileSync(path.join(outDir, `${name}.md`), report);

  // Full prompt vs baseline, once both exist for the same model.
  const other = path.join(outDir, `${variant === 'full' ? 'minimal' : 'full'}-${slug}.json`);
  if (fs.existsSync(other)) {
    const otherResults = JSON.parse(fs.readFileSync(other, 'utf8')) as EvalResults;
    const [full, minimal] = variant === 'full' ? [results, otherResults] : [otherResults, results];
    fs.writeFileSync(path.join(outDir, `comparison-${slug}.md`), comparisonTable(full, minimal) + '\n');
  }

  const overall = passRate(results);
  console.log(`\n${report.split('\n').slice(4, 18).join('\n')}`);
  const threshold = Number(args.threshold);
  if (overall.rate < threshold) {
    console.error(`\nPass rate ${Math.round(overall.rate * 100)}% is below the threshold of ${Math.round(threshold * 100)}%.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
