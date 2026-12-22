// The demo day and the demo accounts, against the test database (wiped before each test).

import { DateTime } from 'luxon';
import { Clock } from '../src/clock.js';
import { AuditService } from '../src/audit/audit.service.js';
import { AvailabilityService } from '../src/availability/availability.service.js';
import { BookingService } from '../src/booking/booking.service.js';
import { testPrisma } from '../src/testing-db.js';
import { seedClinic } from './clinic-data.js';
import { DEMO_EMAILS, fillDemoDay } from './demo-data.js';
import { ensureCareItems, OLD_EMAILS, setUpDemoLogins } from './demo-logins.js';

const ZONE = 'Asia/Karachi';
const PASSWORD = 'a-long-test-password';
const prisma = testPrisma();

/** A real clock stuck at one clinic time. */
class At extends Clock {
  constructor(private readonly iso: string) {
    super();
  }
  now() {
    return DateTime.fromISO(this.iso, { zone: ZONE }).toJSDate();
  }
}
const WED = '2030-01-09';

let clinic: Awaited<ReturnType<typeof seedClinic>>;
let auditFrom: bigint;
beforeEach(async () => {
  clinic = await seedClinic(prisma, ZONE);
  await setUpDemoLogins(prisma, new At(`${WED}T08:00`), PASSWORD);
  auditFrom = (await prisma.auditEvent.findFirst({ orderBy: { seq: 'desc' } }))?.seq ?? 0n;
});
afterAll(() => prisma.$disconnect());

const newAudit = () => prisma.auditEvent.findMany({ where: { seq: { gt: auditFrom } }, orderBy: { seq: 'asc' } });

/** Dr Sana's visits on a day, in order. */
async function sanasDay(day: string) {
  const from = DateTime.fromISO(day, { zone: ZONE });
  const sana = await prisma.staffUser.findUniqueOrThrow({ where: { email: DEMO_EMAILS.doctor } });
  return prisma.appointment.findMany({
    where: { startsAt: { gte: from.toJSDate(), lt: from.plus({ days: 1 }).toJSDate() }, allocations: { some: { resourceId: sana.resourceId!, active: true } } },
    include: { carePlan: true, outcome: true },
    orderBy: { startsAt: 'asc' },
  });
}
const hina = () => prisma.patient.findUniqueOrThrow({ where: { email: DEMO_EMAILS.patient } });

describe('DD1. today is full, on any day and at any hour', () => {
  it.each([
    ['a weekday at noon', `${WED}T12:00`],
    ['before opening', `${WED}T06:30`],
    ['late evening', `${WED}T23:50`],
    ['a Saturday', '2030-01-12T10:00'],
    ['a Sunday', '2030-01-13T17:00'],
  ])('%s', async (_name, iso) => {
    await fillDemoDay(prisma, new At(iso));
    const visits = await sanasDay(iso.slice(0, 10));

    expect(visits.map((v) => v.status)).toEqual(['COMPLETED', 'COMPLETED', 'CHECKED_IN', 'CONFIRMED', 'BOOKED']);
    expect(visits[0].carePlan).toMatchObject({ status: 'SENT', firstOpenedAt: expect.any(Date) });
    expect(visits[1].outcome).not.toBeNull();
    expect(visits[1].carePlan).toBeNull();
  });

  it('in the middle of the day the later visits really are later', async () => {
    const clock = new At(`${WED}T12:00`);
    await fillDemoDay(prisma, clock);
    const visits = await sanasDay(WED);
    expect(visits[3].startsAt.getTime()).toBeGreaterThan(clock.now().getTime());
    expect(visits[1].startsAt.getTime()).toBeLessThan(clock.now().getTime());
  });
});

describe('DD2. running it twice', () => {
  it('adds nothing, writes nothing to the audit log, and never touches anyone else', async () => {
    // Someone else's data: a visit with another doctor, and a tester's own booking with Dr Sana.
    const booking = new BookingService(prisma, new AvailabilityService(prisma), new AuditService(prisma, new At(`${WED}T08:00`)));
    const sana = await prisma.staffUser.findUniqueOrThrow({ where: { email: DEMO_EMAILS.doctor } });
    const before = DateTime.fromISO(`${WED}T08:00`, { zone: ZONE }).toJSDate();
    const at = (time: string) => DateTime.fromISO(`${WED}T${time}`, { zone: ZONE }).toJSDate();
    await booking.book(clinic.patients.demo.id, { typeCode: 'FOLLOW_UP', start: at('09:00'), doctorId: clinic.resources.ayesha.id }, before);
    const others = await prisma.patient.findFirstOrThrow({ where: { email: 'test.two@example.com' } });
    await booking.book(others.id, { typeCode: 'FOLLOW_UP', start: at('09:00'), doctorId: sana.resourceId! }, before);

    const everythingElse = async () => ({
      visits: await prisma.appointment.findMany({ where: { demoKey: null }, include: { allocations: true, outcome: true, carePlan: true }, orderBy: { id: 'asc' } }),
      patients: await prisma.patient.findMany({ where: { email: { in: ['demo.patient@example.com', 'test.two@example.com', 'test.three@example.com'] } }, orderBy: { id: 'asc' } }),
    });
    const theirs = await everythingElse();

    const first = await fillDemoDay(prisma, new At(`${WED}T12:00`));
    expect(first.created.length).toBeGreaterThan(5);
    const [visits, audit] = [await prisma.appointment.count(), await prisma.auditEvent.count()];

    const second = await fillDemoDay(prisma, new At(`${WED}T15:30`));
    expect(second).toEqual({ day: WED, created: [], closed: 0, notes: [] });
    expect(await prisma.appointment.count()).toBe(visits);
    expect(await prisma.auditEvent.count()).toBe(audit);
    expect(await everythingElse()).toEqual(theirs);
    // The tester had 9:00, so the first demo visit took the next free time.
    expect((await sanasDay(WED)).filter((v) => v.demoKey)).toHaveLength(5);
  });

  it('leaves alone what testers did to its visits', async () => {
    await fillDemoDay(prisma, new At(`${WED}T12:00`));
    const last = (await sanasDay(WED)).at(-1)!;
    await prisma.appointment.update({ where: { id: last.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await prisma.resourceAllocation.updateMany({ where: { appointmentId: last.id }, data: { active: false } });

    expect((await fillDemoDay(prisma, new At(`${WED}T12:30`))).created).toEqual([]);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: last.id } })).status).toBe('CANCELLED');
  });
});

describe('DD3. the next day', () => {
  it('finishes the visits left open and fills the new day', async () => {
    await fillDemoDay(prisma, new At(`${WED}T12:00`));
    const report = await fillDemoDay(prisma, new At('2030-01-10T10:00'));

    expect(report.closed).toBe(3); // the waiting one and the two later ones
    expect((await sanasDay(WED)).map((v) => v.status)).toEqual(Array(5).fill('COMPLETED'));
    expect((await sanasDay('2030-01-10')).map((v) => v.status)).toEqual(['COMPLETED', 'COMPLETED', 'CHECKED_IN', 'CONFIRMED', 'BOOKED']);
  });

  it('a week later the demo patient still has a result with a plan, and one visit to come', async () => {
    await fillDemoDay(prisma, new At(`${WED}T12:00`));
    await fillDemoDay(prisma, new At('2030-01-16T12:00'));
    const visits = await prisma.appointment.findMany({ where: { patientId: (await hina()).id }, include: { carePlan: true }, orderBy: { startsAt: 'desc' } });
    expect(visits.map((v) => v.status)).toEqual(['BOOKED', 'COMPLETED', 'COMPLETED']);
    expect(visits[1].carePlan?.status).toBe('SENT');
  });
});

describe('DD4. the demo patient and Handoffs', () => {
  it('has a past result, a sent plan not opened yet, one upcoming visit, and one open call-back', async () => {
    await fillDemoDay(prisma, new At(`${WED}T12:00`));
    const visits = await prisma.appointment.findMany({ where: { patientId: (await hina()).id }, include: { carePlan: true, outcome: true }, orderBy: { startsAt: 'asc' } });
    expect(visits.map((v) => v.status)).toEqual(['COMPLETED', 'BOOKED']);
    expect(visits[0].outcome?.code).toBe('NEW_PRESCRIPTION');
    expect(visits[0].carePlan).toMatchObject({ status: 'SENT', firstOpenedAt: null });

    const open = () => prisma.handoffRequest.findMany({ where: { status: 'OPEN' } });
    expect(await open()).toHaveLength(1);
    // Dealt with by a tester: the next run leaves a new one.
    await prisma.handoffRequest.updateMany({ data: { status: 'CLOSED' } });
    await fillDemoDay(prisma, new At(`${WED}T13:00`));
    expect(await open()).toHaveLength(1);
  });
});

describe('DD5. the audit log stays truthful', () => {
  it('every entry has the time the script ran and says it came from the system', async () => {
    const clock = new At(`${WED}T15:20`);
    await fillDemoDay(prisma, clock);
    const entries = await newAudit();
    expect(entries.length).toBeGreaterThan(10);
    expect(new Set(entries.map((e) => e.at.getTime()))).toEqual(new Set([clock.now().getTime()]));
    expect(new Set(entries.map((e) => e.source))).toEqual(new Set(['SYSTEM']));
  });
});

describe('DD6. the accounts', () => {
  const emails = async () => [
    ...(await prisma.patient.findMany({ select: { email: true } })),
    ...(await prisma.staffUser.findMany({ select: { email: true } })),
  ].map((x) => x.email);

  async function backToOldAddresses() {
    await prisma.patient.update({ where: { email: DEMO_EMAILS.patient }, data: { email: OLD_EMAILS.patient } });
    await prisma.staffUser.update({ where: { email: DEMO_EMAILS.doctor }, data: { email: OLD_EMAILS.doctor } });
    await prisma.staffUser.update({ where: { email: DEMO_EMAILS.staff }, data: { email: OLD_EMAILS.staff } });
  }

  it('old mail.co accounts move to example.com with their visits; the seeded demo patient is untouched', async () => {
    await fillDemoDay(prisma, new At(`${WED}T12:00`));
    const id = (await hina()).id;
    await backToOldAddresses();
    const seeded = await prisma.patient.findUniqueOrThrow({ where: { email: 'demo.patient@example.com' } });

    expect(await setUpDemoLogins(prisma, new At(`${WED}T13:00`), PASSWORD)).toBe(3);
    expect((await hina()).id).toBe(id);
    expect(await prisma.patient.findUniqueOrThrow({ where: { email: 'demo.patient@example.com' } })).toEqual(seeded);
    expect((await emails()).filter((e) => e?.endsWith('@mail.co'))).toEqual([]);
    expect(await setUpDemoLogins(prisma, new At(`${WED}T14:00`), PASSWORD)).toBe(0); // again: nothing to move
  });

  it('a clash stops it before anything changes', async () => {
    await prisma.staffUser.update({ where: { email: DEMO_EMAILS.doctor }, data: { email: OLD_EMAILS.doctor } });
    await prisma.patient.create({ data: { email: OLD_EMAILS.patient, fullName: 'Old Demo', dateOfBirth: new Date('1991-04-12') } });
    const before = (await emails()).sort();
    await expect(setUpDemoLogins(prisma, new At(`${WED}T13:00`), PASSWORD)).rejects.toThrow(/already belongs to another account/);
    expect((await emails()).sort()).toEqual(before);
  });

  it("adds the clinic's care items only when there are none", async () => {
    const clock = new At(`${WED}T12:00`);
    expect(await ensureCareItems(prisma, clock)).toBe(0);
    await prisma.careItem.deleteMany();
    await expect(fillDemoDay(prisma, clock)).rejects.toThrow(/active items/);
    expect(await prisma.appointment.count()).toBe(0); // checked before anything is written
    expect(await ensureCareItems(prisma, clock)).toBe(8);
    expect((await fillDemoDay(prisma, clock)).created.length).toBeGreaterThan(5);
  });

  it('without the accounts, demo-day says what to run and writes nothing', async () => {
    await seedClinic(prisma, ZONE);
    await expect(fillDemoDay(prisma, new At(`${WED}T12:00`))).rejects.toThrow(/npm run demo-accounts/);
    expect(await prisma.appointment.count()).toBe(0);
  });
});
