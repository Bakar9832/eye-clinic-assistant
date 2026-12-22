// Fills the demo for today. Safe to run again, on any day, at any hour: see demo-data.ts.
//
//   cd api
//   $env:DATABASE_URL = '<the database>'      (omit for the local one in .env)
//   npm run demo-day
//   Remove-Item Env:DATABASE_URL
//
// Needs the demo accounts (npm run demo-accounts, once). Sends no email itself.

import path from 'node:path';
import { config } from 'dotenv';
import { SystemClock } from '../src/clock.js';
import { requireEnv } from '../src/config.js';
import { createPrismaClient } from '../src/prisma/create-client.js';
import { fillDemoDay } from './demo-data.js';

config({ path: path.resolve(import.meta.dirname, '..', '..', '.env'), quiet: true });

const url = requireEnv('DATABASE_URL');
const prisma = createPrismaClient(url);

fillDemoDay(prisma, new SystemClock())
  .then((r) => {
    console.log(`Demo day ${r.day} on ${new URL(url).hostname}.`);
    console.log(r.created.length ? `Added: ${r.created.join('; ')}.` : 'Nothing to add: today was already filled.');
    if (r.closed) console.log(`Finished ${r.closed} demo visit(s) left open on earlier days.`);
    for (const note of r.notes) console.log(note);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
