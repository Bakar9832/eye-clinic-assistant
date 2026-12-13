// The appointment status flow through the API: confirm, check in, check out, no-show,
// with their time rules, the no-show task, the patient's own changes, permissions and
// a race. The table of allowed moves itself is unit-tested in src/appointments/status.spec.ts.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { createTestApp, login, staffLogin, ZONE, type TestApp } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday
const local = (time: string, day = DAY) => DateTime.fromISO(`${day}T${time}`, { zone: ZONE }).toJSDate();
const at = (time: string) => local(time).toISOString();
const DEMO = 'demo.patient@example.com';
const STAFF = 'reception@clinic.example';
const AYESHA = 'dr.ayesha@clinic.example';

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

async function book(typeCode = 'FOLLOW_UP', time = '09:00') {
  const patient = await login(t, DEMO);
  const res = await patient
    .post('/me/appointments')
    .send({ typeCode, start: at(time), ...(typeCode === 'FOLLOW_UP' ? { doctorId: clinic.resources.ayesha.id } : {}) })
    .expect(201);
  return { patient, id: res.body.id as string, reference: res.body.reference as string };
}

const act = (browser: Browser, id: string, action: 'confirm' | 'check-in' | 'check-out' | 'no-show') =>
  browser.post(`/staff/appointments/${id}/${action}`).send({});
const statusOf = async (id: string) => (await t.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;
const actions = async (id: string) =>
  (await t.prisma.auditEvent.findMany({ where: { entityId: id }, orderBy: { seq: 'asc' } })).map((e) => e.action);

describe('the whole way through', () => {
  it('SF1. booked → confirmed → checked in → completed by the outcome, each step audited with before and after', async () => {
    const { id } = await book();
    // (Staff sessions are short, so each step logs in at its own time.)
    t.clock.set(local('08:00', '2030-01-06')); // the day before
    expect((await act(await staffLogin(t, STAFF), id, 'confirm').expect(200)).body).toMatchObject({ id, status: 'CONFIRMED' });

    t.clock.set(local('08:55'));
    const checkedIn = (await act(await staffLogin(t, STAFF), id, 'check-in').expect(200)).body;
    expect(checkedIn).toEqual({ id, status: 'CHECKED_IN', checkedInAt: at('08:55') });

    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`/staff/appointments/${id}/outcome`).send({ code: 'NO_CHANGE', patientNote: 'All good.' }).expect(201);
    expect(await statusOf(id)).toBe('COMPLETED');

    expect(await actions(id)).toEqual(['APPOINTMENT_BOOKED', 'APPOINTMENT_CONFIRMED', 'APPOINTMENT_CHECKED_IN', 'OUTCOME_RECORDED']);
    const checkIn = await t.prisma.auditEvent.findFirstOrThrow({ where: { entityId: id, action: 'APPOINTMENT_CHECKED_IN' } });
    expect(checkIn).toMatchObject({ actorRole: 'STAFF', before: { status: 'CONFIRMED' }, after: { status: 'CHECKED_IN' } });
  });

  it('SF2. a walk-in-on-time patient can be checked in without being confirmed first', async () => {
    const { id } = await book();
    t.clock.set(local('08:50'));
    await act(await staffLogin(t, STAFF), id, 'check-in').expect(200);
    expect(await statusOf(id)).toBe('CHECKED_IN');
  });
});

describe('time rules', () => {
  it('SF3. confirm only before the visit starts; check in only on its day', async () => {
    const { id } = await book();
    t.clock.set(local('17:00', '2030-01-06'));
    expect((await act(await staffLogin(t, STAFF), id, 'check-in').expect(409)).body.error).toBe('NOT_TODAY');

    t.clock.set(local('09:05'));
    expect((await act(await staffLogin(t, STAFF), id, 'confirm').expect(409)).body.error).toBe('TOO_LATE');
    expect(await statusOf(id)).toBe('BOOKED');
  });

  it('SF4. a no-show only once the visit should have started', async () => {
    const { id } = await book();
    t.clock.set(local('08:59'));
    expect((await act(await staffLogin(t, STAFF), id, 'no-show').expect(409)).body.error).toBe('TOO_EARLY');
  });
});

describe('check-out: only for a visit without an exam', () => {
  it("SF5. a scan is checked in and out; an exam can't be checked out, the doctor's outcome completes it", async () => {
    const scan = await book('SCAN_ONLY', '11:00');
    t.clock.set(local('08:55'));
    const desk = await staffLogin(t, STAFF);

    expect((await act(desk, scan.id, 'check-out').expect(409)).body.error).toBe('INVALID_STATUS'); // not checked in yet
    await act(desk, scan.id, 'check-in').expect(200);
    await act(desk, scan.id, 'check-out').expect(200);
    expect(await statusOf(scan.id)).toBe('COMPLETED');

    const exam = await book('FOLLOW_UP', '09:00');
    await act(desk, exam.id, 'check-in').expect(200);
    expect((await act(desk, exam.id, 'check-out').expect(409)).body.error).toBe('OUTCOME_COMPLETES_EXAM');
    expect(await statusOf(exam.id)).toBe('CHECKED_IN');
  });
});

describe('no-show', () => {
  it('SF6. frees the time, and leaves a task on the Handoffs page to contact the patient (urgent alerts stay on top)', async () => {
    const { id, reference } = await book();
    await t.prisma.handoffRequest.create({ data: { kind: 'URGENT', reason: 'Red eye.', createdAt: local('08:00') } });
    t.clock.set(local('09:10'));
    const desk = await staffLogin(t, STAFF);

    expect((await act(desk, id, 'no-show').expect(200)).body.status).toBe('NO_SHOW');
    expect(await t.prisma.resourceAllocation.count({ where: { appointmentId: id, active: true } })).toBe(0);

    const tasks = (await desk.get('/staff/handoffs').expect(200)).body as { kind: string; reason: string; patient: { fullName: string } }[];
    expect(tasks.map((h) => h.kind)).toEqual(['URGENT', 'NO_SHOW']);
    expect(tasks[1]).toMatchObject({ patient: { fullName: 'Demo Patient' } });
    expect(tasks[1].reason).toBe(`Missed Follow-up visit on Mon 7 Jan, 09:00 (clinic time), ticket ${reference}. Please contact the patient to rebook.`);

    // The status change and the task were saved, and audited, together.
    expect(await actions(id)).toEqual(['APPOINTMENT_BOOKED', 'APPOINTMENT_NO_SHOW']);
    const task = await t.prisma.handoffRequest.findFirstOrThrow({ where: { kind: 'NO_SHOW' } });
    expect(await actions(task.id)).toEqual(['HANDOFF_CREATED']);
  });

  it("SF7. a no-show is final: it can't be checked in, and no outcome can be recorded for it", async () => {
    const { id } = await book();
    t.clock.set(local('09:10'));
    const desk = await staffLogin(t, STAFF);
    await act(desk, id, 'no-show').expect(200);

    expect((await act(desk, id, 'check-in').expect(409)).body.error).toBe('INVALID_STATUS');
    expect((await act(desk, id, 'no-show').expect(409)).body.error).toBe('INVALID_STATUS');
    const ayesha = await staffLogin(t, AYESHA);
    expect((await ayesha.post(`/staff/appointments/${id}/outcome`).send({ code: 'NO_CHANGE', patientNote: 'x' }).expect(409)).body.error).toBe('NOT_RECORDABLE');
  });
});

describe("the patient's own changes", () => {
  it('SF8. a confirmed visit can still be moved (and then needs confirming again) or cancelled', async () => {
    const { patient, id } = await book();
    const desk = await staffLogin(t, STAFF);
    await act(desk, id, 'confirm').expect(200);

    await patient.post(`/me/appointments/${id}/reschedule`).send({ start: at('10:00') }).expect(200);
    expect(await statusOf(id)).toBe('BOOKED');

    await act(desk, id, 'confirm').expect(200);
    await patient.delete(`/me/appointments/${id}`).set('Content-Type', 'application/json').expect(200);
    expect(await statusOf(id)).toBe('CANCELLED');
  });

  it('SF9. once checked in, the patient can neither move nor cancel it', async () => {
    const { patient, id } = await book('FOLLOW_UP', '11:00');
    t.clock.set(local('10:50'));
    await act(await staffLogin(t, STAFF), id, 'check-in').expect(200);

    await patient.post(`/me/appointments/${id}/reschedule`).send({ start: at('12:00') }).expect(409);
    await patient.delete(`/me/appointments/${id}`).set('Content-Type', 'application/json').expect(409);
    expect(await statusOf(id)).toBe('CHECKED_IN');
  });
});

describe('who may', () => {
  it('SF10. the front desk and admins; not a doctor, not a patient', async () => {
    const { patient, id } = await book();
    const ayesha = await staffLogin(t, AYESHA);
    for (const action of ['confirm', 'check-in', 'check-out', 'no-show'] as const) {
      await act(ayesha, id, action).expect(403);
      await act(patient, id, action).expect(401);
    }
    await act(await staffLogin(t, 'admin@clinic.example'), id, 'confirm').expect(200);
  });

  it('SF11. an unknown appointment is 404', async () => {
    const desk = await staffLogin(t, STAFF);
    await act(desk, '00000000-0000-0000-0000-000000000000', 'confirm').expect(404);
    await act(desk, 'not-a-uuid', 'check-in').expect(404);
  });
});

describe('races', () => {
  it('SF12. two staff check the same patient in at once: one wins, one entry in the log', async () => {
    const { id } = await book();
    t.clock.set(local('08:55'));
    const [a, b] = [await staffLogin(t, STAFF), await staffLogin(t, 'admin@clinic.example')];

    const results = await Promise.all([act(a, id, 'check-in'), act(b, id, 'check-in')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await actions(id)).filter((x) => x === 'APPOINTMENT_CHECKED_IN')).toHaveLength(1);
  });
});
