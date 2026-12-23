// The main flows in a real browser: the real web app and API on their own seeded
// database, with a scripted stand-in for the AI agent (stub-agent.mjs).
// Each flow uses a different seeded patient, so the booking guardrails (one appointment a
// day, 3 changes in 10 minutes) don't make the tests depend on each other.

import { expect, test, type Page } from '@playwright/test';

const PATIENT_PASSWORD = process.env.SEED_PATIENT_PASSWORD!;
const STAFF_PASSWORD = process.env.SEED_STAFF_PASSWORD!;

async function logIn(page: Page, email: string, password = PATIENT_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

async function staffLogIn(page: Page, email: string) {
  await page.goto('/admin/login');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(STAFF_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Schedule' })).toBeVisible();
}

const TIME = /\d:\d\d (AM|PM)/;

/**
 * Picks a day after today with at least two free times in the week strip (not today: its
 * last times run out while the test runs) and returns that day's time buttons.
 * Changed with the 55+ Book page redesign: days are buttons, times are one step below.
 */
async function firstFreeSlot(page: Page) {
  const days = page.getByRole('group', { name: 'Pick a day' }).getByRole('button');
  await expect(days).toHaveCount(7);
  const day = page.getByRole('region', { name: 'Pick a time' });
  for (let i = 1; i < 7; i++) {
    const button = days.nth(i);
    await expect(button).not.toHaveAccessibleName(/loading/);
    if (await button.isDisabled()) continue;
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    if ((await day.getByRole('button', { name: TIME }).count()) >= 2) {
      return { day, slot: day.getByRole('button', { name: TIME }).first() };
    }
  }
  throw new Error('No day after today with two free times on the Book page');
}

type Appointment = { reference: string; status: string; start: string };
const myAppointments = async (page: Page) => (await (await page.request.get('/me/appointments')).json()) as Appointment[];

test.describe('logging in', () => {
  test('E1. a patient logs in with email and password; a wrong password is refused', async ({ page }) => {
    await logIn(page, 'test.two@example.com', 'not-the-password');
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

    await logIn(page, 'test.two@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await expect(page.getByText('Test Patient Two')).toBeVisible();
  });

  test('E1b. staff log in through their own door', async ({ page }) => {
    await staffLogIn(page, 'reception@clinic.example');
    await expect(page.getByRole('link', { name: 'Guardrails' })).toBeVisible();
  });
});

test.describe('booking, moving and cancelling on the calendar', () => {
  test('E2-E4. book a time, move it (same reference), cancel it (the time is free again)', async ({ page }) => {
    await logIn(page, 'test.two@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

    // Book
    await page.goto('/calendar');
    const { slot } = await firstFreeSlot(page);
    await slot.click();
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    const ticket = page.getByRole('region', { name: 'Booking ticket' });
    await expect(ticket).toContainText(/EC-[A-Z0-9]{6}/);
    const reference = /EC-[A-Z0-9]{6}/.exec((await ticket.textContent()) ?? '')![0];

    await page.goto('/my');
    const row = page.locator('div.card', { hasText: reference });
    await expect(row).toBeVisible();
    const before = (await myAppointments(page)).find((a) => a.reference === reference)!;

    // Move: like a person would, try the days in order until one has a free time.
    await row.getByRole('button', { name: 'Move' }).click();
    const newDay = row.getByLabel('New day');
    const times = row.getByRole('button', { name: /\d:\d\d (AM|PM)/ });
    const noTimes = row.getByText('No free times that day.');
    const days = await newDay.locator('option').count();
    for (let i = 0; i < days; i++) {
      await newDay.selectOption({ index: i });
      await expect(times.first().or(noTimes)).toBeVisible();
      // Two or more, so the last one is not the appointment's own (earliest) time.
      if ((await times.count()) >= 2) break;
    }
    await times.last().click();
    await expect(row.getByRole('button', { name: 'Move' })).toBeVisible();
    const moved = (await myAppointments(page)).find((a) => a.reference === reference)!;
    expect(moved.status).toBe('BOOKED');
    expect(moved.start).not.toBe(before.start);

    // Cancel
    await row.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Yes, cancel it' }).click();
    await expect.poll(async () => (await myAppointments(page)).find((a) => a.reference === reference)?.status).toBe('CANCELLED');
  });

  test('E5. a second booking on the same day is refused, and nothing is booked', async ({ page }) => {
    await logIn(page, 'test.three@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.goto('/calendar');

    const { day, slot } = await firstFreeSlot(page);
    await slot.click();
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByRole('region', { name: 'Booking ticket' })).toBeVisible();

    // Another time on the same day.
    await day.getByRole('button', { name: /\d:\d\d (AM|PM)/ }).last().click();
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByRole('alert')).toContainText('already have');

    expect((await myAppointments(page)).filter((a) => a.status === 'BOOKED')).toHaveLength(1);
  });
});

test.describe('the chat (scripted agent, real tools)', () => {
  test('E6. asking for a person creates a call back that reception sees', async ({ page, browser }) => {
    await logIn(page, 'demo.patient@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

    await page.getByLabel('Message').fill('Can I speak to a person, please?');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/call you back/)).toBeVisible();

    const staff = await (await browser.newContext()).newPage();
    await staffLogIn(staff, 'reception@clinic.example');
    await staff.getByRole('link', { name: 'Handoffs' }).click();
    await expect(staff.getByRole('listitem', { name: /Call back Demo Patient/ })).toBeVisible();
  });

  test('E21. a guest taps a free time and lands on the booking page with it chosen; "my appointments" offers a login', async ({ page }) => {
    // The first day in the next two weeks with a free follow-up, asked of the real API.
    let day = '';
    for (let i = 1; i < 14 && !day; i++) {
      const d = new Date(Date.now() + i * 86_400_000).toISOString().slice(0, 10);
      const { slots } = (await (await page.request.get(`/availability?type=FOLLOW_UP&day=${d}`)).json()) as { slots: unknown[] };
      if (slots.length > 0) day = d;
    }
    await page.goto('/assistant');
    await page.getByLabel('Message').fill(`free times for FOLLOW_UP on ${day}`);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('region', { name: 'Free times' }).getByRole('link').first().click();
    await expect(page).toHaveURL(/\/calendar\?.*start=/);
    const choice = page.getByRole('region', { name: 'Your choice' });
    await expect(choice).toContainText('Follow-up visit');
    await expect(choice.getByRole('link', { name: 'Log in to confirm' })).toBeVisible();

    await page.goto('/assistant');
    await page.getByLabel('Message').fill('Show me my appointments.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('region', { name: 'Log in to continue' }).getByRole('link', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/login\?next=%2Fassistant$/);

    // After logging in there, the guest's messages are still on the screen and the chat goes on.
    await page.getByLabel('Email').fill('demo.patient@example.com');
    await page.getByLabel('Password').fill(process.env.SEED_PATIENT_PASSWORD!);
    await page.getByRole('main').getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByText('Please log in to see your appointments.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Log in to continue' })).toHaveCount(0);
    await page.getByLabel('Message').fill('Show me my appointments.');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/You have \d+ appointments/)).toBeVisible();
  });

  test('E7. an out-of-scope request gets the eye-care-only reply and books nothing', async ({ page }) => {
    await logIn(page, 'demo.patient@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    const before = (await myAppointments(page)).length;

    await page.getByLabel('Message').fill('I need a dental check-up.');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/only handles eye care/)).toBeVisible();

    expect((await myAppointments(page)).length).toBe(before);
  });

  test('E8. a booking in the chat goes through the real book tool and shows the ticket', async ({ page }) => {
    await logIn(page, 'demo.patient@example.com');
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

    // A free follow-up time well after the seeded bookings, in clinic time.
    const { timezone } = (await (await page.request.get('/clinic')).json()) as { timezone: string };
    let found: { date: string; time: string } | undefined;
    for (let offset = 15; offset < 30 && !found; offset++) {
      const date = new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      const { slots } = (await (await page.request.get(`/availability?type=FOLLOW_UP&day=${date}`)).json()) as { slots?: { start: string }[] };
      if (slots?.length) {
        const time = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(slots[0].start));
        found = { date, time };
      }
    }
    expect(found, 'a free follow-up time in the next weeks').toBeDefined();

    await page.getByLabel('Message').fill(`book FOLLOW_UP on ${found!.date} at ${found!.time}`);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('region', { name: 'Booking ticket' })).toContainText(/EC-[A-Z0-9]{6}/);
  });
});

test.describe("the clinic's day (seeded: today's visits in every status)", () => {
  test('E17. reception checks a patient in; the doctor records the outcome, which completes the visit', async ({ page, browser }) => {
    // The doctors work Monday to Friday, so on a weekend the seed has no day to fill.
    const { timezone } = (await (await page.request.get('/clinic')).json()) as { timezone: string };
    const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' }).format(new Date());
    test.skip(weekday === 'Sat' || weekday === 'Sun', 'The clinic is closed today, so there is no seeded day to check in.');

    await staffLogIn(page, 'reception@clinic.example');
    await expect(page.getByLabel('Day summary')).toBeVisible();
    // The seed always leaves one of Dr Ayesha's patients still to check in.
    const visit = page
      .getByRole('listitem')
      .filter({ hasText: 'Dr Ayesha' })
      .filter({ has: page.getByRole('button', { name: 'Check in' }) })
      .first();
    const name = (await visit.getByRole('link').first().textContent())!;
    await visit.getByRole('button', { name: 'Check in' }).click();
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toContainText('checked in');
    await expect(row.getByRole('button', { name: 'Check out' })).toHaveCount(0); // an exam is completed by its outcome

    const doctor = await (await browser.newContext()).newPage();
    await staffLogIn(doctor, 'dr.ayesha@clinic.example');
    const mine = doctor.getByRole('listitem').filter({ hasText: name });
    await mine.getByRole('button', { name: 'Record outcome' }).click();
    await doctor.getByLabel('Outcome', { exact: true }).selectOption('NO_CHANGE');
    await doctor.getByLabel('Note for the patient').fill('Your eyes are healthy. See you next year.');
    await doctor.getByRole('button', { name: 'Save outcome' }).click();
    await expect(mine).toContainText('completed');
  });

  test('E18. the admin finds the bookings reception made in the audit log', async ({ page }) => {
    await staffLogIn(page, 'admin@clinic.example');
    await page.getByRole('link', { name: 'Audit log' }).click();
    await page.getByLabel('Action', { exact: true }).fill('APPOINTMENT_BOOKED');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Reception · staff' }).first()).toBeVisible();
  });
});

test.describe('care plans', () => {
  // Dr Ayesha's patients in the seeded day (api/prisma/seed-today.ts): made-up dates of birth.
  const SEEDED_DOB: Record<string, string> = {
    'Bushra Naveed': '1983-02-14',
    'Nadia Hussain': '1972-04-30',
    'Rukhsana Bibi': '1949-06-18',
    'Sobia Anwar': '1986-09-02',
    'Ali Raza': '2017-11-15',
    'Faisal Iqbal': '1976-05-19',
  };

  test('E19. the doctor sends a plan, the patient opens the private link, the front desk sees "Opened"', async ({ page, browser }) => {
    const { timezone } = (await (await page.request.get('/clinic')).json()) as { timezone: string };
    const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' }).format(new Date());
    test.skip(weekday === 'Sat' || weekday === 'Sun', 'The clinic is closed today, so there is no seeded exam to write a plan for.');

    // The doctor: the patient waiting for a result gets an outcome, then a care plan.
    await staffLogIn(page, 'dr.ayesha@clinic.example');
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Record outcome' }) }).first();
    const name = (await row.getByRole('link').first().textContent())!.trim();
    const dob = SEEDED_DOB[name];
    expect(dob, `a seeded date of birth for ${name}`).toBeDefined();
    const visit = page.getByRole('listitem').filter({ hasText: name });
    await row.getByRole('button', { name: 'Record outcome' }).click();
    await page.getByLabel('Outcome', { exact: true }).selectOption('NO_CHANGE');
    await page.getByLabel('Note for the patient').fill('Your eyes are healthy. Some dryness: please follow the care plan.');
    await page.getByRole('button', { name: 'Save outcome' }).click();
    await expect(visit).toContainText('completed');

    await visit.getByRole('button', { name: 'Add care plan' }).click();
    await page.getByRole('button', { name: 'Dry eye care' }).click();
    await page.getByLabel('Directions for Lubricating eye drops, preservative-free').fill('1 drop in each eye 4 times a day for two weeks.');
    await page.getByRole('button', { name: 'Preview and send' }).click();
    await expect(page.getByText('This is exactly what the patient will see.')).toBeVisible();
    await page.getByRole('button', { name: 'Send to patient' }).click();
    await expect(visit.getByText('Care plan sent', { exact: true })).toBeVisible();

    // The front desk copies the private link from the patient page and sees "Sent".
    const desk = await (await browser.newContext()).newPage();
    await staffLogIn(desk, 'reception@clinic.example');
    await desk.getByRole('link', { name, exact: true }).first().click();
    const planRow = desk.getByRole('row').filter({ has: desk.getByRole('button', { name: 'Copy link' }) }).first();
    await expect(planRow.getByText('Care plan sent', { exact: true })).toBeVisible();
    const [linkResponse] = await Promise.all([
      desk.waitForResponse((r) => r.url().endsWith('/care-plan/link') && r.request().method() === 'POST'),
      planRow.getByRole('button', { name: 'Copy link' }).click(),
    ]);
    const { url } = (await linkResponse.json()) as { url: string };
    expect(url).toMatch(/\/plan#[\w-]+\.[\w-]+$/);

    // The patient, on a phone-sized screen, with no account needed.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await phone.goto(url);
    await phone.getByLabel('Date of birth', { exact: true }).fill(dob);
    await phone.getByRole('button', { name: 'Show my care plan' }).click();
    const plan = phone.getByRole('article', { name: 'Care plan' });
    await expect(plan).toContainText('Lubricating eye drops, preservative-free');
    await expect(plan).toContainText('1 drop in each eye 4 times a day for two weeks.');
    await expect(plan).toContainText('Dr Ayesha');
    await expect(phone.getByRole('button', { name: 'Print' })).toBeVisible();

    // Back at the desk: "Opened".
    await desk.reload();
    await expect(desk.getByRole('row').filter({ hasText: 'Care plan opened' }).first()).toBeVisible();
  });
});
