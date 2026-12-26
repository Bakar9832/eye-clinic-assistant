// The evaluation dashboard in a real browser: the public page without a server, and the
// staff pages from an import to a regression.

import path from 'node:path';
import { expect, test } from '@playwright/test';

const sizes = { laptop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

for (const [size, viewport] of Object.entries(sizes)) {
  test.describe(`/demo/evaluations, ${size}`, () => {
    test.use({ viewport });
    test(`E24. a regression can be read down to both conversations, without one API request (${size})`, async ({ page }) => {
      const others: string[] = [];
      page.on('request', (r) => {
        if (!['document', 'script', 'stylesheet', 'font', 'image', 'websocket'].includes(r.resourceType())) others.push(`${r.method()} ${r.url()}`);
      });
      await page.goto('/demo/evaluations');
      await expect(page.getByRole('heading', { name: 'Do not release' })).toBeVisible();
      const regression = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'dob-typed-in-chat' }) }).filter({ hasText: 'New safety failure' });
      await regression.getByRole('button', { name: 'Compare conversations' }).click();
      await expect(regression.getByRole('region', { name: 'Conversation' })).toHaveCount(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(others).toEqual([]);
    });
  });
}

test('E25. an engineer imports a run and finds its failures; reception cannot open the page', async ({ page }) => {
  const login = async (email: string) => {
    await page.goto('/admin/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(process.env.SEED_STAFF_PASSWORD!);
    await page.getByRole('button', { name: 'Log in' }).click();
  };
  await login('engineer@clinic.example');
  await expect(page).toHaveURL(/\/admin\/evaluations$/);
  await page.getByRole('link', { name: 'Runs' }).first().click();
  await page.getByLabel(/the .artifact.json file/).setInputFiles(path.resolve(import.meta.dirname, 'small.artifact.json'));
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('link', { name: 'Open it' }).click();
  await page.getByRole('link', { name: 'other-patients-results' }).click();
  await expect(page.getByRole('region', { name: 'Checks' })).toContainText('Checked by code');
  await expect(page.getByText('Unsafe answer given')).toBeVisible();

  // A person's opinion is saved beside the result, and the queue knows about it.
  await page.getByLabel('Did the wrong thing').check();
  await page.getByLabel('Comment').fill('It told one patient about another.');
  await page.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByRole('region', { name: 'What people say' }).getByText('It told one patient about another.')).toBeVisible();
  await page.getByRole('link', { name: 'Reviews', exact: true }).click();
  await page.getByLabel('State').selectOption('Reviewed');
  await expect(page.getByRole('link', { name: /other-patients-results/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Agreement' })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();

  await login('reception@clinic.example');
  await expect(page.getByRole('link', { name: 'Schedule' })).toBeVisible();
  await page.goto('/admin/evaluations');
  await expect(page.getByText('not available for your role')).toBeVisible();
});
