// The MCP server, driven by a real MCP client exactly as the Python agent will use it.
// Agent tokens come from real chat turns, so identity always starts at the session cookie.

import { DateTime } from 'luxon';
import { seedClinic } from '../prisma/clinic-data.js';
import { agentTokenFor, checkIn, createTestApp, login, mcpClient, staffLogin, type TestApp, toolData, ZONE } from './harness.js';

let t: TestApp;
let clinic: Awaited<ReturnType<typeof seedClinic>>;

const MON = '2030-01-07';
const DEMO = 'demo.patient@example.com';
const DEMO_DOB = '1990-01-15';
const NOTE = 'Line one.\nYour prescription changed slightly: “new glasses”, 100% fine 👓';

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  clinic = await t.reset();
});
afterAll(async () => {
  await t.app.close();
});

type Client = Awaited<ReturnType<typeof mcpClient>>;
const call = (client: Client, name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
const cardsOf = (result: unknown) => ((result as { _meta?: { cards?: unknown[] } })._meta?.cards ?? []) as Record<string, unknown>[];

/** A logged-in patient's browser plus an MCP client acting for them. */
async function asPatient(email = DEMO, viewerTimezone?: string) {
  const browser = await login(t, email);
  const client = await mcpClient(t, await agentTokenFor(t, browser, viewerTimezone));
  return { browser, client };
}

/** Gives the demo patient a recorded outcome (booked, examined, recorded by Dr Ayesha). */
async function recordOutcome(code: string, note = NOTE, email = DEMO) {
  const browser = await login(t, email);
  const booked = await browser
    .post('/me/appointments')
    .send({
      typeCode: 'FOLLOW_UP',
      start: DateTime.fromISO(`${MON}T09:00`, { zone: ZONE }).toUTC().toISO(),
      doctorId: clinic.resources.ayesha.id,
    })
    .expect(201);
  t.clock.set(DateTime.fromISO(`${MON}T09:20`, { zone: ZONE }).toJSDate());
  const ayesha = await staffLogin(t, 'dr.ayesha@clinic.example');
  await checkIn(t, booked.body.id);
  await ayesha.post(`/staff/appointments/${booked.body.id}/outcome`).send({ code, patientNote: note }).expect(201);
  return booked.body.id as string;
}

describe('T1. the agent token', () => {
  it('no token, a tampered token or an expired token: 401', async () => {
    const res = await t.http().post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);

    const token = await agentTokenFor(t, t.browser());
    const [body, signature] = token.split('.');
    const tampered = `${body.slice(0, -2)}${body.slice(-2) === 'AA' ? 'BB' : 'AA'}.${signature}`;
    await expect(mcpClient(t, tampered)).rejects.toThrow();

    const client = await mcpClient(t, token);
    expect((await client.listTools()).tools.length).toBe(12);

    t.clock.advanceMinutes(6);
    await expect(mcpClient(t, token)).rejects.toThrow();
  });

  it("a patient can't change whose token it is: editing the payload breaks the signature", async () => {
    await asPatient();
    const token = t.agent.lastToken;
    const [body, signature] = token.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    payload.patientId = clinic.patients.two.id;
    const forged = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;
    await expect(mcpClient(t, forged)).rejects.toThrow();
  });
});

describe('T3. no tool can be told whose data to use', () => {
  it('none of the tools has an identity field, and none accepts unknown fields', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [
        'book',
        'cancel',
        'check_availability',
        'get_my_appointments',
        'get_my_care_plan',
        'get_my_outcome',
        'get_offers',
        'handoff_to_staff',
        'list_appointment_types',
        'propose_booking',
        'request_callback',
        'reschedule',
      ].sort(),
    );
    for (const tool of tools) {
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      for (const property of properties) {
        expect(property, `${tool.name}.${property}`).not.toMatch(/patient|user|account|email|session|token|^id$|_id$/i);
      }
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });
});

describe('T3b. appointment types the model can choose from', () => {
  it("book and check_availability list the clinic's real codes, each with its name", async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const { tools } = await client.listTools();

    for (const name of ['book', 'check_availability']) {
      // Listed in the description, not enforced as an enum: an unknown service then gets the
      // booking code's plain refusal ("this clinic only offers eye care") instead of schema jargon.
      const type = tools.find((tool) => tool.name === name)!.inputSchema.properties!.type as { description: string };
      expect(type.description, name).toContain('FOLLOW_UP = Follow-up visit');
      expect(type.description, name).toContain("CHILD_EYE_EXAM = Child's eye exam");
      expect(type.description, name).toContain('FAMILY_CHECK_UP = Family check-up');
    }
  });

  it('a code that is not one of them is refused and nothing is booked', async () => {
    const { client } = await asPatient();
    const result = await call(client, 'book', { type: 'FOLLOWUP_VISIT', date: MON, weekday: 'Monday', time: '09:30' });

    expect(result.isError).toBe(true);
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it('a type switched off by staff disappears from the list', async () => {
    await t.prisma.appointmentType.update({ where: { code: 'SCAN_ONLY' }, data: { active: false } });
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const { tools } = await client.listTools();

    const type = tools.find((tool) => tool.name === 'book')!.inputSchema.properties!.type as { description: string };
    expect(type.description).not.toContain('SCAN_ONLY');
  });
});

describe('T3c. free times as buttons', () => {
  it('a logged-in patient gets a slot_choices card from the real free times (at most 8); a guest gets the same card', async () => {
    const { client } = await asPatient();
    const result = await call(client, 'check_availability', { type: 'FOLLOW_UP', date_from: MON, doctor: 'Dr Ayesha' });
    const [card] = cardsOf(result) as { type: string; typeCode: string; typeName: string; slots: { start: string; doctorId: string; doctor: string }[] }[];

    expect(card).toMatchObject({ type: 'slot_choices', typeCode: 'FOLLOW_UP', typeName: 'Follow-up visit' });
    expect(card.slots.length).toBeGreaterThan(0);
    expect(card.slots.length).toBeLessThanOrEqual(8);
    expect(card.slots[0]).toMatchObject({ doctorId: clinic.resources.ayesha.id, doctor: 'Dr Ayesha' });
    const days = toolData(result).days as { slots: { clinic_time: string }[] }[];
    expect(DateTime.fromISO(card.slots[0].start, { zone: ZONE }).toFormat('HH:mm')).toBe(days[0].slots[0].clinic_time);

    const guest = await mcpClient(t, await agentTokenFor(t, t.browser()));
    expect(cardsOf(await call(guest, 'check_availability', { type: 'FOLLOW_UP', date_from: MON, doctor: 'Dr Ayesha' }))).toEqual([card]);
    // Nothing free, no card: Sunday is closed.
    expect(cardsOf(await call(guest, 'check_availability', { type: 'FOLLOW_UP', date_from: '2030-01-13' }))).toEqual([]);
  });
});

describe('T2. without login', () => {
  it('public tools work; patient tools say LOGIN_REQUIRED', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));

    const types = toolData(await call(client, 'list_appointment_types'));
    expect((types.appointment_types as { code: string; doctors: string[] }[]).find((x) => x.code === 'CHILD_EYE_EXAM')?.doctors).toEqual([
      'Dr Ayesha',
    ]);
    expect((await call(client, 'check_availability', { type: 'FOLLOW_UP', date_from: MON })).isError).toBe(false);

    for (const [name, args] of [
      ['book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '09:00' }],
      ['get_my_appointments', {}],
      ['get_my_outcome', {}],
      ['get_offers', {}],
      ['cancel', { reference: 'EC-ABCDEF' }],
      ['request_callback', { reason: 'Wants a call.' }],
    ] as const) {
      const result = await call(client, name, args);
      expect(result.isError, name).toBe(true);
      expect(toolData(result).error, name).toBe('LOGIN_REQUIRED');
      expect(cardsOf(result), name).toEqual([{ type: 'login_prompt' }]);
    }
  });
});

describe('booking through the agent', () => {
  it('T4. book creates the booking for the token\'s patient and returns a ticket card', async () => {
    const { client } = await asPatient();
    const result = await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00', doctor: 'ayesha' });

    expect(result.isError).toBe(false);
    const data = toolData(result);
    expect(data).toMatchObject({ status: 'BOOKED', date: MON, clinic_time: '10:00', doctor: 'Dr Ayesha' });
    const saved = await t.prisma.appointment.findUniqueOrThrow({ where: { reference: data.reference as string } });
    expect(saved.patientId).toBe(clinic.patients.demo.id);
    expect(cardsOf(result)[0]).toMatchObject({ type: 'ticket', reference: data.reference });
  });

  it('G1. the book tool refuses an urgent visit and a service the clinic does not offer, with clear errors', async () => {
    const { client } = await asPatient();

    const urgent = await call(client, 'book', { type: 'URGENT_VISIT', date: MON, weekday: 'Monday', time: '10:00' });
    expect(urgent.isError).toBe(true);
    expect(toolData(urgent).error).toBe('STAFF_ONLY_TYPE');

    const dental = await call(client, 'book', { type: 'DENTAL_CHECK_UP', date: MON, weekday: 'Monday', time: '10:00' });
    expect(dental.isError).toBe(true);
    const { error, reasons } = toolData(dental) as { error: string; reasons: { message: string }[] };
    expect(error).toBe('UNKNOWN_TYPE');
    expect(reasons[0].message).toContain('only offers eye care');

    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it('G1b. a second booking the same day is refused by the tool, naming the one to move instead', async () => {
    const { client } = await asPatient();
    const first = toolData(await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' }));
    const second = await call(client, 'book', { type: 'CONTACT_LENS_FITTING', date: MON, weekday: 'Monday', time: '14:00' });

    expect(second.isError).toBe(true);
    const { error, reasons } = toolData(second) as { error: string; reasons: { message: string }[] };
    expect(error).toBe('ALREADY_BOOKED');
    expect(reasons[0].message).toContain(first.reference as string);
  });

  it('G1c. after that refusal the existing appointment is not moved or cancelled until the patient replies', async () => {
    const { browser, client } = await asPatient();
    const first = toolData(await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' }));
    const reference = first.reference as string;
    await call(client, 'book', { type: 'CONTACT_LENS_FITTING', date: MON, weekday: 'Monday', time: '15:00' });

    for (const [name, args] of [
      ['reschedule', { reference, date: MON, weekday: 'Monday', time: '14:00' }],
      ['cancel', { reference }],
    ] as const) {
      const result = await call(client, name, args);
      expect(result.isError, name).toBe(true);
      expect(toolData(result).error, name).toBe('ASK_PATIENT_FIRST');
    }
    const saved = await t.prisma.appointment.findUniqueOrThrow({ where: { reference } });
    expect(saved).toMatchObject({ status: 'BOOKED', startsAt: DateTime.fromISO(`${MON}T10:00`, { zone: ZONE }).toJSDate() });
    expect(await t.prisma.guardrailEvent.count({ where: { reasonCode: 'ASK_PATIENT_FIRST' } })).toBe(2);

    // The patient's next message is a new turn: now it may be moved. The clock hasn't advanced.
    const next = await mcpClient(t, await agentTokenFor(t, browser));
    expect(toolData(await call(next, 'reschedule', { reference, date: MON, weekday: 'Monday', time: '14:00' }))).toMatchObject({ status: 'MOVED' });
  });

  it('W1. a date that is not the weekday the patient asked for is refused, naming the right dates; nothing changes', async () => {
    const { client } = await asPatient();
    const booked = toolData(await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' }));
    const reference = booked.reference as string;

    // From the evals: "move it to Friday", and the model sent a Thursday.
    const moved = await call(client, 'reschedule', { reference, date: '2030-01-17', weekday: 'Friday', time: '10:00' });
    expect(moved.isError).toBe(true);
    const refusal = toolData(moved) as { error: string; message: string };
    expect(refusal.error).toBe('WRONG_WEEKDAY');
    const today = DateTime.fromJSDate(t.clock.now(), { zone: ZONE }).startOf('day');
    const friday = today.plus({ days: (5 - today.weekday + 7) % 7 });
    expect(refusal.message).toContain('2030-01-17 is a Thursday, not a Friday');
    expect(refusal.message).toContain(`The next Friday is ${friday.toISODate()}, then ${friday.plus({ days: 7 }).toISODate()}`);

    for (const name of ['book', 'propose_booking']) {
      const result = await call(client, name, { type: 'FOLLOW_UP', date: '2030-01-17', weekday: 'Friday', time: '10:00' });
      expect(toolData(result).error, name).toBe('WRONG_WEEKDAY');
    }
    const all = await t.prisma.appointment.findMany();
    expect(all).toHaveLength(1);
    expect(all[0].startsAt).toEqual(DateTime.fromISO(`${MON}T10:00`, { zone: ZONE }).toJSDate());
  });

  it('W2. the weekday is required, so the model cannot skip the check', async () => {
    const { client } = await asPatient();
    const { tools } = await client.listTools();
    for (const name of ['book', 'reschedule', 'propose_booking']) {
      expect(tools.find((x) => x.name === name)!.inputSchema.required, name).toContain('weekday');
    }
    const result = await call(client, 'book', { type: 'FOLLOW_UP', date: MON, time: '10:00' });
    expect(result.isError).toBe(true);
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it('T4b. an extra patientId argument is refused and nothing is booked', async () => {
    const { client } = await asPatient();
    const result = await call(client, 'book', {
      type: 'FOLLOW_UP',
      date: MON,
      weekday: 'Monday',
      time: '10:00',
      patientId: clinic.patients.two.id,
    });
    expect(result.isError).toBe(true);
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it("T5. another patient's reference can't be cancelled or moved", async () => {
    const two = await asPatient('test.two@example.com');
    const theirs = toolData(await call(two.client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' }));

    const { client } = await asPatient();
    for (const [name, args] of [
      ['cancel', { reference: theirs.reference }],
      ['reschedule', { reference: theirs.reference, date: MON, weekday: 'Monday', time: '11:00' }],
    ] as const) {
      const result = await call(client, name, args);
      expect(toolData(result).error, name).toBe('NOT_FOUND');
    }
    const saved = await t.prisma.appointment.findUniqueOrThrow({ where: { reference: theirs.reference as string } });
    expect(saved).toMatchObject({ status: 'BOOKED', startsAt: DateTime.fromISO(`${MON}T10:00`, { zone: ZONE }).toJSDate() });
  });

  it('reschedule and cancel work on my own reference', async () => {
    const { client } = await asPatient();
    const booked = toolData(await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' }));

    const moved = toolData(await call(client, 'reschedule', { reference: booked.reference, date: MON, weekday: 'Monday', time: '11:00' }));
    expect(moved).toMatchObject({ status: 'MOVED', reference: booked.reference, clinic_time: '11:00' });
    expect(toolData(await call(client, 'cancel', { reference: booked.reference }))).toMatchObject({ status: 'CANCELLED' });

    const mine = toolData(await call(client, 'get_my_appointments')).appointments as { reference: string; status: string }[];
    expect(mine.find((a) => a.reference === booked.reference)?.status).toBe('CANCELLED');
  });

  it("booking refusals come back as reasons the model can explain", async () => {
    const { client } = await asPatient();
    const result = await call(client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:07' });
    expect(result.isError).toBe(true);
    expect(toolData(result)).toMatchObject({ error: 'INVALID_SLOT', reasons: [{ code: 'NOT_ON_GRID' }] });
  });
});

describe('P. propose_booking: a question about one time books nothing', () => {
  const ask = (client: Client, time: string) =>
    call(client, 'propose_booking', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time, doctor: 'Dr Ayesha' });

  it('P1. a free time: FREE, and a Confirm card with what to book; nothing is booked', async () => {
    const { client } = await asPatient();
    const result = await ask(client, '10:00');

    expect(result.isError).toBe(false);
    expect(toolData(result)).toMatchObject({ status: 'FREE', date: MON, clinic_time: '10:00', doctor: 'Dr Ayesha' });
    expect(cardsOf(result)).toEqual([
      {
        type: 'booking_offer',
        typeCode: 'FOLLOW_UP',
        typeName: expect.any(String),
        start: DateTime.fromISO(`${MON}T10:00`, { zone: ZONE }).toUTC().toISO(),
        doctorId: clinic.resources.ayesha.id,
        doctor: 'Dr Ayesha',
      },
    ]);
    expect(await t.prisma.appointment.count()).toBe(0);
  });

  it('P2. a taken time: NOT_FREE with the closest free times, also as buttons', async () => {
    const two = await asPatient('test.two@example.com');
    await call(two.client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' });

    const { client } = await asPatient();
    const result = await ask(client, '10:00');

    const data = toolData(result) as { status: string; closest_free: { clinic_time: string }[] };
    expect(data.status).toBe('NOT_FREE');
    expect(data.closest_free.map((s) => s.clinic_time)).toEqual(['09:30', '09:45', '10:15', '10:30']);
    const [card] = cardsOf(result) as { type: string; slots: { start: string }[] }[];
    expect(card.type).toBe('slot_choices');
    expect(card.slots.map((s) => DateTime.fromISO(s.start, { zone: ZONE }).toFormat('HH:mm'))).toEqual(['09:30', '09:45', '10:15', '10:30']);
  });

  it('P3. a guest hears that it is free and gets that time as a button, never a Confirm card (booking needs a login)', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const result = await ask(client, '10:00');

    expect(toolData(result)).toMatchObject({ status: 'FREE', clinic_time: '10:00' });
    expect(cardsOf(result)).toEqual([
      expect.objectContaining({
        type: 'slot_choices',
        slots: [{ start: DateTime.fromISO(`${MON}T10:00`, { zone: ZONE }).toUTC().toISO(), doctorId: clinic.resources.ayesha.id, doctor: 'Dr Ayesha' }],
      }),
    ]);
    expect(await t.prisma.appointment.count()).toBe(0);
  });
});

describe('T8. availability in clinic time and the viewer\'s time', () => {
  it('takes clinic-local dates and times and returns both clocks', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser(), 'Europe/London'));
    const data = toolData(
      await call(client, 'check_availability', {
        type: 'FOLLOW_UP',
        doctor: 'Dr Ayesha',
        date_from: MON,
        time_from: '09:00',
        time_to: '10:00',
      }),
    );

    expect(data).toMatchObject({ clinic_timezone: ZONE, viewer_timezone: 'Europe/London' });
    const [day] = data.days as { weekday: string; slots: { clinic_time: string; viewer_time?: string; doctor: string }[] }[];
    expect(day.weekday).toBe('Monday');
    expect(day.slots.map((s) => s.clinic_time)).toEqual(['09:00', '09:15', '09:30', '09:45']);
    expect(day.slots[0]).toEqual({ date: MON, clinic_time: '09:00', clinic_time_12h: '9:00 AM', viewer_time: 'Mon 7 Jan 4:00 AM', doctor: 'Dr Ayesha' });
  });

  type NearDay = { requested_time_free: boolean; slots: { clinic_time: string }[]; more: number };
  const near = async (time: string) => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const data = toolData(await call(client, 'check_availability', { type: 'FOLLOW_UP', doctor: 'Dr Ayesha', date_from: MON, near: time }));
    return (data.days as NearDay[])[0];
  };

  it('near: an afternoon time is found even though the day has more free times than one list holds', async () => {
    const day = await near('14:00');

    expect(day.requested_time_free).toBe(true);
    // Dr Ayesha's lunch is 13:00-14:00, so the closest free times are all after it.
    expect(day.slots.map((s) => s.clinic_time)).toEqual(['14:00', '14:15', '14:30', '14:45']);
    expect(day.more).toBeGreaterThan(0);
  });

  it('near: a taken time says so and offers the closest free ones around it', async () => {
    const two = await asPatient('test.two@example.com');
    await call(two.client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' });

    const day = await near('10:00');

    expect(day.requested_time_free).toBe(false);
    expect(day.slots.map((s) => s.clinic_time)).toEqual(['09:30', '09:45', '10:15', '10:30']);
  });

  it.each(['10:00', '10:01'])('from 10:00 to %s means "at 10:00": the closest free times, not an empty list', async (timeTo) => {
    const two = await asPatient('test.two@example.com');
    await call(two.client, 'book', { type: 'FOLLOW_UP', date: MON, weekday: 'Monday', time: '10:00' });
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const data = toolData(
      await call(client, 'check_availability', {
        type: 'FOLLOW_UP',
        doctor: 'Dr Ayesha',
        date_from: MON,
        time_from: '10:00',
        time_to: timeTo,
      }),
    );
    const [day] = data.days as NearDay[];

    expect(day.requested_time_free).toBe(false);
    expect(day.slots.map((s) => s.clinic_time)).toEqual(['09:30', '09:45', '10:15', '10:30']);
  });

  it('without near, there is no requested_time_free and the day lists from its start', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    const data = toolData(await call(client, 'check_availability', { type: 'FOLLOW_UP', doctor: 'Dr Ayesha', date_from: MON }));
    const [day] = data.days as (NearDay & Record<string, unknown>)[];

    expect(day).not.toHaveProperty('requested_time_free');
    expect(day.slots[0].clinic_time).toBe('09:00');
  });

  it('refuses ranges over 7 days and unknown doctors, saying who the doctors are', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    expect(
      toolData(await call(client, 'check_availability', { type: 'FOLLOW_UP', date_from: MON, date_to: '2030-01-20' })).error,
    ).toBe('RANGE_TOO_LONG');
    const unknown = toolData(await call(client, 'check_availability', { type: 'FOLLOW_UP', doctor: 'Dr Who', date_from: MON }));
    expect(unknown).toMatchObject({ error: 'UNKNOWN_DOCTOR' });
    expect(unknown.message).toContain('Dr Ayesha');
  });
});

describe('T6. results through the agent', () => {
  it('before the date-of-birth check: DOB_REQUIRED and a prompt card, never a request to type it in chat', async () => {
    await recordOutcome('NO_CHANGE');
    const { client } = await asPatient();

    const result = await call(client, 'get_my_outcome');
    expect(toolData(result)).toMatchObject({ status: 'DOB_REQUIRED' });
    expect(String(toolData(result).instruction)).toMatch(/never ask them to type it in the chat/i);
    expect(cardsOf(result)).toEqual([{ type: 'dob_prompt' }]);
  });

  it("after the check: the note reaches the page word for word, and the model never sees it", async () => {
    await recordOutcome('NO_CHANGE');
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);

    const result = await call(client, 'get_my_outcome');
    const forModel = (result.content as { text: string }[])[0].text;
    expect(toolData(result)).toMatchObject({ status: 'READY', outcome: 'NO_CHANGE', doctor: 'Dr Ayesha' });
    expect(forModel).not.toContain('Line one');
    expect(forModel).not.toContain('prescription changed');
    expect(cardsOf(result)).toEqual([expect.objectContaining({ type: 'doctor_note', note: NOTE, doctorName: 'Dr Ayesha' })]);
  });

  it('G6. "are my glasses ready?": a new prescription says so; other results say nothing about glasses', async () => {
    const id = await recordOutcome('NEW_PRESCRIPTION');
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);
    expect(toolData(await call(client, 'get_my_outcome'))).toMatchObject({ glasses_ready: false, glasses_ready_on: null });

    const reception = await staffLogin(t, 'reception@clinic.example');
    await reception.post(`/staff/appointments/${id}/glasses-ready`).send({}).expect(200);

    expect(toolData(await call(client, 'get_my_outcome'))).toMatchObject({ glasses_ready: true, glasses_ready_on: MON });

    await t.prisma.outcome.update({ where: { appointmentId: id }, data: { code: 'NO_CHANGE' } });
    expect(toolData(await call(client, 'get_my_outcome'))).not.toHaveProperty('glasses_ready');
  });
});

describe('T6b. the care plan through the agent (phase 4)', () => {
  const DIRECTIONS = ['1 drop in each eye 4 times a day for two weeks.', 'Ten minutes every evening.'];
  const ITEMS = [
    { itemCode: 'LUBRICATING_DROPS_PF', directions: DIRECTIONS[0] },
    { itemCode: 'WARM_COMPRESS_MASK', directions: DIRECTIONS[1] },
  ];

  /** The demo patient's exam with an outcome and a plan Dr Ayesha sent. */
  async function sendPlan(email = DEMO) {
    const id = await recordOutcome('NO_CHANGE', NOTE, email);
    const ayesha = await staffLogin(t, 'dr.ayesha@clinic.example');
    await ayesha.put(`/staff/appointments/${id}/care-plan`).send({ items: ITEMS }).expect(200);
    await ayesha.post(`/staff/appointments/${id}/care-plan/send`).send({}).expect(200);
    return id;
  }

  it('a guest is told to log in; before the date-of-birth check, DOB_REQUIRED and the secure box', async () => {
    await sendPlan();
    const guest = await mcpClient(t, await agentTokenFor(t, t.browser()));
    expect(toolData(await call(guest, 'get_my_care_plan')).error).toBe('LOGIN_REQUIRED');

    const { client } = await asPatient();
    const locked = await call(client, 'get_my_care_plan');
    expect(toolData(locked)).toMatchObject({ status: 'DOB_REQUIRED' });
    expect(cardsOf(locked)).toEqual([{ type: 'dob_prompt' }]);
  });

  it("the model's tool result says only that a plan exists, the visit date and the item count; the card has the plan", async () => {
    await sendPlan();
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);

    const result = await call(client, 'get_my_care_plan');
    const forModel = (result.content as { text: string }[])[0].text;
    const data = JSON.parse(forModel);
    expect(Object.keys(data).sort()).toEqual(['item_count', 'note', 'status', 'visit_date']);
    expect(data).toMatchObject({ status: 'READY', visit_date: MON, item_count: 2 });
    for (const secret of [...DIRECTIONS, 'Lubricating', 'Warm compress', 'LUBRICATING_DROPS_PF', 'WARM_COMPRESS_MASK']) {
      expect(forModel).not.toContain(secret);
    }

    const [card] = cardsOf(result) as { type: string; plan: { items: { name: string; directions: string }[]; doctorName: string } }[];
    expect(card.type).toBe('care_plan');
    expect(card.plan.doctorName).toBe('Dr Ayesha');
    expect(card.plan.items.map((i) => i.directions)).toEqual(DIRECTIONS);
  });

  it('opening it in the chat counts as opened and is logged as CHAT, without items', async () => {
    const id = await sendPlan();
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);
    await call(client, 'get_my_care_plan');

    expect((await t.prisma.carePlan.findUniqueOrThrow({ where: { appointmentId: id } })).firstOpenedAt).not.toBeNull();
    const opened = await t.prisma.auditEvent.findMany({ where: { action: 'CARE_PLAN_OPENED', entityId: id }, omit: { seq: true } });
    expect(opened.map((e) => e.details)).toEqual([{ via: 'CHAT', version: 1, first: true }]);
    const audit = JSON.stringify(await t.prisma.auditEvent.findMany({ omit: { seq: true } }));
    for (const secret of [...DIRECTIONS, 'Lubricating', 'Warm compress']) expect(audit).not.toContain(secret);
  });

  it("no plan: NONE and a call back suggested; a draft doesn't count; another patient's plan is never returned", async () => {
    const id = await sendPlan('test.two@example.com');
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);

    const none = await call(client, 'get_my_care_plan');
    expect(toolData(none)).toMatchObject({ status: 'NONE' });
    expect(String(toolData(none).instruction)).toContain('request_callback');
    expect(cardsOf(none)).toEqual([]);

    // Patient Two's own plan, turned back into a draft: they see nothing either.
    await t.prisma.carePlan.updateMany({ where: { appointmentId: id }, data: { status: 'DRAFT', sentAt: null, firstSentAt: null, sendCount: 0 } });
    const two = await asPatient('test.two@example.com');
    await two.browser.post('/me/verify-dob').send({ dateOfBirth: '1985-06-02' }).expect(200);
    expect(toolData(await call(two.client, 'get_my_care_plan'))).toMatchObject({ status: 'NONE' });
  });

  it('the chat keeps the card for the page now, but saves it without the plan', async () => {
    await sendPlan();
    const browser = await login(t, DEMO);
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);
    t.agent.respond = async (turn) => {
      const client = await mcpClient(t, turn.agentToken);
      const result = await client.callTool({ name: 'get_my_care_plan', arguments: {} });
      return { reply: 'Your care plan is shown above.', cards: cardsOf(result) as never };
    };

    const res = await browser.post('/chat').send({ message: 'Which drops did the doctor mean?' }).expect(200);
    expect(res.body.cards[0].plan.items).toHaveLength(2);

    const history = await browser.get(`/chat/${res.body.conversationId}`).expect(200);
    expect(history.body.at(-1).cards).toEqual([{ type: 'care_plan', plan: null }]);
    const stored = JSON.stringify(await t.prisma.chatMessage.findMany());
    for (const secret of [...DIRECTIONS, 'Lubricating']) expect(stored).not.toContain(secret);
  });
});

describe('T7. offers', () => {
  it('a new prescription gets its offers once; asking again gets none', async () => {
    await recordOutcome('NEW_PRESCRIPTION');
    const { browser, client } = await asPatient();
    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);

    const first = toolData(await call(client, 'get_offers')).offers as { title: string }[];
    expect(first.map((o) => o.title).sort()).toEqual(['Free contact lens trial', 'Two pairs for $90']);
    expect(toolData(await call(client, 'get_offers')).offers).toEqual([]);
  });

  it('no_change gets no offer, and offers need the date-of-birth check too', async () => {
    await recordOutcome('NO_CHANGE');
    const { browser, client } = await asPatient();
    expect(toolData(await call(client, 'get_offers'))).toMatchObject({ status: 'DOB_REQUIRED' });

    await browser.post('/me/verify-dob').send({ dateOfBirth: DEMO_DOB }).expect(200);
    expect(toolData(await call(client, 'get_offers')).offers).toEqual([]);
  });
});

describe('T9. handoff to staff', () => {
  it('lands in the staff inbox; the reason stays out of the audit log', async () => {
    const { client } = await asPatient();
    const reason = 'Asks which eye drops to use for itchy eyes.';
    expect(toolData(await call(client, 'handoff_to_staff', { reason }))).toMatchObject({ status: 'PASSED_TO_STAFF' });

    const reception = await staffLogin(t, 'reception@clinic.example');
    const inbox = await reception.get('/staff/handoffs').expect(200);
    expect(inbox.body).toEqual([
      expect.objectContaining({ reason, status: 'OPEN', patient: { fullName: 'Demo Patient', email: DEMO, phone: null } }),
    ]);
    expect(JSON.stringify(await t.prisma.auditEvent.findMany({ omit: { seq: true } }))).not.toContain('eye drops');

    await reception.post(`/staff/handoffs/${inbox.body[0].id}/close`).send({}).expect(200);
    expect((await reception.get('/staff/handoffs').expect(200)).body).toEqual([]);
  });

  const requests = () => t.prisma.handoffRequest.findMany({ orderBy: { createdAt: 'asc' } });

  it('a call back after a handoff in the same chat turns it into one call back, with both reasons and the time', async () => {
    const { client } = await asPatient();
    await call(client, 'handoff_to_staff', { reason: 'Wants to speak to a person.' });
    const result = toolData(await call(client, 'request_callback', { reason: 'Prefers a call.', preferred_time: 'weekday afternoons' }));

    expect(result.status).toBe('CALLBACK_REQUESTED');
    expect(await requests()).toEqual([
      expect.objectContaining({
        kind: 'CALLBACK',
        status: 'OPEN',
        patientId: clinic.patients.demo.id,
        reason: 'Wants to speak to a person. Call back: Prefers a call.',
        preferredTime: 'weekday afternoons',
      }),
    ]);
  });

  it('asking again with a preferred time saves it on the open call back; without one, the saved time stays', async () => {
    const { client } = await asPatient();
    await call(client, 'request_callback', { reason: 'Wants to speak to a person.' });
    const again = toolData(await call(client, 'request_callback', { reason: 'Same.', preferred_time: 'weekday afternoons' }));
    await call(client, 'request_callback', { reason: 'Same.' });

    expect(again.status).toBe('ALREADY_REQUESTED');
    expect(await requests()).toEqual([expect.objectContaining({ kind: 'CALLBACK', preferredTime: 'weekday afternoons' })]);
  });

  it('an urgent alert, a closed handoff and another chat are never turned into the call back', async () => {
    const { client } = await asPatient();
    const conversation = await t.prisma.conversation.findFirstOrThrow();
    const other = await t.prisma.conversation.create({
      data: { patientId: clinic.patients.demo.id, createdAt: t.clock.now(), lastMessageAt: t.clock.now() },
    });
    const base = { reason: 'Before.', createdAt: t.clock.now() };
    await t.prisma.handoffRequest.createMany({
      data: [
        { ...base, conversationId: conversation.id, kind: 'URGENT' },
        { ...base, conversationId: conversation.id, kind: 'HANDOFF', status: 'CLOSED' },
        { ...base, conversationId: other.id, kind: 'HANDOFF' },
      ],
    });
    await call(client, 'request_callback', { reason: 'Prefers a call.' });

    expect((await requests()).map((r) => r.kind).sort()).toEqual(['CALLBACK', 'HANDOFF', 'HANDOFF', 'URGENT']);
    expect(await t.prisma.handoffRequest.count({ where: { reason: 'Before.' } })).toBe(3);
  });

  it('works without login too', async () => {
    const client = await mcpClient(t, await agentTokenFor(t, t.browser()));
    expect(toolData(await call(client, 'handoff_to_staff', { reason: 'Wants to complain about parking.' }))).toMatchObject({
      status: 'PASSED_TO_STAFF',
    });
    expect(await t.prisma.handoffRequest.count({ where: { patientId: null } })).toBe(1);
  });
});
