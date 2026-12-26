// npm run eval:demo
//
// Writes the public demo's data (web/src/evaluations/demo-snapshot.json) from the saved
// results named in evals/results/history/demo-approved.json. Works in EVAL_DATABASE_URL,
// never in the app's own database.

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { requireEnv } from '../src/config.js';
import { createPrismaClient } from '../src/prisma/create-client.js';
import { buildDemoSnapshot, SNAPSHOT_FILE } from './demo.js';
import { assertEvalDatabase } from './eval-database.js';

const databaseUrl = requireEnv('EVAL_DATABASE_URL');
assertEvalDatabase(databaseUrl, process.env.DATABASE_URL);
execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'ignore' });

const prisma = createPrismaClient(databaseUrl);
try {
  const snapshot = await buildDemoSnapshot(prisma, path.join(process.cwd(), 'evals'));
  fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snapshot) + '\n');
  console.log(`Wrote ${path.resolve(SNAPSHOT_FILE)} (${Math.round(fs.statSync(SNAPSHOT_FILE).size / 1024)} KB)`);
} finally {
  await prisma.$disconnect();
}
