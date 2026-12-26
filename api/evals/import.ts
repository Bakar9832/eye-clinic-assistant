// npm run eval:import -- evals/results/<run>.artifact.json ...
// npm run eval:import -- --history
//
// Puts finished runs into the dashboard's database (DATABASE_URL), through the same checks
// as an upload. --history: the results saved in this repo before artifacts existed. Both
// also tell the dashboard which scenarios make up today's dataset. Safe to repeat.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AuditService, SYSTEM } from '../src/audit/audit.service.js';
import { SystemClock } from '../src/clock.js';
import { requireEnv } from '../src/config.js';
import { MAX_ARTIFACT_BYTES } from '../src/evaluations/artifact.js';
import { EvaluationsService } from '../src/evaluations/evaluations.service.js';
import { createPrismaClient } from '../src/prisma/create-client.js';
import { scenarioOf } from './artifact.js';
import { artifactFromHistory, savedRuns } from './history.js';
import { loadCases } from './load-cases.js';

const HERE = path.join(process.cwd(), 'evals');

const { values, positionals } = parseArgs({ options: { history: { type: 'boolean', default: false } }, allowPositionals: true });
if (!values.history && positionals.length === 0) throw new Error('Name the .artifact.json files to import, or use --history.');

const prisma = createPrismaClient(requireEnv('DATABASE_URL'));
const clock = new SystemClock();
const evaluations = new EvaluationsService(prisma, clock, new AuditService(prisma, clock));
try {
  const files = positionals.map((file) => ({
    name: file,
    read: (): unknown => {
      if (fs.statSync(file).size > MAX_ARTIFACT_BYTES) throw new Error(`${file} is larger than ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB`);
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    },
  }));
  const history = values.history ? savedRuns(HERE).map((saved) => ({ name: saved.file, read: (): unknown => artifactFromHistory(HERE, saved) })) : [];
  for (const { name, read } of [...history, ...files]) {
    const { created } = await evaluations.import(read(), SYSTEM);
    console.log(`${created ? 'Imported' : 'Already there'}: ${name}`);
  }
  const cases = loadCases(HERE);
  await evaluations.setCurrentScenarios(cases.map(scenarioOf));
  const refreshed = await evaluations.refreshMetrics();
  console.log(`Today's dataset: ${cases.length} scenarios.${refreshed ? ` Metrics worked out again for ${refreshed} run(s).` : ''}`);
} finally {
  await prisma.$disconnect();
}
