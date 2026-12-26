// The audit log: who (id and role), where from, what, the entity's safe state before and
// after, why, all written in the same transaction as the change. Append-only in the
// database; read only by admins.
//
// The log is never wiped between tests, so every query here filters by an id created in
// that test.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { agentTokenFor, checkIn, createTestApp, login, mcpClient, staffLogin, type TestApp, ZONE } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday
const local = (time: string) => DateTime.fromISO(`${DAY}T${time}`, { zone: ZONE }).toJSDate();
const at = (time: string) => local(time).toISOString();
const DEMO = 'demo.patient@example.com';
const STAFF = 'reception@clinic.example';
const AYESHA = 'dr.ayesha@clinic.example';
const ADMIN = 'admin@clinic.example';
const NOTE = 'Your left eye has changed a little. New glasses will help with reading.';

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  clinic = await t.reset();
});
afterAll(async () => {
  await t.app.close();
});

async function book(time = '09:00', email = DEMO) {
  const patient = await login(t, email);
  const res = await patient
    .post('/me/appointments')
    .send({ typeCode: 'FOLLOW_UP', start: at(time), doctorId: clinic.resources.ayesha.id })
    .expect(201);
  return { patient, id: res.body.id as string, reference: res.body.reference as string };
}

const entriesFor = (entityId: string) => t.prisma.auditEvent.findMany({ where: { entityId }, orderBy: { seq: 'asc' } });
/** JSON of audit rows (seq is a BigInt, which JSON.stringify can't write). */
const text = (rows: unknown) => JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const status = async (id: string) => (await t.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;
const cancelMutation = (id: string, reason?: string) =>
  reason === undefined
    ? `mutation { cancelAppointment(id: "${id}", reason: "") { id } }`
    : `mutation { cancelAppointment(id: "${id}", reason: ${JSON.stringify(reason)}) { id } }`;

describe('who, where from, before and after', () => {
  it('AU1. a patient books, moves and cancels on the website: role PATIENT, source WEB, states before and after', async () => {
    const { patient, id, reference } = await book('09:00');
    await patient.post(`/me/appointments/${id}/reschedule`).send({ start: at('10:00') }).expect(200);
    await patient.delete(`/me/appointments/${id}`).set('Content-Type', 'application/json').expect(200);

    const [booked, moved, cancelled] = await entriesFor(id);
    for (const e of [booked, moved, cancelled]) {
      expect(e).toMatchObject({ actorType: 'PATIENT', actorId: clinic.patients.demo.id, actorRole: 'PATIENT', source: 'WEB' });
    }

    expect(booked.action).toBe('APPOINTMENT_BOOKED');
    expect(booked.before).toBeNull();
    expect(booked.after).toMatchObject({ reference, status: 'BOOKED', type: 'FOLLOW_UP', start: at('09:00'), doctorId: clinic.resources.ayesha.id });

    expect(moved.action).toBe('APPOINTMENT_RESCHEDULED');
    expect(moved.before).toMatchObject({ start: at('09:00') });
    expect(moved.after).toMatchObject({ start: at('10:00'), status: 'BOOKED' });

    expect(cancelled.action).toBe('APPOINTMENT_CANCELLED');
    expect(cancelled.before).toMatchObject({ status: 'BOOKED' });
    // A cancelled appointment holds no resources any more.
    expect(cancelled.after).toMatchObject({ status: 'CANCELLED', resourceIds: [] });
    // A patient doesn't have to say why.
    expect(cancelled.reason).toBeNull();
  });

  it('AU2. the same booking through the chat agent is logged with source AGENT', async () => {
    const browser = await login(t, DEMO);
    const client = await mcpClient(t, await agentTokenFor(t, browser));
    await client.callTool({ name: 'book', arguments: { type: 'FOLLOW_UP', date: DAY, weekday: 'Monday', time: '10:00', doctor: 'ayesha' } });

    const appointment = await t.prisma.appointment.findFirstOrThrow({ where: { patientId: clinic.patients.demo.id } });
    const [entry] = await entriesFor(appointment.id);
    expect(entry).toMatchObject({ action: 'APPOINTMENT_BOOKED', actorType: 'PATIENT', actorRole: 'PATIENT', source: 'AGENT' });
  });

  it('AU3. staff actions carry the staff role; a doctor shows as DOCTOR', async () => {
    const { id } = await book('09:00');
    const desk = await staffLogin(t, STAFF);
    await desk.post('/staff/graphql').send({ query: cancelMutation(id, 'Patient phoned to cancel') }).expect(200);
    const cancelled = (await entriesFor(id)).find((e) => e.action === 'APPOINTMENT_CANCELLED')!;
    expect(cancelled).toMatchObject({ actorType: 'STAFF', actorId: clinic.staff.reception.id, actorRole: 'STAFF', source: 'STAFF', reason: 'Patient phoned to cancel' });

    const second = await book('11:00');
    t.clock.set(local('11:20'));
    const ayesha = await staffLogin(t, AYESHA);
    await checkIn(t, second.id);
    await ayesha.post(`/staff/appointments/${second.id}/outcome`).send({ code: 'NO_CHANGE', patientNote: NOTE }).expect(201);
    const recorded = (await entriesFor(second.id)).find((e) => e.action === 'OUTCOME_RECORDED')!;
    expect(recorded).toMatchObject({ actorRole: 'DOCTOR', source: 'STAFF' });
    expect(recorded.before).toEqual({ status: 'CHECKED_IN', outcome: null, glassesReady: false });
    expect(recorded.after).toEqual({ status: 'COMPLETED', outcome: 'NO_CHANGE', glassesReady: false });
  });
});

describe('reasons', () => {
  it('AU4. staff cancelling without a reason: refused, the appointment stays booked, nothing is logged', async () => {
    const { id } = await book('09:00');
    const desk = await staffLogin(t, STAFF);

    for (const reason of [undefined, '  ', 'ok']) {
      const res = await desk.post('/staff/graphql').send({ query: cancelMutation(id, reason) });
      expect(res.body.errors?.[0].extensions.code, String(reason)).toBe('REASON_REQUIRED');
    }
    // The audit check runs inside the cancel's transaction, so its refusal undid the cancel.
    expect(await status(id)).toBe('BOOKED');
    expect((await entriesFor(id)).map((e) => e.action)).toEqual(['APPOINTMENT_BOOKED']);
  });

  it('AU5. and the other way round: a change that fails leaves no entry', async () => {
    const { patient, id } = await book('09:00');
    await patient.delete(`/me/appointments/${id}`).set('Content-Type', 'application/json').expect(200);
    await patient.delete(`/me/appointments/${id}`).set('Content-Type', 'application/json').expect(409);
    expect((await entriesFor(id)).filter((e) => e.action === 'APPOINTMENT_CANCELLED')).toHaveLength(1);
  });
});

describe('nothing sensitive in the log', () => {
  it("AU6. the doctor's note is never stored: not when recorded, not when corrected", async () => {
    const { id } = await book('09:00');
    t.clock.set(local('09:20'));
    const ayesha = await staffLogin(t, AYESHA);
    await checkIn(t, id);
    await ayesha.post(`/staff/appointments/${id}/outcome`).send({ code: 'NEW_PRESCRIPTION', patientNote: NOTE }).expect(201);
    await ayesha.put(`/staff/appointments/${id}/outcome`).send({ code: 'NEW_PRESCRIPTION', patientNote: `${NOTE} Corrected.` }).expect(200);
    await ayesha.get(`/staff/appointments/${id}/outcome`).expect(200);

    const entries = await entriesFor(id);
    expect(entries.map((e) => e.action)).toEqual(['APPOINTMENT_BOOKED', 'APPOINTMENT_CHECKED_IN', 'OUTCOME_RECORDED', 'OUTCOME_CORRECTED', 'OUTCOME_VIEWED']);
    expect(text(entries)).not.toContain('left eye');
    expect(entries.find((e) => e.action === 'OUTCOME_CORRECTED')!.details).toEqual({ noteChanged: true });
  });

  it("AU7. a profile change logs which fields changed, not the name or date of birth", async () => {
    const patient = await login(t, 'test.two@example.com');
    await t.prisma.patient.update({ where: { id: clinic.patients.two.id }, data: { dateOfBirth: null } });
    await patient.patch('/me').send({ fullName: 'Zubair Qureshi', dateOfBirth: '1985-03-02', timezone: 'Europe/London' }).expect(200);

    const [entry] = (await entriesFor(clinic.patients.two.id)).filter((e) => e.action === 'PROFILE_UPDATED');
    expect(entry.after).toEqual({ hasFullName: true, hasDateOfBirthSet: true, timezone: 'Europe/London' });
    expect(text(entry)).not.toMatch(/Zubair|1985/);
  });

  it('AU8. a staff patient search logs whose records were shown, not what was typed', async () => {
    const desk = await staffLogin(t, STAFF);
    await desk.get('/staff/patients').query({ query: 'Demo' }).expect(200);
    const entry = await t.prisma.auditEvent.findFirstOrThrow({ where: { actorId: clinic.staff.reception.id, action: 'PATIENTS_SEARCHED' } });
    expect(entry.details).toEqual({ found: 1, patientIds: [clinic.patients.demo.id] });
    expect(text(entry)).not.toContain('Demo');
  });
});

describe('append-only, in the database', () => {
  it('AU9. UPDATE, DELETE and TRUNCATE are all refused', async () => {
    const { id } = await book('09:00');
    const [entry] = await entriesFor(id);
    await expect(t.prisma.$executeRaw`UPDATE audit_events SET action = 'X' WHERE id = ${entry.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(t.prisma.$executeRaw`DELETE FROM audit_events WHERE id = ${entry.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(t.prisma.$executeRawUnsafe('TRUNCATE audit_events')).rejects.toThrow(/append-only/);
    expect(await entriesFor(id)).toHaveLength(1);
  });
});

describe('the admin page: GET /staff/audit', () => {
  it('AU10. only ADMIN reads it; there is no route to change or delete an entry', async () => {
    for (const email of [STAFF, AYESHA]) await (await staffLogin(t, email)).get('/staff/audit').expect(403);
    await (await login(t, DEMO)).get('/staff/audit').expect(401);
    await t.http().get('/staff/audit').expect(401);

    const admin = await staffLogin(t, ADMIN);
    const { body } = await admin.get('/staff/audit').query({ limit: 1 }).expect(200);
    const entryId = body.entries[0].id as string;
    await admin.patch(`/staff/audit/${entryId}`).set('Content-Type', 'application/json').send({ action: 'X' }).expect(404);
    await admin.delete(`/staff/audit/${entryId}`).set('Content-Type', 'application/json').expect(404);
  });

  it('AU11. filters by entity, by patient and by action; pages with a cursor; reading is itself logged', async () => {
    const { patient, id } = await book('09:00');
    await patient.post(`/me/appointments/${id}/reschedule`).send({ start: at('10:00') }).expect(200);
    await patient.post(`/me/appointments/${id}/reschedule`).send({ start: at('11:00') }).expect(200);
    const admin = await staffLogin(t, ADMIN);

    // One appointment, newest first.
    const all = (await admin.get('/staff/audit').query({ entityId: id }).expect(200)).body;
    expect(all.entries.map((e: { action: string }) => e.action)).toEqual(['APPOINTMENT_RESCHEDULED', 'APPOINTMENT_RESCHEDULED', 'APPOINTMENT_BOOKED']);
    expect(all.entries[2].actor).toEqual({ type: 'PATIENT', id: clinic.patients.demo.id, role: 'PATIENT', name: 'Demo Patient' });

    // Two at a time.
    const first = (await admin.get('/staff/audit').query({ entityId: id, limit: 2 }).expect(200)).body;
    expect(first.entries).toHaveLength(2);
    const second = (await admin.get('/staff/audit').query({ entityId: id, limit: 2, cursor: first.nextCursor }).expect(200)).body;
    expect(second.entries.map((e: { action: string }) => e.action)).toEqual(['APPOINTMENT_BOOKED']);
    expect(second.nextCursor).toBeNull();

    // Everything about the patient includes their appointment's entries.
    const theirs = (await admin.get('/staff/audit').query({ patientId: clinic.patients.demo.id, action: 'APPOINTMENT_BOOKED' }).expect(200)).body;
    expect(theirs.entries.map((e: { entityId: string }) => e.entityId)).toContain(id);

    const viewed = await t.prisma.auditEvent.findMany({ where: { actorId: clinic.staff.admin.id, action: 'AUDIT_LOG_VIEWED' }, orderBy: { seq: 'asc' } });
    expect(viewed).toHaveLength(4);
    expect(viewed[0]).toMatchObject({ actorRole: 'ADMIN', source: 'STAFF' });
  });

  it('AU12. bad filters are refused', async () => {
    const admin = await staffLogin(t, ADMIN);
    await admin.get('/staff/audit').query({ source: 'VOICE' }).expect(400);
    await admin.get('/staff/audit').query({ entityId: 'not-a-uuid' }).expect(400);
    await admin.get('/staff/audit').query({ limit: 1000 }).expect(400);
  });
});
