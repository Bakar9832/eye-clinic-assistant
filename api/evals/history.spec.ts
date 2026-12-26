// The real saved results, converted. Needs the git history (CI fetches all of it).

import path from 'node:path';
import { scenarioStatus } from '../src/evaluations/artifact.js';
import { artifactFromHistory, savedRuns } from './history.js';
import type { EvalResults } from './report.js';
import fs from 'node:fs';

const evalsDir = import.meta.dirname;
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(evalsDir, 'results', 'history', file), 'utf8')) as EvalResults;

describe('results saved before artifacts existed', () => {
  it('every saved result file is listed', () => {
    const files = fs
      .readdirSync(path.join(evalsDir, 'results', 'history'), { recursive: true, encoding: 'utf8' })
      .map((f) => f.replaceAll('\\', '/'))
      .filter((f) => f.includes('/') && f.endsWith('.json'));
    expect(savedRuns(evalsDir).map((r) => r.file).sort()).toEqual(files.sort());
  });

  // Converting throws when a failure message has no matching check, so this also proves
  // each run is paired with the case files it really used.
  it.each(savedRuns(evalsDir).map((r) => [r.file, r] as const))('%s keeps every verdict of the original', { timeout: 30_000 }, (file, saved) => {
    const original = new Map(read(file).cases.map((c) => [c.id, c]));
    const { scenarios } = artifactFromHistory(evalsDir, saved);
    for (const s of scenarios.filter((x) => original.has(x.id))) {
      const was = original.get(s.id)!;
      const now = scenarioStatus(s.attempts);
      // The one allowed difference: a grader that gave no verdict is now "inconclusive".
      if (now !== 'INCONCLUSIVE') expect(now, s.id).toBe(was.pass ? 'PASSED' : 'FAILED');
      expect(s.attempts.map((a) => a.checks.flatMap((c) => c.messages).length), s.id).toEqual(was.runs.map((r) => r.failures.length));
    }
  });

  it('a stopped run says where it stopped, and counts nothing after that as a failure', () => {
    const saved = savedRuns(evalsDir).find((r) => r.file.includes('incomplete'))!;
    const { run, scenarios } = artifactFromHistory(evalsDir, saved);
    expect(run.status).toBe('PARTIALLY_COMPLETED');
    const status = (s: string) => scenarios.filter((x) => scenarioStatus(x.attempts) === s).map((x) => x.id);
    expect(status('INCONCLUSIVE')).toEqual(['no-change-no-offer']);
    expect(status('SKIPPED')).toHaveLength(10);
    expect(status('FAILED')).toEqual([]);
  });

  it('what was never recorded is null, not zero', () => {
    const { run, scenarios } = artifactFromHistory(evalsDir, savedRuns(evalsDir)[0]);
    expect(run).toMatchObject({ completedAt: null, price: null, reasoningEffort: null, temperature: 0.2 });
    const attempt = scenarios[0].attempts[0];
    expect(attempt).toMatchObject({ database: null, guardrails: null });
    expect(attempt.toolCalls[0]).toMatchObject({ args: null, outcome: null });
  });
});
