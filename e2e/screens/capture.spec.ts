// Captures the main screens at a laptop and a phone width. Each image is looked at by a
// person; nothing here asserts more than "the screen got there".

import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const OUT = process.env.SCREENS_DIR ?? path.resolve(import.meta.dirname, '..', '..', 'docs', 'screenshots');
const CHAT = '/assistant';
const PATIENT_PASSWORD = process.env.SEED_PATIENT_PASSWORD!;
const STAFF_PASSWORD = process.env.SEED_STAFF_PASSWORD!;
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

// Dr Ayesha's seeded patients today (api/prisma/seed-today.ts): made-up dates of birth.
const SEEDED_DOB: Record<string, string> = {
  'Bushra Naveed': '1983-02-14',
  'Nadia Hussain': '1972-04-30',
  'Rukhsana Bibi': '1949-06-18',
  'Sobia Anwar': '1986-09-02',
  'Ali Raza': '2017-11-15',
  'Faisal Iqbal': '1976-05-19',
};

async function shot(page: Page, name: string, sizes = SIZES) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, `${name}-${size.width}.png`) });
  }
  await page.setViewportSize(SIZES[0]);
}

async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PATIENT_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

async function staffLogIn(page: Page, email: string) {
  await page.goto('/admin/login');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(STAFF_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Schedule' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('front page: full length at both widths, and the 1200x630 share image', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, `front-${size.width}.png`) });
    await page.screenshot({ path: path.join(OUT, `front-full-${size.width}.png`), fullPage: true });
  }
  if (process.env.OG_IMAGE) {
    await page.setViewportSize({ width: 1200, height: 630 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: process.env.OG_IMAGE });
  }
});

test('patient: chat, the care plan card, results', async ({ page }) => {
  await logIn(page, 'demo.patient@example.com');
  await page.goto(CHAT);
  await expect(page.getByLabel('Message')).toBeVisible();
  await shot(page, 'chat-empty');

  await page.request.post('/me/verify-dob', { data: { dateOfBirth: '1990-01-15' } });
  await page.getByLabel('Message').fill('Which drops did the doctor mean?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('article', { name: 'Care plan' })).toBeVisible();
  await shot(page, 'chat-care-plan');

  await page.goto('/results');
  await expect(page.getByRole('article', { name: 'Care plan' })).toBeVisible();
  await shot(page, 'results');
});

test('doctor: the schedule and the care plan editor; patient: the private link', async ({ page, browser }) => {
  const { timezone } = (await (await page.request.get('/clinic')).json()) as { timezone: string };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' }).format(new Date());
  test.skip(weekday === 'Sat' || weekday === 'Sun', 'No seeded clinic day on a weekend.');

  await staffLogIn(page, 'dr.ayesha@clinic.example');
  await shot(page, 'schedule-doctor');

  // An exam whose outcome is recorded: record one first if the day hasn't got that far.
  let row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Add care plan' }) }).first();
  if ((await row.count()) === 0) {
    const waiting = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Record outcome' }) }).first();
    await waiting.getByRole('button', { name: 'Record outcome' }).click();
    await page.getByLabel('Outcome', { exact: true }).selectOption('NO_CHANGE');
    await page.getByLabel('Note for the patient').fill('Your eyes are healthy. Some dryness: please follow the care plan.');
    await page.getByRole('button', { name: 'Save outcome' }).click();
    row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Add care plan' }) }).first();
  }
  const name = (await row.getByRole('link').first().textContent())!.trim();
  await row.getByRole('button', { name: 'Add care plan' }).click();
  await page.getByRole('button', { name: 'Dry eye care' }).click();
  await page.getByRole('listitem').filter({ hasText: name }).first().scrollIntoViewIfNeeded();
  await shot(page, 'care-plan-editor');
  await page.getByRole('button', { name: 'Preview and send' }).click();
  await shot(page, 'care-plan-preview');
  await page.getByRole('button', { name: 'Send to patient' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: name }).getByText('Care plan sent', { exact: true })).toBeVisible();

  const schedule = (await (await page.request.get(`/staff/schedule?day=${today}`)).json()) as { appointments: { id: string; patient: { fullName: string } }[] };
  const visit = schedule.appointments.find((a) => a.patient.fullName === name)!;
  const { url } = (await (await page.request.post(`/staff/appointments/${visit.id}/care-plan/link`, { data: {} })).json()) as { url: string };

  const phone = await (await browser.newContext({ viewport: SIZES[1] })).newPage();
  await phone.goto(url);
  await expect(phone.getByLabel('Date of birth', { exact: true })).toBeVisible();
  await shot(phone, 'plan-link-dob');
  await phone.getByLabel('Date of birth', { exact: true }).fill(SEEDED_DOB[name]);
  await phone.getByRole('button', { name: 'Show my care plan' }).click();
  await expect(phone.getByRole('article', { name: 'Care plan' })).toBeVisible();
  await shot(phone, 'plan-link');
});

test('try it yourself', async ({ page }) => {
  await page.goto('/try');
  await page.getByRole('button', { name: 'Dry eye care' }).click();
  const full = async (name: string) => {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, `${name}-${size.width}.png`), fullPage: true });
    }
  };
  await full('try-writing');
  await page.getByRole('button', { name: 'Preview and send' }).click();
  await page.getByRole('button', { name: 'Send to patient' }).click();
  await full('try-sent');
  await page.getByRole('button', { name: 'Open your care plan' }).click();
  await full('try-dob');
  await page.getByLabel('Date of birth', { exact: true }).fill('1988-03-14');
  await page.getByRole('button', { name: 'Show my care plan' }).click();
  await full('try-opened');
});

test('booking, the empty schedule and an unknown address', async ({ page }) => {
  await page.goto('/nope');
  await shot(page, 'not-found');
  await page.goto('/calendar');
  const times = page.getByRole('region', { name: 'Pick a time' }).getByRole('button', { name: /\d:\d\d (AM|PM)/ });
  await expect(times.first()).toBeVisible();
  await shot(page, 'book');
  await times.first().click();
  await shot(page, 'book-chosen');

  await staffLogIn(page, 'reception@clinic.example');
  await shot(page, 'schedule-desk');
  await page.getByRole('button', { name: 'Move', exact: true }).first().click();
  await shot(page, 'schedule-desk-form');
  await page.getByLabel('Day', { exact: true }).fill('2020-01-05');
  await expect(page.getByText('No appointments on this day.')).toBeVisible();
  await shot(page, 'schedule-empty');
});
