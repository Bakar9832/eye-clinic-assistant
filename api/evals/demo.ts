// The public demo's data: real saved results, read through the same service as the
// dashboard, then cut down to what demo-approved.json names.

import fs from 'node:fs';
import path from 'node:path';
import { AuditService, SYSTEM } from '../src/audit/audit.service.js';
import { Clock } from '../src/clock.js';
import { EvaluationsService } from '../src/evaluations/evaluations.service.js';
import { redactDeep } from '../src/evaluations/redact.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { artifactFromHistory, savedRuns } from './history.js';

interface Approval {
  approvedOn: string;
  why: string;
  baseline: string;
  candidate: string;
  conversations: string[];
}

export const SNAPSHOT_FILE = path.join('..', 'web', 'src', 'evaluations', 'demo-snapshot.json');

class FixedClock extends Clock {
  constructor(private readonly at: Date) {
    super();
  }
  now() {
    return this.at;
  }
}

/** Not secret (this repo is public), but of no use to a visitor: how and where it was run. */
const hideInternals = <T extends object>(run: T) => ({ ...run, gitSha: null, gitDirty: null, promptHash: null, datasetHash: null, environment: null, reasoningEffort: null, fallbackModel: null });

/** Empties the evaluation tables of the database it's given: never the app's own (see the callers). */
export async function buildDemoSnapshot(prisma: PrismaClient, evalsDir: string) {
  const approval = JSON.parse(fs.readFileSync(path.join(evalsDir, 'results', 'history', 'demo-approved.json'), 'utf8')) as Approval;
  const clock = new FixedClock(new Date(`${approval.approvedOn}T00:00:00Z`));
  const evaluations = new EvaluationsService(prisma, clock, new AuditService(prisma, clock));
  await prisma.evaluationRun.deleteMany();
  await prisma.evaluationScenario.deleteMany();

  /** The database's ids, replaced by readable ones that stay the same every time. */
  const names = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const saved of savedRuns(evalsDir)) {
    const { runId } = await evaluations.import(artifactFromHistory(evalsDir, saved), SYSTEM);
    ids.set(saved.file, runId);
    names.set(runId, saved.file === approval.baseline ? 'baseline' : saved.file === approval.candidate ? 'candidate' : `run-${names.size + 1}`);
  }
  const [baseline, candidate] = [approval.baseline, approval.candidate].map((file) => {
    const id = ids.get(file);
    if (!id) throw new Error(`demo-approved.json names ${file}, which is not in runs.json`);
    return id;
  });
  await prisma.evaluationBaseline.create({ data: { runId: baseline, approvedAt: clock.now(), why: approval.why } });

  const overview = await evaluations.overview({ runId: candidate });
  const comparison = await evaluations.compare(baseline, candidate);
  const safety = await evaluations.safety(candidate);
  const results = { baseline: await evaluations.results(baseline, {}), candidate: await evaluations.results(candidate, {}) };
  for (const [run, rows] of Object.entries(results)) for (const r of rows) names.set(r.id, `${run}.${r.scenarioId}`);

  const conversations = [];
  for (const id of approval.conversations) {
    for (const rows of Object.values(results)) {
      const row = rows.find((r) => r.scenarioId === id);
      if (!row) throw new Error(`demo-approved.json names ${id}, which one of the two runs does not have`);
      const { history: _, ...detail } = await evaluations.result(row.id);
      // Without the ids and what the team wrote about them.
      conversations.push({ ...detail, attempts: detail.attempts.map(({ id: _id, reviews: _reviews, requests: _requests, ...a }) => a) });
    }
  }

  const snapshot = {
    approvedOn: approval.approvedOn,
    overview: { ...overview, run: overview.run && hideInternals(overview.run), history: overview.history.map(hideInternals), options: null },
    comparison: { ...comparison, baseline: hideInternals(comparison.baseline), candidate: hideInternals(comparison.candidate) },
    safety: { ...safety, run: hideInternals(safety.run) },
    results,
    conversations,
  };
  let json = JSON.stringify(snapshot);
  for (const [id, name] of names) json = json.replaceAll(id, name);
  // Cleaned once more. An id that slipped through would now read [id].
  return redactDeep(JSON.parse(json)) as object;
}
