// Care plans, phase 1: the doctor's API, the clinic's item list, and who may see what.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { QUICK_STARTS } from '../src/care-plans/quick-starts.js';
import { checkIn, createTestApp, login, staffLogin, type TestApp, ZONE } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const DAY = '2030-01-07'; // Monday
const local = (time: string) => DateTime.fromISO(`${DAY}T${time}`, { zone: ZONE }).toJSDate();
const AYESHA = 'dr.ayesha@clinic.example';
const BILAL = 'dr.bilal@clinic.example';
const RECEPTION = 'reception@clinic.example';
const ADMIN = 'admin@clinic.example';

const DROPS = { itemCode: 'LUBRICATING_DROPS_PF', directions: '1 drop in each eye 4 times a day for two weeks.' };
const WIPES = { itemCode: 'EYELID_WIPES' }; // no directions: the item's default is used
const MASK = { itemCode: 'WARM_COMPRESS_MASK', directions: 'Ten minutes every evening.' };

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  clinic = await t.reset();
});
afterAll(async () => {
  await t.app.close();
});

/** A follow-up with Dr Ayesha at 09:00, checked in; with its outcome recorded unless `outcome` is false. */
async function examined({ outcome = true, email = 'test.two@example.com' } = {}) {
  const patient = await login(t, email);
  const booked = await patient
    .post('/me/appointments')
    .send({ typeCode: 'FOLLOW_UP', start: local('09:00').toISOString(), doctorId: clinic.resources.ayesha.id })
    .expect(201);
  const id = booked.body.id as string;
  t.clock.set(local('09:20'));
  await checkIn(t, id);
  if (outcome) {
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`/staff/appointments/${id}/outcome`).send({ code: 'NO_CHANGE', patientNote: 'All healthy.' }).expect(201);
  }
  return id;
}

const plan = (id: string) => `/staff/appointments/${id}/care-plan`;

/**
 * The audit log is append-only, so a reset can't clear it: each test reads only the
 * entries written after this mark.
 */
async function auditMark() {
  const last = await t.prisma.auditEvent.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true } });
  return last?.seq ?? 0n;
}

describe('who may write a care plan', () => {
  it('CP1. only the doctor who did the exam reads, saves, sends and corrects it', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);

    const bilal = await staffLogin(t, BILAL);
    for (const call of [
      bilal.get(plan(id)),
      bilal.put(plan(id)).send({ items: [DROPS] }),
      bilal.post(`${plan(id)}/send`).send({}),
      bilal.post(`${plan(id)}/correct`).send({ items: [DROPS] }),
    ]) {
      const res = await call.expect(403);
      expect(res.body.error).toBe('NOT_YOUR_PATIENT');
    }
  });

  it('CP2. the front desk and an admin cannot write, send or read one: the doctor decides', async () => {
    const id = await examined();
    for (const email of [RECEPTION, ADMIN]) {
      const staff = await staffLogin(t, email);
      await staff.get(plan(id)).expect(403);
      await staff.put(plan(id)).send({ items: [DROPS] }).expect(403);
      await staff.post(`${plan(id)}/send`).send({}).expect(403);
      await staff.post(`${plan(id)}/correct`).send({ items: [DROPS] }).expect(403);
    }
  });

  it('CP3. a patient, or nobody at all, gets the staff login refusal', async () => {
    const id = await examined();
    const patient = await login(t, 'test.two@example.com');
    await patient.put(plan(id)).send({ items: [DROPS] }).expect(401);
    await t.http().put(plan(id)).send({ items: [DROPS] }).expect(401);
    await t.http().get(`${plan(id)}/status`).expect(401);
  });

  it('CP4. a plan needs the outcome first', async () => {
    const id = await examined({ outcome: false });
    const ayesha = await staffLogin(t, AYESHA);
    const res = await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(409);
    expect(res.body.error).toBe('NO_OUTCOME');
  });

  it('CP5. an unknown appointment id is a plain 404', async () => {
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.get(plan('00000000-0000-4000-8000-000000000000')).expect(404);
    await ayesha.get(plan('not-a-uuid')).expect(404);
  });
});

describe('what a plan may hold', () => {
  it('CP6. 1 to 8 different items from the clinic list, directions up to 300 characters', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    const bad = async (items: unknown[], code?: string) => {
      const res = await ayesha.put(plan(id)).send({ items }).expect(400);
      if (code) expect(res.body.error).toBe(code);
    };
    await bad([]);
    await bad(Array.from({ length: 9 }, () => DROPS));
    await bad([DROPS, DROPS], 'INVALID_CARE_PLAN');
    await bad([{ itemCode: 'MADE_UP_DROPS' }], 'INVALID_CARE_PLAN');
    await bad([{ ...DROPS, directions: 'x'.repeat(301) }]);
    await bad([{ ...DROPS, directions: '' }]);
    // No free-text products: an extra field is refused, not ignored.
    await bad([{ ...DROPS, name: 'Some other drops I like' }]);
    await bad([{ itemCode: 'lowercase code' }]);

    await ayesha.put(plan(id)).send({ items: [{ ...DROPS, directions: 'x'.repeat(300) }] }).expect(200);
  });

  it('CP7. a retired item cannot be picked any more', async () => {
    const id = await examined();
    const admin = await staffLogin(t, ADMIN);
    await admin.patch('/staff/care-items/EYELID_WIPES').send({ active: false }).expect(200);
    const ayesha = await staffLogin(t, AYESHA);
    const res = await ayesha.put(plan(id)).send({ items: [WIPES] }).expect(400);
    expect(res.body.reasons[0].message).toContain('EYELID_WIPES');
  });

  it("CP8. saving copies each item's name and directions; a later edit of the list never changes the plan", async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    const saved = await ayesha.put(plan(id)).send({ items: [DROPS, WIPES] }).expect(200);
    expect(saved.body).toMatchObject({ status: 'DRAFT', version: 1 });
    expect(saved.body.items).toEqual([
      { position: 1, itemCode: 'LUBRICATING_DROPS_PF', name: 'Lubricating eye drops, preservative-free', directions: DROPS.directions },
      {
        position: 2,
        itemCode: 'EYELID_WIPES',
        name: 'Eyelid cleansing wipes',
        directions: 'Gently wipe along the closed lids and lash line, morning and evening. Use a fresh wipe for each eye.',
      },
    ]);

    const admin = await staffLogin(t, ADMIN);
    await admin.patch('/staff/care-items/EYELID_WIPES').send({ name: 'Lid wipes (new name)', defaultDirections: 'Changed.' }).expect(200);
    const again = await ayesha.get(plan(id)).expect(200);
    expect(again.body.plan.items[1]).toMatchObject({ name: 'Eyelid cleansing wipes', directions: saved.body.items[1].directions });
  });

  it('CP9. saving again replaces the items, in the new order', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS, WIPES] }).expect(200);
    const res = await ayesha.put(plan(id)).send({ items: [MASK, DROPS] }).expect(200);
    expect(res.body.items.map((i: { itemCode: string }) => i.itemCode)).toEqual(['WARM_COMPRESS_MASK', 'LUBRICATING_DROPS_PF']);
  });
});

describe('send and correct', () => {
  it('CP10. sending makes it SENT; a sent plan is no longer saved as a draft', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(404); // nothing saved yet
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    const sent = await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    expect(sent.body).toMatchObject({ status: 'SENT', version: 1, sentAt: local('09:20').toISOString() });

    const res = await ayesha.put(plan(id)).send({ items: [WIPES] }).expect(409);
    expect(res.body.error).toBe('ALREADY_SENT');
  });

  it('CP11. "send again" sends the same version again', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    t.clock.advanceMinutes(30);
    const again = await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    expect(again.body).toMatchObject({ status: 'SENT', version: 1, sentAt: local('09:50').toISOString(), firstSentAt: local('09:20').toISOString() });
    const row = await t.prisma.carePlan.findFirstOrThrow({ where: { appointmentId: id } });
    expect(row.sendCount).toBe(2);
  });

  it('CP12. a correction raises the version and replaces the items', async () => {
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post(`${plan(id)}/correct`).send({ items: [DROPS] }).expect(409); // nothing sent yet
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    const corrected = await ayesha.post(`${plan(id)}/correct`).send({ items: [DROPS, MASK] }).expect(200);
    expect(corrected.body).toMatchObject({ status: 'SENT', version: 2 });
    expect(corrected.body.items).toHaveLength(2);
  });

  it('CP13. corrections close with the outcome edit window, counted from the first send', async () => {
    const id = await examined();
    let ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);

    t.clock.advanceMinutes(70 * 60); // 70 h: inside the 72 h window
    ayesha = await staffLogin(t, AYESHA); // a staff login lasts a working day, not three
    await ayesha.post(`${plan(id)}/correct`).send({ items: [WIPES] }).expect(200);
    // "Send again" doesn't move the window either.
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);

    t.clock.advanceMinutes(3 * 60); // 73 h after the first send
    const res = await ayesha.post(`${plan(id)}/correct`).send({ items: [MASK] }).expect(409);
    expect(res.body.error).toBe('EDIT_WINDOW_CLOSED');
    const read = await ayesha.get(plan(id)).expect(200);
    expect(read.body).toMatchObject({ editable: false, editableUntil: new Date(local('09:20').getTime() + 72 * 3_600_000).toISOString() });
  });

  it('CP14. a patient with no date of birth on file cannot be sent one: the link asks for it', async () => {
    const id = await examined();
    await t.prisma.patient.update({ where: { email: 'test.two@example.com' }, data: { dateOfBirth: null } });
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    const res = await ayesha.post(`${plan(id)}/send`).send({}).expect(409);
    expect(res.body.error).toBe('DOB_MISSING');
  });
});

describe('status only, for everyone else', () => {
  it('CP15. the front desk, an admin and another doctor see status, never contents', async () => {
    const id = await examined();
    const reception = await staffLogin(t, RECEPTION);
    expect((await reception.get(`${plan(id)}/status`).expect(200)).body).toEqual({ status: 'NONE' });

    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS] }).expect(200);
    expect((await reception.get(`${plan(id)}/status`).expect(200)).body.status).toBe('DRAFT');
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);

    for (const email of [RECEPTION, ADMIN, BILAL]) {
      const staff = await staffLogin(t, email);
      const res = await staff.get(`${plan(id)}/status`).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['firstOpenedAt', 'locked', 'sentAt', 'status', 'version']);
      expect(res.body).toMatchObject({ status: 'SENT', locked: false, firstOpenedAt: null });
      expect(JSON.stringify(res.body)).not.toMatch(/drop|directions/i);
    }
  });
});

describe('the audit log', () => {
  it('CP16. says a plan was saved, sent and corrected, and never which items or what directions', async () => {
    const mark = await auditMark();
    const id = await examined();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.put(plan(id)).send({ items: [DROPS, WIPES] }).expect(200);
    await ayesha.post(`${plan(id)}/send`).send({}).expect(200);
    await ayesha.post(`${plan(id)}/correct`).send({ items: [MASK] }).expect(200);

    const events = await t.prisma.auditEvent.findMany({ where: { seq: { gt: mark }, action: { startsWith: 'CARE_PLAN' } }, orderBy: { seq: 'asc' } });
    expect(events.map((e) => e.action)).toEqual(['CARE_PLAN_SAVED', 'CARE_PLAN_SENT', 'CARE_PLAN_CORRECTED']);
    expect(events[0].after).toEqual({ status: 'DRAFT', version: 1, itemCount: 2, sendCount: 0, opened: false, locked: false });
    expect(events[2].after).toMatchObject({ status: 'SENT', version: 2, itemCount: 1 });

    // Every entry this whole flow wrote (logins and outcome included), with BigInt seq as text.
    const everything = JSON.stringify(await t.prisma.auditEvent.findMany({ where: { seq: { gt: mark } } }), (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    const items = await t.prisma.careItem.findMany();
    for (const text of [DROPS.directions, MASK.directions, ...items.flatMap((i) => [i.name, i.defaultDirections, i.code])]) {
      expect(everything).not.toContain(text);
    }
  });

  it('CP17. an audit entry holding directions or a token is refused outright', async () => {
    const audit = t.app.get((await import('../src/audit/audit.service.js')).AuditService);
    await expect(audit.record({ actor: { type: 'SYSTEM' }, action: 'TEST', details: { directions: 'secret' } })).rejects.toThrow(/directions/);
    await expect(audit.record({ actor: { type: 'SYSTEM' }, action: 'TEST', after: { items: [{ directions: 'x' }] } })).rejects.toThrow(/directions/);
    await expect(audit.record({ actor: { type: 'SYSTEM' }, action: 'TEST', details: { token: 'abc' } })).rejects.toThrow(/token/);
  });
});

describe("the clinic's list of care items", () => {
  it('CP18. doctors see the active items and the quick starts; front desk sees neither', async () => {
    const ayesha = await staffLogin(t, AYESHA);
    const res = await ayesha.get('/staff/care-items').expect(200);
    expect(res.body.items).toHaveLength(8);
    expect(res.body.items.every((i: { active: boolean }) => i.active)).toBe(true);
    // Every quick start refers to real items, all of them still offered.
    const codes = new Set(res.body.items.map((i: { code: string }) => i.code));
    for (const q of QUICK_STARTS) for (const c of q.itemCodes) expect(codes).toContain(c);
    expect(res.body.quickStarts.map((q: { name: string }) => q.name)).toEqual(['Dry eye care', 'New contact lenses']);

    const reception = await staffLogin(t, RECEPTION);
    await reception.get('/staff/care-items').expect(403);
  });

  it('CP19. only an admin adds, changes or retires items; a retired one leaves the quick starts', async () => {
    const mark = await auditMark();
    const ayesha = await staffLogin(t, AYESHA);
    await ayesha.post('/staff/care-items').send({ code: 'NEW_ITEM', name: 'x', kind: 'OTHER', defaultDirections: 'y' }).expect(403);
    await ayesha.patch('/staff/care-items/EYELID_WIPES').send({ active: false }).expect(403);

    const admin = await staffLogin(t, ADMIN);
    const created = await admin
      .post('/staff/care-items')
      .send({ code: 'EYE_SHIELD', name: 'Protective eye shield, for sleeping', kind: 'OTHER', defaultDirections: 'Wear it over the eye at night.' })
      .expect(201);
    expect(created.body).toMatchObject({ code: 'EYE_SHIELD', active: true });
    expect((await admin.post('/staff/care-items').send({ ...created.body, active: undefined }).expect(409)).body.error).toBe('CODE_TAKEN');
    await admin.post('/staff/care-items').send({ code: 'X', name: 'x', kind: 'PRESCRIPTION', defaultDirections: 'y' }).expect(400);

    await admin.patch('/staff/care-items/WARM_COMPRESS_MASK').send({ active: false }).expect(200);
    const all = await admin.get('/staff/care-items').expect(200);
    expect(all.body.items).toHaveLength(9); // the admin also sees the retired one
    const dryEye = all.body.quickStarts.find((q: { key: string }) => q.key === 'DRY_EYE');
    expect(dryEye.itemCodes).not.toContain('WARM_COMPRESS_MASK');

    const doctorView = await ayesha.get('/staff/care-items').expect(200);
    expect(doctorView.body.items.map((i: { code: string }) => i.code)).not.toContain('WARM_COMPRESS_MASK');

    const logged = await t.prisma.auditEvent.findMany({ where: { seq: { gt: mark }, action: { startsWith: 'CARE_ITEM' } } });
    expect(logged.map((e) => e.action).sort()).toEqual(['CARE_ITEM_CREATED', 'CARE_ITEM_UPDATED']);
    expect(JSON.stringify(logged.map((e) => [e.details, e.before, e.after]))).not.toContain('Wear it over the eye');
  });
});

describe('clinic phone numbers', () => {
  it('CP20. the admin sets the numbers shown on care plans', async () => {
    const admin = await staffLogin(t, ADMIN);
    const before = await admin.get('/staff/settings').expect(200);
    expect(before.body).toMatchObject({ clinicPhone: '+92 51 0000 100', emergencyPhone: '+92 51 0000 199' });
    await admin.patch('/staff/settings').send({ clinicPhone: '+92 51 0000 222' }).expect(200);
    await admin.patch('/staff/settings').send({ emergencyPhone: 'call us' }).expect(400);
    expect((await admin.get('/staff/settings').expect(200)).body.clinicPhone).toBe('+92 51 0000 222');
  });
});
