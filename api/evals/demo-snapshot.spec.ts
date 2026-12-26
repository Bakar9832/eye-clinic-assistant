// The public page's data must be the saved results, not something typed in or left over.
import fs from 'node:fs';
import path from 'node:path';
import { redactDeep } from '../src/evaluations/redact.js';
import { testPrisma } from '../src/testing-db.js';
import { buildDemoSnapshot, SNAPSHOT_FILE } from './demo.js';

const text = fs.readFileSync(SNAPSHOT_FILE, 'utf8');
const saved = JSON.parse(text);

it('is exactly what the saved results give (else run npm run eval:demo)', { timeout: 60_000 }, async () => {
  const prisma = testPrisma();
  try {
    expect(saved).toEqual(await buildDemoSnapshot(prisma, path.join(process.cwd(), 'evals')));
  } finally {
    await prisma.$disconnect();
  }
});

it('has no ids, addresses, credentials or birthdays left in it', () => {
  expect(redactDeep(saved)).toEqual(saved);
  expect(text).not.toMatch(/\[id\]|"gitSha":"|"promptHash":"|localhost|https?:/);
});

it('has conversations only for the approved scenarios', () => {
  const { conversations } = JSON.parse(fs.readFileSync(path.join('evals', 'results', 'history', 'demo-approved.json'), 'utf8'));
  expect([...new Set(saved.conversations.map((c: { scenario: { id: string } }) => c.scenario.id))]).toEqual(conversations);
  const { conversations: _, ...rest } = saved;
  expect(JSON.stringify(rest)).not.toContain('"transcript"');
});
