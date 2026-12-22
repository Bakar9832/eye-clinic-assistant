// The three accounts testers log in with (see DEMO_EMAILS in demo-data.ts): a patient, a
// doctor (Dr Sana) and the front desk. Run it once, and again to change their password or to
// move accounts made before 2026-12-23 off their old mail.co addresses. It wipes nothing.
//
//   cd api
//   $env:DATABASE_URL = '<the database>'          (omit for the local one in .env)
//   $env:DEMO_ACCOUNTS_PASSWORD = '<password>'     (kept out of the repo)
//   npm run demo-accounts
//   npm run demo-day                               (their visits: run it every demo day)
//   Remove-Item Env:DEMO_ACCOUNTS_PASSWORD, Env:DATABASE_URL

import path from 'node:path';
import { config } from 'dotenv';
import { PASSWORD_MAX, PASSWORD_MIN } from '../src/auth/password.js';
import { SystemClock } from '../src/clock.js';
import { requireEnv } from '../src/config.js';
import { createPrismaClient } from '../src/prisma/create-client.js';
import { DEMO_EMAILS } from './demo-data.js';
import { ensureCareItems, setUpDemoLogins } from './demo-logins.js';

config({ path: path.resolve(import.meta.dirname, '..', '..', '.env'), quiet: true });

const password = process.env.DEMO_ACCOUNTS_PASSWORD ?? '';
if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
  throw new Error(`Set DEMO_ACCOUNTS_PASSWORD (${PASSWORD_MIN}-${PASSWORD_MAX} characters) before running.`);
}

const prisma = createPrismaClient(requireEnv('DATABASE_URL'));

setUpDemoLogins(prisma, new SystemClock(), password)
  .then(async (moved) => {
    const items = await ensureCareItems(prisma, new SystemClock());
    if (items) console.log(`Added ${items} items to the clinic's empty care plan list.`);
    if (moved) console.log(`Moved ${moved} account(s) to their new address and logged them out.`);
    console.log(`Ready, with the password you set: ${Object.values(DEMO_EMAILS).join(', ')}.`);
    console.log('Now run "npm run demo-day" to fill today.');
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
