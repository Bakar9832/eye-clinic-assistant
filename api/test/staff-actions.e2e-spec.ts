// Staff acting for patients: creating a walk-in patient (email or phone), viewing a
// profile, cancelling, moving and changing the doctor with a reason, merging two visits
// into one in a single transaction, and admin-created staff accounts.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { AuditService } from '../src/audit/audit.service.js';
import { createTestApp, login, staffLogin, ZONE, type TestApp } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday: Dr Ayesha 09:00-13:00, Dr Bilal 12:00-20:00
const at = (time: string, day = DAY) => DateTime.fromISO(`${day}T${time}`, { zone: ZONE }).toUTC().toISO()!;
const STAFF = 'reception@clinic.example';
const ADMIN = 'admin@clinic.example';
const AYESHA = 'dr.ayesha@clinic.example';
const REASON = 'Patient phoned the front desk';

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

/** Reception books for a patient (staff skip the patients' one-visit-a-day limit). */
async function staffBook(desk: Browser, time: string, opts: { patient?: 'demo' | 'two'; type?: string; doctor?: 'ayesha' | 'bilal' | null; day?: string } = {}) {
  const { patient = 'demo', type = 'FOLLOW_UP', doctor = 'ayesha', day = DAY } = opts;
  const res = await desk
    .post('/staff/appointments')
    .send({ patientId: clinic.patients[patient].id, typeCode: type, start: at(time, day), ...(doctor ? { doctorId: clinic.resources[doctor].id } : {}) })
    .expect(201);
  return res.body.id as string;
}

const appointment = (id: string) => t.prisma.appointment.findUniqueOrThrow({ where: { id }, include: { allocations: { where: { active: true } } } });
const entry = (entityId: string, action: string) => t.prisma.auditEvent.findFirst({ where: { entityId, action }, omit: { seq: true } });

// ---------------------------------------------------------------------------------------

describe('a walk-in patient', () => {
  it('PC1. created with a phone number only, booked straight away, found by phone; audited without the details', async () => {
    const desk = await staffLogin(t, STAFF);
    const res = await desk
      .post('/staff/patients')
      .send({ fullName: 'Walk-in Patient', dateOfBirth: '1980-05-02', phone: '+92 300-123 4567' })
      .expect(201);
    expect(res.body).toEqual({ id: expect.any(String), fullName: 'Walk-in Patient', email: null, phone: '+923001234567' });
    const id = res.body.id as string;

    await desk.post('/staff/appointments').send({ patientId: id, typeCode: 'FOLLOW_UP', start: at('09:00'), doctorId: clinic.resources.ayesha.id }).expect(201);
    const found = (await desk.get('/staff/patients').query({ query: '0300 123' }).expect(200)).body;
    expect(found).toEqual([]); // a local-format search doesn't match the stored +92... number
    expect((await desk.get('/staff/patients').query({ query: '3001234' }).expect(200)).body.map((p: { id: string }) => p.id)).toEqual([id]);

    const created = await entry(id, 'PATIENT_CREATED');
    expect(created).toMatchObject({ actorRole: 'STAFF', after: { hasEmail: false, hasPhone: true } });
    expect(JSON.stringify(created)).not.toMatch(/Walk-in|1980|3001234567/);
  });

  it('PC2. needs an email or a phone; refuses a bad phone and a duplicate; the database enforces it too', async () => {
    const desk = await staffLogin(t, STAFF);
    const base = { fullName: 'New Person', dateOfBirth: '1990-01-01' };
    expect((await desk.post('/staff/patients').send(base).expect(400)).body.error).toBe('CONTACT_REQUIRED');
    await desk.post('/staff/patients').send({ ...base, phone: 'call me' }).expect(400);
    await desk.post('/staff/patients').send({ ...base, dateOfBirth: '2999-01-01', email: 'new@example.com' }).expect(400);

    const dupe = await desk.post('/staff/patients').send({ ...base, email: ' Demo.Patient@Example.com ' }).expect(409);
    expect(dupe.body).toMatchObject({ error: 'PATIENT_EXISTS', patientId: clinic.patients.demo.id });

    await expect(t.prisma.patient.create({ data: { fullName: 'Nobody' } })).rejects.toThrow(/patients_email_or_phone/);
  });

  it('PC3. only the front desk and admins create patients', async () => {
    const body = { fullName: 'X', dateOfBirth: '1990-01-01', phone: '03001112222' };
    await (await staffLogin(t, AYESHA)).post('/staff/patients').send(body).expect(403);
    await (await login(t, 'demo.patient@example.com')).post('/staff/patients').send(body).expect(401);
    await (await staffLogin(t, ADMIN)).post('/staff/patients').send(body).expect(201);
  });
});

describe("a patient's profile", () => {
  it('PV1. staff see contact details and visits, never the date of birth; each view is audited', async () => {
    const desk = await staffLogin(t, STAFF);
    const id = await staffBook(desk, '09:00');
    const res = await desk.get(`/staff/patients/${clinic.patients.demo.id}`).expect(200);
    expect(res.body).toMatchObject({ fullName: 'Demo Patient', email: 'demo.patient@example.com', phone: null, hasDateOfBirth: true });
    expect(res.body.appointments.map((a: { id: string }) => a.id)).toEqual([id]);
    expect(JSON.stringify(res.body)).not.toContain('1990');
    expect(await entry(clinic.patients.demo.id, 'PATIENT_VIEWED')).toMatchObject({ actorId: clinic.staff.reception.id });
  });

  it("PV2. a doctor sees their own patients only; another doctor's reads as not found", async () => {
    const desk = await staffLogin(t, STAFF);
    await staffBook(desk, '09:00', { patient: 'demo', doctor: 'ayesha' });
    await staffBook(desk, '14:00', { patient: 'two', doctor: 'bilal' });
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.get(`/staff/patients/${clinic.patients.demo.id}`).expect(200);
    await ayesha.get(`/staff/patients/${clinic.patients.two.id}`).expect(404);
  });
});

describe('cancel, move and change the doctor: always with a reason', () => {
  it('SC1. cancel: refused without a reason (still booked); done with one, and the reason is in the log', async () => {
    const desk = await staffLogin(t, STAFF);
    const id = await staffBook(desk, '09:00');
    for (const reason of [undefined, '', ' x ']) {
      expect((await desk.post(`/staff/appointments/${id}/cancel`).send({ reason }).expect(400)).body.error).toBe('REASON_REQUIRED');
    }
    expect((await appointment(id)).status).toBe('BOOKED');

    expect((await desk.post(`/staff/appointments/${id}/cancel`).send({ reason: REASON }).expect(200)).body).toEqual({ id, status: 'CANCELLED' });
    expect(await entry(id, 'APPOINTMENT_CANCELLED')).toMatchObject({ reason: REASON, actorRole: 'STAFF' });
    await (await staffLogin(t, AYESHA)).post(`/staff/appointments/${id}/cancel`).send({ reason: REASON }).expect(403);
  });

  it('SM1. move: to a free time with a reason; never onto a taken one', async () => {
    const desk = await staffLogin(t, STAFF);
    const id = await staffBook(desk, '09:00');
    await staffBook(desk, '10:00', { patient: 'two' });

    await desk.post(`/staff/appointments/${id}/move`).send({ start: at('11:00') }).expect(400);
    const moved = (await desk.post(`/staff/appointments/${id}/move`).send({ start: at('11:00'), reason: REASON }).expect(200)).body;
    expect(moved).toMatchObject({ id, start: at('11:00'), status: 'BOOKED', doctor: { displayName: 'Dr Ayesha' } });
    expect(await entry(id, 'APPOINTMENT_RESCHEDULED')).toMatchObject({ reason: REASON, before: { start: at('09:00') }, after: { start: at('11:00') } });

    // Dr Ayesha is taken at 10:00: no double booking, even for staff.
    await desk.post(`/staff/appointments/${id}/move`).send({ start: at('10:00'), reason: REASON }).expect(422);
    expect((await appointment(id)).startsAt.toISOString()).toBe(at('11:00'));
  });

  it('SD1. change the doctor at the same time, if the new doctor is free then', async () => {
    const desk = await staffLogin(t, STAFF);
    const id = await staffBook(desk, '12:00');
    const res = await desk.post(`/staff/appointments/${id}/doctor`).send({ doctorId: clinic.resources.bilal.id, reason: REASON }).expect(200);
    expect(res.body).toMatchObject({ start: at('12:00'), doctor: { id: clinic.resources.bilal.id } });
    const logged = await entry(id, 'DOCTOR_CHANGED');
    expect(logged).toMatchObject({ reason: REASON, before: { doctorId: clinic.resources.ayesha.id }, after: { doctorId: clinic.resources.bilal.id } });
  });

  it("SD2. refused when the new doctor is busy or not working then, for a visit without an exam, or without a reason", async () => {
    const desk = await staffLogin(t, STAFF);
    const id = await staffBook(desk, '12:00');
    await staffBook(desk, '12:00', { patient: 'two', doctor: 'bilal' });
    await desk.post(`/staff/appointments/${id}/doctor`).send({ doctorId: clinic.resources.bilal.id, reason: REASON }).expect(422);

    const early = await staffBook(desk, '09:00', { patient: 'two' }); // Dr Bilal starts at 12:00
    await desk.post(`/staff/appointments/${early}/doctor`).send({ doctorId: clinic.resources.bilal.id, reason: REASON }).expect(422);
    expect((await desk.post(`/staff/appointments/${id}/doctor`).send({ doctorId: clinic.resources.ayesha.id, reason: REASON }).expect(409)).body.error).toBe('SAME_DOCTOR');
    await desk.post(`/staff/appointments/${id}/doctor`).send({ doctorId: clinic.resources.bilal.id }).expect(400);

    const scan = await staffBook(desk, '11:00', { type: 'SCAN_ONLY', doctor: null });
    expect((await desk.post(`/staff/appointments/${scan}/doctor`).send({ doctorId: clinic.resources.ayesha.id, reason: REASON }).expect(409)).body.error).toBe('NO_EXAM');

    expect((await appointment(id)).allocations.map((a) => a.resourceId)).toContain(clinic.resources.ayesha.id);
  });
});

describe('merge two visits into one', () => {
  it("MG1. same patient, type and day: the other is cancelled, 'merged into' the one kept, and its time is free again", async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const other = await staffBook(desk, '11:00');

    const res = await desk.post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON }).expect(200);
    expect(res.body).toMatchObject({ id: keep, start: at('09:00'), status: 'BOOKED', merged: { id: other, status: 'CANCELLED', mergedIntoId: keep } });

    const gone = await appointment(other);
    expect(gone).toMatchObject({ status: 'CANCELLED', mergedIntoId: keep, allocations: [] });
    expect(await entry(other, 'APPOINTMENT_CANCELLED')).toMatchObject({ reason: REASON, details: { mergedInto: keep } });
    expect(await entry(keep, 'APPOINTMENT_MERGED')).toMatchObject({ reason: REASON, details: { merged: other } });
    // Only one visit left that day, of the same length as before: nothing extended or duplicated.
    expect(await t.prisma.appointment.count({ where: { patientId: clinic.patients.demo.id, status: 'BOOKED' } })).toBe(1);
    await staffBook(desk, '11:00', { patient: 'two' });
  });

  it("MG2. staff may choose the kept visit's time, including the other's freed time, and its doctor", async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const other = await staffBook(desk, '12:00', { doctor: 'bilal' });

    await desk.post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON, start: at('12:00'), doctorId: clinic.resources.bilal.id }).expect(200);
    const kept = await appointment(keep);
    expect(kept.startsAt.toISOString()).toBe(at('12:00'));
    expect(kept.allocations.map((a) => a.resourceId)).toEqual([clinic.resources.bilal.id]);
    expect((await appointment(other)).status).toBe('CANCELLED');
  });

  it('MG3. refused for different types, different days, different patients, a time on another day, or without a reason', async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const scan = await staffBook(desk, '11:00', { type: 'SCAN_ONLY', doctor: null });
    const tuesday = await staffBook(desk, '09:00', { day: '2030-01-08' });
    const theirs = await staffBook(desk, '10:00', { patient: 'two' });
    const merge = (otherId: string, extra: object = {}) => desk.post(`/staff/appointments/${keep}/merge`).send({ otherId, reason: REASON, ...extra });

    expect((await merge(scan).expect(409)).body.error).toBe('DIFFERENT_TYPES');
    expect((await merge(tuesday).expect(409)).body.error).toBe('DIFFERENT_DAYS');
    expect((await merge(theirs).expect(409)).body.error).toBe('DIFFERENT_PATIENTS');
    expect((await merge(keep).expect(409)).body.error).toBe('SAME_APPOINTMENT');

    const other = await staffBook(desk, '11:30');
    expect((await merge(other, { start: at('09:00', '2030-01-08') }).expect(409)).body.error).toBe('DIFFERENT_DAYS');
    expect((await merge(other, { reason: '' }).expect(400)).body.error).toBe('REASON_REQUIRED');

    for (const id of [keep, scan, tuesday, theirs, other]) expect((await appointment(id)).status).toBe('BOOKED');
  });

  it('MG4. the chosen time is taken: refused, and both visits stay exactly as they were', async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const other = await staffBook(desk, '11:00');
    await staffBook(desk, '10:00', { patient: 'two' });

    await desk.post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON, start: at('10:00') }).expect(422);
    expect(await appointment(keep)).toMatchObject({ status: 'BOOKED', startsAt: new Date(at('09:00')) });
    expect(await appointment(other)).toMatchObject({ status: 'BOOKED', mergedIntoId: null });
    expect((await appointment(other)).allocations).toHaveLength(1);
  });

  it('MG5. one transaction: when the last write fails, the cancel and the move are undone too', async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const other = await staffBook(desk, '11:00');

    // Make the final step (the kept visit's audit entry) fail, after the cancel and the move ran.
    const audit = t.app.get(AuditService);
    const real = audit.record.bind(audit);
    const spy = vi.spyOn(audit, 'record').mockImplementation(async (event, db) => {
      if (event.action === 'APPOINTMENT_MERGED') throw new Error('disk full');
      return real(event, db);
    });
    try {
      await desk.post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON, start: at('11:00') }).expect(500);
    } finally {
      spy.mockRestore();
    }

    expect(await appointment(keep)).toMatchObject({ status: 'BOOKED', startsAt: new Date(at('09:00')) });
    expect(await appointment(other)).toMatchObject({ status: 'BOOKED', mergedIntoId: null });
    expect((await appointment(other)).allocations).toHaveLength(1);
    expect(await entry(other, 'APPOINTMENT_CANCELLED')).toBeNull();
  });

  it('MG6. not once a visit is checked in; not by a doctor', async () => {
    const desk = await staffLogin(t, STAFF);
    const keep = await staffBook(desk, '09:00');
    const other = await staffBook(desk, '11:00');
    await (await staffLogin(t, AYESHA)).post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON }).expect(403);

    t.clock.set(new Date(at('08:50')));
    const desk2 = await staffLogin(t, STAFF);
    await desk2.post(`/staff/appointments/${keep}/check-in`).send({}).expect(200);
    expect((await desk2.post(`/staff/appointments/${keep}/merge`).send({ otherId: other, reason: REASON }).expect(409)).body.error).toBe('NOT_MERGEABLE');
  });
});

describe('staff accounts: created by an admin, password chosen by the person', () => {
  const NEW = 'new.desk@clinic.example';

  it('SA1. the new person gets a code by email, sets their own password, and is logged in', async () => {
    const admin = await staffLogin(t, ADMIN);
    const created = (await admin.post('/staff/users').send({ email: ' New.Desk@Clinic.example ', displayName: 'New Desk', role: 'STAFF' }).expect(201)).body;
    expect(created).toMatchObject({ email: NEW, role: 'STAFF', resourceId: null, active: true });

    // No password yet: nobody (including the admin) can log in as them.
    await t.http().post('/staff/auth/login').send({ email: NEW, password: 'anything-at-all' }).expect(401);

    const code = t.inbox.lastCode(NEW);
    // A staff code doesn't work at the patient door.
    await t.http().post('/auth/set-password').send({ email: NEW, code, password: 'my-own-password-1' }).expect(401);

    const browser = t.browser();
    await browser.post('/staff/auth/set-password').send({ email: NEW, code, password: 'my-own-password-1' }).expect(200);
    expect((await browser.get('/staff/me').expect(200)).body).toMatchObject({ email: NEW, role: 'STAFF' });
    await t.http().post('/staff/auth/set-password').send({ email: NEW, code, password: 'someone-else-1' }).expect(401); // used up
    await t.http().post('/staff/auth/login').send({ email: NEW, password: 'my-own-password-1' }).expect(200);

    expect(await entry(created.id, 'STAFF_USER_CREATED')).toMatchObject({ actorRole: 'ADMIN', after: { role: 'STAFF', active: true } });
    expect(await entry(created.id, 'STAFF_PASSWORD_SET')).toMatchObject({ actorId: created.id, actorRole: 'STAFF' });
  });

  it('SA2. a new doctor becomes a bookable doctor; one resource, one account', async () => {
    const admin = await staffLogin(t, ADMIN);
    const doctor = (await admin.post('/staff/users').send({ email: 'dr.new@clinic.example', displayName: 'Dr New', role: 'DOCTOR' }).expect(201)).body;
    expect(await t.prisma.resource.findUniqueOrThrow({ where: { id: doctor.resourceId } })).toMatchObject({ kind: 'OPTOMETRIST', displayName: 'Dr New' });

    const taken = await admin.post('/staff/users').send({ email: 'dr.two@clinic.example', displayName: 'Dr Two', role: 'DOCTOR', resourceId: clinic.resources.ayesha.id }).expect(409);
    expect(taken.body.error).toBe('RESOURCE_TAKEN');
    await admin.post('/staff/users').send({ email: 'desk2@clinic.example', displayName: 'Desk', role: 'STAFF', resourceId: clinic.resources.ayesha.id }).expect(400);
    expect((await admin.post('/staff/users').send({ email: STAFF, displayName: 'Again', role: 'STAFF' }).expect(409)).body.error).toBe('STAFF_EXISTS');
  });

  it('SA3. only an admin; a re-sent code replaces the old one', async () => {
    await (await staffLogin(t, STAFF)).post('/staff/users').send({ email: NEW, displayName: 'X', role: 'STAFF' }).expect(403);

    const admin = await staffLogin(t, ADMIN);
    const created = (await admin.post('/staff/users').send({ email: NEW, displayName: 'New Desk', role: 'STAFF' }).expect(201)).body;
    const first = t.inbox.lastCode(NEW);
    await admin.post(`/staff/users/${created.id}/setup-code`).send({}).expect(202);
    const second = t.inbox.lastCode(NEW);

    if (first !== second) await t.http().post('/staff/auth/set-password').send({ email: NEW, code: first, password: 'pass-word-123' }).expect(401);
    await t.http().post('/staff/auth/set-password').send({ email: NEW, code: second, password: 'pass-word-123' }).expect(200);
  });
});
