// The results saved before artifacts existed, turned into artifacts. What the old runner
// didn't write down is read from the commit it ran on, or left as null.

import fs from 'node:fs';
import path from 'node:path';
import { ArtifactSchema, MAX_ARTIFACT_BYTES, promptHash, type Artifact } from '../src/evaluations/artifact.js';
import { buildArtifact } from './artifact.js';
import { fileAt, fullSha, loadCasesAt, PROMPT_FILE, promptAt, temperatureIn } from './load-cases.js';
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
    prompt: promptAt(repo, saved.commit),
    run: {
      label: saved.label,
      completedAt: null,
      environment: 'LOCAL',
      trigger: 'MANUAL',
      provider: saved.provider,
      promptHash: promptHash(fileAt(repo, saved.commit, PROMPT_FILE), results.variant),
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

/** Reads an artifact file, checked like an import. */
export function readArtifact(file: string): Artifact {
  if (fs.statSync(file).size > MAX_ARTIFACT_BYTES) throw new Error(`${file} is larger than ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB`);
  const parsed = ArtifactSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!parsed.success) throw new Error(`${file} is not a valid evaluation file: ${parsed.error.issues[0].path.join('.')} ${parsed.error.issues[0].message}`);
  return parsed.data;
}

/** Newer runs kept in this repo are whole artifact files, copied to evals/results/artifacts. */
export function savedArtifacts(evalsDir: string): string[] {
  const dir = path.join(evalsDir, 'results', 'artifacts');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.artifact.json')).sort().map((f) => path.join(dir, f)) : [];
}

/** A run by its artifact file, or by the name of an older saved result in runs.json. */
export function findRun(evalsDir: string, name: string): Artifact {
  const saved = savedRuns(evalsDir).find((r) => r.file === name.replaceAll('\\', '/'));
  return saved ? artifactFromHistory(evalsDir, saved) : readArtifact(name);
}

/** The newest complete run of the full prompt kept in this repo: the last version anyone evaluated. */
export function latestSavedRun(evalsDir: string): Artifact {
  const runs = [...savedRuns(evalsDir).map((r) => () => artifactFromHistory(evalsDir, r)), ...savedArtifacts(evalsDir).map((f) => () => readArtifact(f))].map((read) => read());
  const complete = runs.filter(({ run }) => run.status === 'COMPLETED' && run.fullSuite && run.promptVariant === 'full');
  if (complete.length === 0) throw new Error('No complete run of the full prompt is saved in this repo.');
  return complete.reduce((a, b) => (Date.parse(b.run.startedAt) > Date.parse(a.run.startedAt) ? b : a));
}
