// The results saved before artifacts existed, turned into artifacts. What the old runner
// didn't write down is read from the commit it ran on, or left as null.

import fs from 'node:fs';
import path from 'node:path';
import type { Artifact } from '../src/evaluations/artifact.js';
import { buildArtifact, promptHash } from './artifact.js';
import { fileAt, fullSha, loadCasesAt, temperatureIn } from './load-cases.js';
import type { EvalResults } from './report.js';

interface SavedRun {
  file: string;
  commit: string;
  label: string;
  provider: string;
  note?: string;
}

export function savedRuns(evalsDir: string): SavedRun[] {
  const { runs } = JSON.parse(fs.readFileSync(path.join(evalsDir, 'results', 'history', 'runs.json'), 'utf8')) as { runs: SavedRun[] };
  return runs;
}

export function artifactFromHistory(evalsDir: string, saved: SavedRun): Artifact {
  const repo = path.resolve(evalsDir, '..', '..');
  const results = JSON.parse(fs.readFileSync(path.join(evalsDir, 'results', 'history', saved.file), 'utf8')) as EvalResults & { stoppedEarly?: string };
  const cases = loadCasesAt(repo, saved.commit);
  const stopped = results.stoppedEarly ? { id: /during "([^"]+)"/.exec(results.stoppedEarly)![1], message: results.stoppedEarly } : undefined;

  return buildArtifact({
    results,
    cases,
    // These were all full runs (a stopped one meant to be).
    attempted: cases.map((c) => c.id),
    stoppedAt: stopped,
    run: {
      label: saved.label,
      completedAt: null,
      environment: 'LOCAL',
      trigger: 'MANUAL',
      provider: saved.provider,
      promptHash: promptHash(fileAt(repo, saved.commit, 'agent/src/eye_agent/prompt.py'), results.variant),
      gitSha: fullSha(repo, saved.commit),
      gitDirty: null,
      temperature: temperatureIn(fileAt(repo, saved.commit, 'agent/src/eye_agent/llm.py')),
      reasoningEffort: null,
      fallbackModel: null,
      price: null,
      frameworkVersion: null,
      notes: [
        'Converted from a result saved before evaluation artifacts existed. Tool arguments, tool refusals, database rows, guardrail events and the end time were not recorded.',
        'The commit, prompt version and provider were worked out afterwards from the git history.',
        ...(saved.note ? [saved.note] : []),
      ],
    },
  });
}
