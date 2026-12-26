// Roles and permissions over HTTP: each role against the routes it may and may not use,
// a doctor limited to their own schedule (REST and GraphQL), and patients trying to reach
// each other's data. The map itself is unit-tested in src/auth/permissions.spec.ts.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { createTestApp, login, staffLogin, ZONE, type TestApp } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday
const at = (time: string) => DateTime.fromISO(`${DAY}T${time}`, { zone: ZONE }).toUTC().toISO()!;
const DEMO = 'demo.patient@example.com';
const TWO = 'test.two@example.com';
const STAFF = 'reception@clinic.example';
const AYESHA = 'dr.ayesha@clinic.example';
const ADMIN = 'admin@clinic.example';
const ENGINEER = 'engineer@clinic.example';

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  clinic = await t.reset();
});
afterAll(async () => {
  await t.app.close();
});

type Browser = ReturnType<TestApp['browser']>;

async function bookFollowUp(email: string, time: string, doctor: 'ayesha' | 'bilal') {
  const patient = await login(t, email);
  const res = await patient
    .post('/me/appointments')
    .send({ typeCode: 'FOLLOW_UP', start: at(time), doctorId: clinic.resources[doctor].id })
    .expect(201);
  return res.body as { id: string; reference: string };
}

async function gql(browser: Browser, query: string) {
  return (await browser.post('/staff/graphql').send({ query })).body as {
    data?: Record<string, unknown> | null;
    errors?: { extensions: { code: string } }[];
  };
}

// ---------------------------------------------------------------------------------------

const READS: [string, string][] = [
  ['schedule', `/staff/schedule?day=${DAY}`],
  ['handoffs (tasks)', '/staff/handoffs'],
  ['guardrails', '/staff/guardrails'],
  ['glasses', '/staff/glasses'],
  ['patient search', '/staff/patients?query=Demo'],
  ['staff accounts', '/staff/users'],
  ['clinic settings', '/staff/settings'],
  ['rotas', '/staff/resources'],
  ['evaluations', '/staff/evaluations/runs'],
];

// What each role gets from each read: 200 allowed, 403 logged in but not allowed.
const EXPECTED: Record<'STAFF' | 'DOCTOR' | 'ADMIN' | 'ENGINEER', number[]> = {
  //         schedule handoffs guardrails glasses patients users settings rotas evaluations
  STAFF:    [200,     200,     200,       200,    200,     403,  403,     403,  403],
  DOCTOR:   [200,     403,     403,       403,    403,     403,  403,     403,  403],
  ADMIN:    [200,     200,     200,       200,    200,     200,  200,     200,  403],
  ENGINEER: [403,     403,     403,       403,    403,     403,  403,     403,  200],
};

describe('each staff role against the staff routes', () => {
  it.each([
    ['STAFF', STAFF],
    ['DOCTOR', AYESHA],
    ['ADMIN', ADMIN],
    ['ENGINEER', ENGINEER],
  ] as const)('%s', async (role, email) => {
    const browser = await staffLogin(t, email);
    const got: number[] = [];
    for (const [, path] of READS) got.push((await browser.get(path)).status);
    expect(Object.fromEntries(READS.map(([name], i) => [name, got[i]]))).toEqual(
      Object.fromEntries(READS.map(([name], i) => [name, EXPECTED[role][i]])),
    );
  });

  it('a patient session and no session get 401 on every staff route', async () => {
    const patient = await login(t, DEMO);
    for (const [, path] of READS) {
      await patient.get(path).expect(401);
      await t.http().get(path).expect(401);
    }
    expect((await gql(patient, '{ doctors { id } }')).errors?.[0].extensions.code).toBe('UNAUTHENTICATED');
  });

  it('a staff login is not a patient session: patient routes say 401', async () => {
    const admin = await staffLogin(t, ADMIN);
    await admin.get('/me/appointments').expect(401);
    await admin.get('/me').expect(401);
  });
});

describe('a DOCTOR records outcomes, and cannot book, move or cancel', () => {
  it('cannot book for a patient', async () => {
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha
      .post('/staff/appointments')
      .send({ patientId: clinic.patients.demo.id, typeCode: 'FOLLOW_UP', start: at('09:00'), doctorId: clinic.resources.ayesha.id })
      .expect(403);
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it('cannot cancel through the dashboard', async () => {
    const booked = await bookFollowUp(DEMO, '09:00', 'ayesha');
    const ayesha = await staffLogin(t, AYESHA);
    const res = await gql(ayesha, `mutation { cancelAppointment(id: "${booked.id}", reason: "Patient phoned") { id } }`);
    expect(res.errors?.[0].extensions.code).toBe('FORBIDDEN');
    expect((await t.prisma.appointment.findUniqueOrThrow({ where: { id: booked.id } })).status).toBe('BOOKED');
  });

  it('only the DOCTOR records outcomes: STAFF and ADMIN are refused', async () => {
    const booked = await bookFollowUp(DEMO, '09:00', 'ayesha');
    for (const email of [STAFF, ADMIN]) {
      const browser = await staffLogin(t, email);
      await browser.post(`/staff/appointments/${booked.id}/outcome`).send({ code: 'NO_CHANGE', patientNote: 'All fine.' }).expect(403);
    }
    expect(await t.prisma.outcome.count()).toBe(0);
  });
});

describe("a DOCTOR sees only their own schedule", () => {
  beforeEach(async () => {
    await bookFollowUp(DEMO, '09:00', 'ayesha');
    await bookFollowUp(TWO, '12:00', 'bilal');
  });

  it('REST: only their own exams', async () => {
    const ayesha = await staffLogin(t, AYESHA);
    const { appointments } = (await ayesha.get('/staff/schedule').query({ day: DAY }).expect(200)).body;
    expect(appointments.map((a: { doctor: string }) => a.doctor)).toEqual(['Dr Ayesha']);
  });

  it("GraphQL: the day's list, the doctor list and another doctor's page", async () => {
    const ayesha = await staffLogin(t, AYESHA);

    const day = await gql(ayesha, `{ appointments(date: "${DAY}") { doctor { name } patient { fullName } } }`);
    expect(day.data?.appointments).toEqual([{ doctor: { name: 'Dr Ayesha' }, patient: { fullName: 'Demo Patient' } }]);

    const doctors = await gql(ayesha, '{ doctors { id name } }');
    expect(doctors.data?.doctors).toEqual([{ id: clinic.resources.ayesha.id, name: 'Dr Ayesha' }]);

    // Dr Bilal's page reads as missing, not forbidden: no hint about who exists.
    const bilal = await gql(ayesha, `{ doctor(id: "${clinic.resources.bilal.id}") { appointments(date: "${DAY}") { id } } }`);
    expect(bilal.errors?.[0].extensions.code).toBe('NOT_FOUND');
    expect(bilal.data).toBeNull();
  });

  it('STAFF sees every doctor', async () => {
    const desk = await staffLogin(t, STAFF);
    const day = await gql(desk, `{ appointments(date: "${DAY}") { doctor { name } } }`);
    expect(day.data?.appointments).toEqual([{ doctor: { name: 'Dr Ayesha' } }, { doctor: { name: 'Dr Bilal' } }]);
  });
});

describe('a patient never reads or changes another patient (on top of B1–B3, P6, P7)', () => {
  it("can't book for someone else by naming them: the field is refused, nothing is booked", async () => {
    const demo = await login(t, DEMO);
    const res = await demo
      .post('/me/appointments')
      .send({ typeCode: 'FOLLOW_UP', start: at('09:00'), doctorId: clinic.resources.ayesha.id, patientId: clinic.patients.two.id })
      .expect(400);
    expect(res.body.error).toBe('INVALID_INPUT');
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it("a patientId in the query string doesn't change whose list comes back", async () => {
    const theirs = await bookFollowUp(TWO, '10:00', 'ayesha');
    const demo = await login(t, DEMO);
    const res = await demo.get('/me/appointments').query({ patientId: clinic.patients.two.id }).expect(200);
    expect(JSON.stringify(res.body)).not.toContain(theirs.reference);
  });

  it("can't reschedule someone else's appointment: 404, and it doesn't move", async () => {
    const theirs = await bookFollowUp(TWO, '10:00', 'ayesha');
    const demo = await login(t, DEMO);
    await demo.post(`/me/appointments/${theirs.id}/reschedule`).send({ start: at('11:00') }).expect(404);
    expect((await t.prisma.appointment.findUniqueOrThrow({ where: { id: theirs.id } })).startsAt.toISOString()).toBe(at('10:00'));
  });

  it("can't use the staff routes to read another patient", async () => {
    await bookFollowUp(TWO, '10:00', 'ayesha');
    const demo = await login(t, DEMO);
    await demo.get('/staff/patients').query({ query: 'Two' }).expect(401);
    expect((await gql(demo, `{ appointments(date: "${DAY}") { patient { email } } }`)).data ?? null).toBeNull();
  });
});
