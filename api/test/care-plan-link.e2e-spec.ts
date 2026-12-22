// Care plans, phase 2: the private link, the date-of-birth check, the lock, the email
// and "Copy link".

import { getStorageToken, type ThrottlerStorageService } from '@nestjs/throttler';
import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { CarePlanTokenService, publicWebUrl } from '../src/care-plans/care-plan-token.service.js';
import { SystemClock } from '../src/clock.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { checkIn, createTestApp, login, staffLogin, type TestApp, ZONE } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday
const local = (time: string) => DateTime.fromISO(`${DAY}T${time}`, { zone: ZONE }).toJSDate();
const AYESHA = 'dr.ayesha@clinic.example';
const RECEPTION = 'reception@clinic.example';
const PATIENT = 'test.two@example.com';
const RIGHT_DOB = '1985-06-02'; // Test Patient Two's, from the seed
const WRONG_DOB = '1985-06-03';

const DROPS = { itemCode: 'LUBRICATING_DROPS_PF', directions: '1 drop in each eye 4 times a day for two weeks.' };
const MASK = { itemCode: 'WARM_COMPRESS_MASK', directions: 'Ten minutes every evening.' };

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  clinic = await t.reset();
  // The per-visitor limit is kept in memory; every test starts with a clean count. The
  // storage keeps its counts in more than one map (some private), so clear them all.
  const store = t.app.get<ThrottlerStorageService>(getStorageToken());
  for (const value of Object.values(store)) if (value instanceof Map) value.clear();
});
afterAll(async () => {
  await t.app.close();
});

const plan = (id: string) => `/staff/appointments/${id}/care-plan`;
const open = (token: string, dateOfBirth = RIGHT_DOB) => t.http().post('/care-plan/open').send({ token, dateOfBirth });
const notifications = () => t.app.get(NotificationsService);

/** An exam by Dr Ayesha with its outcome recorded and a care plan sent. Returns the appointment id. */
async function sentPlan({ email = PATIENT, items = [DROPS] as object[] } = {}) {
  const patient = await login(t, email);
  const booked = await patient
    .post('/me/appointments')
    .send({ typeCode: 'FOLLOW_UP', start: local('09:00').toISOString(), doctorId: clinic.resources.ayesha.id })
    .expect(201);
  const id = booked.body.id as string;
  t.clock.set(local('09:20'));
  await checkIn(t, id);
  const ayesha = await staffLogin(t, AYESHA);
  await ayesha.post(`/staff/appointments/${id}/outcome`).send({ code: 'NO_CHANGE', patientNote: 'All healthy.' }).expect(201);
  await ayesha.put(plan(id)).send({ items }).expect(200);
  await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
  return id;
}

/** Runs the email worker once; returns the token from the newest care plan email to the patient. */
async function emailedToken(to = PATIENT) {
  await notifications().runOnce(t.clock.now());
  const email = t.inbox.sent.filter((e) => e.to === to && /care plan/i.test(e.subject)).at(-1);
  const token = email?.text.match(/\/plan#(\S+)/)?.[1];
  if (!token) throw new Error(`No care plan link was emailed to ${to}`);
  return token;
}

async function auditMark() {
  const last = await t.prisma.auditEvent.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true } });
  return last?.seq ?? 0n;
}
const auditSince = (mark: bigint) => t.prisma.auditEvent.findMany({ where: { seq: { gt: mark } }, orderBy: { seq: 'asc' } });
const asText = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

describe('opening the link', () => {
  it('L1. the right date of birth shows the plan, and the front desk then sees "Opened"', async () => {
    const id = await sentPlan({ items: [DROPS, MASK] });
    const token = await emailedToken();

    const res = await open(token).expect(200);
    expect(res.body).toEqual({
      clinic: { name: 'Eye Clinic', phone: '+92 51 0000 100', emergencyPhone: '+92 51 0000 199' },
      visit: { date: local('09:00').toISOString(), type: 'Follow-up visit' },
      doctorName: 'Dr Ayesha',
      version: 1,
      sentAt: local('09:20').toISOString(),
      edited: false,
      items: [
        { position: 1, name: 'Lubricating eye drops, preservative-free', directions: DROPS.directions },
        { position: 2, name: 'Warm compress eye mask', directions: MASK.directions },
      ],
    });

    const reception = await staffLogin(t, RECEPTION);
    const status = await reception.get(`${plan(id)}/status`).expect(200);
    expect(status.body).toMatchObject({ status: 'OPENED', firstOpenedAt: local('09:20').toISOString() });
  });

  it('L2. a tampered, made-up or foreign link gets one answer, the same every time', async () => {
    const id = await sentPlan();
    const token = await emailedToken();
    const [body, signature] = token.split('.');
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);

    const plan = await t.prisma.carePlan.findFirstOrThrow({ where: { appointmentId: id } });
    const tokens = new CarePlanTokenService(new SystemClock());
    const before = process.env.CARE_PLAN_TOKEN_SECRET;
    process.env.CARE_PLAN_TOKEN_SECRET = 'someone-elses-secret';
    const foreign = new CarePlanTokenService(new SystemClock()).mint({ id: plan.id, version: 1, sentAt: plan.sentAt! });
    process.env.CARE_PLAN_TOKEN_SECRET = before;

    const answers = [];
    for (const bad of [
      `${flip(body, 5)}.${signature}`, // the content changed
      `${body}.${flip(signature, 5)}`, // the signature changed
      `${body}.${signature}.extra`,
      'not-a-token',
      foreign, // right shape, wrong secret
      tokens.mint({ id: '00000000-0000-4000-8000-000000000000', version: 1, sentAt: plan.sentAt! }), // no such plan
    ]) {
      const res = await open(bad).expect(404);
      answers.push(res.body);
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0].error).toBe('LINK_INVALID');
  });

  it('L3. after 30 days the link stops working, with the same answer', async () => {
    await sentPlan();
    const token = await emailedToken();
    t.clock.advanceMinutes(30 * 24 * 60 - 1);
    await open(token).expect(200);
    t.clock.advanceMinutes(2);
    expect((await open(token).expect(404)).body.error).toBe('LINK_INVALID');
  });

  it('L4. a correction makes the old link stop working; the new one says it was updated', async () => {
    const id = await sentPlan();
    const oldToken = await emailedToken();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/correct`).send({ items: [MASK] }).expect(200);
    const newToken = await emailedToken();
    expect(newToken).not.toBe(oldToken);

    expect((await open(oldToken).expect(404)).body.error).toBe('LINK_INVALID');
    const res = await open(newToken).expect(200);
    expect(res.body).toMatchObject({ version: 2, edited: true, items: [{ name: 'Warm compress eye mask' }] });
  });

  it('L5. a draft has no working link, even with a correctly signed token', async () => {
    const id = await sentPlan();
    const row = await t.prisma.carePlan.findFirstOrThrow({ where: { appointmentId: id } });
    await t.prisma.carePlan.update({ where: { id: row.id }, data: { status: 'DRAFT', sentAt: null, firstSentAt: null, sendCount: 0 } });
    const token = new CarePlanTokenService(new SystemClock()).mint({ id: row.id, version: 1, sentAt: row.sentAt! });
    expect((await open(token).expect(404)).body.error).toBe('LINK_INVALID');
  });
});

describe('the date of birth and the lock', () => {
  it('L6. a wrong date says only that it did not match; the fifth locks the link; sending again unlocks it', async () => {
    const mark = await auditMark();
    const id = await sentPlan();
    const token = await emailedToken();

    for (let i = 1; i <= 4; i++) {
      const res = await open(token, WRONG_DOB).expect(401);
      expect(res.body).toMatchObject({ error: 'DOB_MISMATCH' });
      expect(asText(res.body)).not.toMatch(/drop|Ayesha|Eye Clinic/i);
    }
    expect((await open(token, WRONG_DOB).expect(423)).body.error).toBe('LINK_LOCKED');
    // Locked: even the right date no longer opens it.
    expect((await open(token, RIGHT_DOB).expect(423)).body.error).toBe('LINK_LOCKED');

    const reception = await staffLogin(t, RECEPTION);
    expect((await reception.get(`${plan(id)}/status`).expect(200)).body.locked).toBe(true);
    expect((await reception.post(`${plan(id)}/link`).send({}).expect(409)).body.error).toBe('LINK_LOCKED');

    // The doctor sends it again: unlocked, and the count starts again.
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    await open(token).expect(200); // the earlier link, same version, works again
    await open(await emailedToken()).expect(200);

    const actions = (await auditSince(mark)).map((e) => e.action).filter((a) => a.startsWith('CARE_PLAN'));
    expect(actions).toEqual([
      'CARE_PLAN_SAVED',
      'CARE_PLAN_SENT',
      'CARE_PLAN_DOB_FAILED',
      'CARE_PLAN_DOB_FAILED',
      'CARE_PLAN_DOB_FAILED',
      'CARE_PLAN_DOB_FAILED',
      'CARE_PLAN_LOCKED',
      'CARE_PLAN_SENT',
      'CARE_PLAN_OPENED',
      'CARE_PLAN_OPENED',
    ]);
  });

  it('L7. the right date clears earlier wrong guesses', async () => {
    const id = await sentPlan();
    const token = await emailedToken();
    for (let i = 0; i < 4; i++) await open(token, WRONG_DOB).expect(401);
    await open(token).expect(200);
    for (let i = 0; i < 4; i++) await open(token, WRONG_DOB).expect(401);
    const row = await t.prisma.carePlan.findFirstOrThrow({ where: { appointmentId: id } });
    expect(row).toMatchObject({ dobFailedAttempts: 4, lockedAt: null });
  });

  it('L8. ten tries a minute per visitor, whatever the link', async () => {
    for (let i = 0; i < 10; i++) await open('not-a-token').expect(404);
    expect((await open('not-a-token').expect(429)).body.error).toBe('RATE_LIMITED');
  });

  it('L9. a bad request (no date, a badly formed date) is refused before anything is looked up', async () => {
    await t.http().post('/care-plan/open').send({ token: 'abc' }).expect(400);
    await t.http().post('/care-plan/open').send({ token: 'abc', dateOfBirth: '02/06/1985' }).expect(400);
    await t.http().post('/care-plan/open').send({ token: 'abc', dateOfBirth: RIGHT_DOB, patientId: 'x' }).expect(400);
  });
});

describe('the email', () => {
  it('L10. one email per send: the link, never an item, a direction or the result', async () => {
    const id = await sentPlan({ items: [DROPS, MASK] });
    await notifications().runOnce(t.clock.now());
    await notifications().runOnce(t.clock.now()); // a second run sends nothing more
    const planEmails = () => t.inbox.sent.filter((e) => /care plan/i.test(e.subject));
    expect(planEmails()).toHaveLength(1);

    const [email] = planEmails();
    expect(email.to).toBe(PATIENT);
    expect(email.subject).toBe('Your care plan from Eye Clinic is ready');
    expect(email.text).toContain(`${publicWebUrl()}/plan#`);
    expect(email.text).toContain('date of birth');
    const items = await t.prisma.careItem.findMany();
    for (const text of [DROPS.directions, MASK.directions, 'All healthy.', 'NO_CHANGE', ...items.flatMap((i) => [i.name, i.code, i.defaultDirections])]) {
      expect(email.subject + email.text).not.toContain(text);
    }

    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200); // send again
    await notifications().runOnce(t.clock.now());
    await ayesha.post(`${plan(id)}/correct`).send({ items: [DROPS] }).expect(200);
    await notifications().runOnce(t.clock.now());
    expect(planEmails().map((e) => e.subject)).toEqual([
      'Your care plan from Eye Clinic is ready',
      'Your care plan from Eye Clinic is ready',
      'Your updated care plan from Eye Clinic',
    ]);
    expect(planEmails()[2].text).toContain('earlier link no longer works');
  });

  it('L10b. two sends before the worker runs: only the newest goes out (the older link is already replaced)', async () => {
    const id = await sentPlan();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/correct`).send({ items: [MASK] }).expect(200);
    await notifications().runOnce(t.clock.now());
    const planEmails = t.inbox.sent.filter((e) => /care plan/i.test(e.subject));
    expect(planEmails.map((e) => e.subject)).toEqual(['Your updated care plan from Eye Clinic']);
  });

  it('L11. no email to a patient with only a phone number (the front desk copies the link instead)', async () => {
    await t.prisma.patient.update({ where: { email: PATIENT }, data: { phone: '+923001234567' } });
    await sentPlan();
    await t.prisma.patient.update({ where: { email: PATIENT }, data: { email: null } });
    await notifications().runOnce(t.clock.now());
    expect(t.inbox.sent.filter((e) => /care plan/i.test(e.subject))).toHaveLength(0);
  });

  it("L12. no email for the demo patient's plan either (a made-up address)", async () => {
    await sentPlan({ email: 'demo.patient@example.com' });
    await notifications().runOnce(t.clock.now());
    expect(t.inbox.sent.filter((e) => /care plan/i.test(e.subject))).toHaveLength(0);
  });
});

describe('"Copy link"', () => {
  it('L13. the front desk and the exam doctor get the same link the email carries; nobody else does', async () => {
    const mark = await auditMark();
    const id = await sentPlan();
    const emailed = await emailedToken();

    const reception = await staffLogin(t, RECEPTION);
    const copied = await reception.post(`${plan(id)}/link`).send({}).expect(200);
    expect(copied.body.url).toBe(`${publicWebUrl()}/plan#${emailed}`);
    expect(copied.body.expiresAt).toBe(new Date(local('09:20').getTime() + 30 * 24 * 3_600_000).toISOString());

    await (await staffLogin(t, AYESHA)).post(`${plan(id)}/link`).send({}).expect(200);
    const bilal = await (await staffLogin(t, 'dr.bilal@clinic.example')).post(`${plan(id)}/link`).send({}).expect(403);
    expect(bilal.body.error).toBe('NOT_YOUR_PATIENT');
    await (await staffLogin(t, 'admin@clinic.example')).post(`${plan(id)}/link`).send({}).expect(403);
    await (await login(t, PATIENT)).post(`${plan(id)}/link`).send({}).expect(401);

    const copies = (await auditSince(mark)).filter((e) => e.action === 'CARE_PLAN_LINK_COPIED');
    expect(copies).toHaveLength(2);
    expect(copies[0].details).toEqual({ version: 1 });
  });

  it('L14. a draft has no link to copy', async () => {
    const id = await sentPlan();
    await t.prisma.carePlan.updateMany({ where: { appointmentId: id }, data: { status: 'DRAFT', sentAt: null, firstSentAt: null, sendCount: 0 } });
    const reception = await staffLogin(t, RECEPTION);
    expect((await reception.post(`${plan(id)}/link`).send({}).expect(409)).body.error).toBe('NOT_SENT');
  });
});

describe('the token is never stored', () => {
  it('L15. not in the audit log, not in the notifications table', async () => {
    const mark = await auditMark();
    const id = await sentPlan({ items: [DROPS, MASK] });
    const token = await emailedToken();
    await open(token, WRONG_DOB).expect(401);
    await open(token).expect(200);
    await (await staffLogin(t, RECEPTION)).post(`${plan(id)}/link`).send({}).expect(200);

    const stored = asText([await auditSince(mark), await t.prisma.notification.findMany()]);
    const [body, signature] = token.split('.');
    expect(stored).not.toContain(body);
    expect(stored).not.toContain(signature);
    // ...and the audit log holds no item names or directions either.
    for (const text of [DROPS.directions, MASK.directions, 'Lubricating eye drops', 'Warm compress']) expect(stored).not.toContain(text);
    const opened = (await auditSince(mark)).filter((e) => e.action === 'CARE_PLAN_OPENED');
    expect(opened.map((e) => e.details)).toEqual([{ via: 'LINK', version: 1, first: true }]);
  });
});

describe('under Results, logged in (phase 3)', () => {
  const mine = () => login(t, PATIENT);

  it('L16. needs the date of birth first, then shows the same plan and marks it opened', async () => {
    const id = await sentPlan({ items: [DROPS, MASK] });
    const patient = await mine();

    expect((await patient.get('/me/care-plan').expect(403)).body.error).toBe('DOB_REQUIRED');
    await patient.post('/me/verify-dob').send({ dateOfBirth: RIGHT_DOB }).expect(200);

    const mark = await auditMark();
    const res = await patient.get('/me/care-plan').expect(200);
    expect(res.body.status).toBe('READY');
    expect(res.body.plan.items.map((i: { directions: string }) => i.directions)).toEqual([DROPS.directions, MASK.directions]);
    expect(res.body.plan.doctorName).toBe('Dr Ayesha');

    const opened = (await auditSince(mark)).filter((e) => e.action === 'CARE_PLAN_OPENED');
    expect(opened.map((e) => e.details)).toEqual([{ via: 'RESULTS', version: 1, first: true }]);
    const status = await (await staffLogin(t, RECEPTION)).get(`${plan(id)}/status`).expect(200);
    expect(status.body.status).toBe('OPENED');
  });

  it('L17. "NONE" when no plan was sent, and a draft is never shown', async () => {
    const id = await sentPlan();
    await t.prisma.carePlan.updateMany({ where: { appointmentId: id }, data: { status: 'DRAFT', sentAt: null, firstSentAt: null, sendCount: 0 } });
    const patient = await mine();
    await patient.post('/me/verify-dob').send({ dateOfBirth: RIGHT_DOB }).expect(200);
    expect((await patient.get('/me/care-plan').expect(200)).body).toEqual({ status: 'NONE' });
  });

  it("L18. another patient never sees it, and a guest or staff member can't call it", async () => {
    await sentPlan();
    const other = await login(t, 'demo.patient@example.com');
    await other.post('/me/verify-dob').send({ dateOfBirth: '1990-01-15' }).expect(200);
    expect((await other.get('/me/care-plan').expect(200)).body).toEqual({ status: 'NONE' });

    await t.http().get('/me/care-plan').expect(401);
    await (await staffLogin(t, AYESHA)).get('/me/care-plan').expect(401);
  });
});

describe('the status on staff lists (phase 3)', () => {
  it('L19. schedule rows and patient visits carry the status word, never items', async () => {
    const id = await sentPlan({ items: [DROPS, MASK] });
    const reception = await staffLogin(t, RECEPTION);
    const appointment = await t.prisma.appointment.findUniqueOrThrow({ where: { id } });

    const row = async () => (await reception.get(`/staff/schedule?day=${DAY}`).expect(200)).body.appointments.find((a: { id: string }) => a.id === id);
    const visit = async () =>
      (await reception.get(`/staff/patients/${appointment.patientId}`).expect(200)).body.appointments.find((a: { id: string }) => a.id === id);

    expect((await row()).carePlan).toBe('SENT');
    expect(await visit()).toMatchObject({ carePlan: 'SENT', carePlanLocked: false });

    await open(await emailedToken()).expect(200);
    expect((await row()).carePlan).toBe('OPENED');
    expect((await visit()).carePlan).toBe('OPENED');

    const text = asText([await row(), await visit()]);
    for (const leak of [DROPS.directions, MASK.directions, 'Lubricating', DROPS.itemCode]) expect(text).not.toContain(leak);
  });

  it('L20. a visit without a plan says NONE', async () => {
    const reception = await staffLogin(t, RECEPTION);
    const rows = (await reception.get(`/staff/schedule?day=${DAY}`).expect(200)).body.appointments as { carePlan: string }[];
    for (const r of rows) expect(r.carePlan).toBe('NONE');
  });
});
