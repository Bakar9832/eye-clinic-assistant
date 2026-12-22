// The demo's living data: a full day today for Dr Sana, a past visit with a care plan and an
// upcoming visit for the demo patient, and one open call-back. Run by `npm run demo-day`.
//
// What it may touch: only rows it made itself, found by their demo_key (visits and
// call-backs), plus Dr Sana's weekend hours. The key is unique in the database, so a second
// run finds what the first one made instead of making it again. It never deletes anything.
//
// Everything goes through the same services as the app, so the booking rules, the database's
// double-booking guard and the audit log all apply. Two different times are at play:
//   - the audit log is stamped with the real time the script ran, and its entries say SYSTEM;
//   - the services are told an earlier "now" where a rule needs one (a 9:00 visit can't be
//     booked at 15:00, but the demo needs one that happened this morning).

import { DateTime } from 'luxon';
import { AppointmentStatusService } from '../src/appointments/appointment-status.service.js';
import { AuditService, SYSTEM } from '../src/audit/audit.service.js';
import { handoffState, workingHoursState } from '../src/audit/snapshots.js';
import { AvailabilityService } from '../src/availability/availability.service.js';
import { BookingService } from '../src/booking/booking.service.js';
import { CarePlanLinkService } from '../src/care-plans/care-plan-link.service.js';
import type { CarePlanTokenService } from '../src/care-plans/care-plan-token.service.js';
import { CarePlansService } from '../src/care-plans/care-plans.service.js';
import { clinicSettings } from '../src/clinic-settings.js';
import type { Clock } from '../src/clock.js';
import type { PrismaClient, StaffUser } from '../src/generated/prisma/client.js';
import { OutcomesService, type OutcomeInput } from '../src/outcomes/outcomes.service.js';
import type { StaffActor } from '../src/staff/staff.guard.js';
import { hours } from './clinic-data.js';

/** The three accounts testers log in with (made by demo-accounts.ts). */
export const DEMO_EMAILS = { patient: 'hina.malik@example.com', doctor: 'sana.tariq@example.com', staff: 'zara.siddiqui@example.com' };

/** Short visits with the doctor only, so a day needs no technician (they don't work Sundays). */
const TYPE = 'FOLLOW_UP';
const WEEKEND = [6, 7];

/** Made-up people used by nothing else. example.com can never be a real inbox. */
const PEOPLE = [
  { fullName: 'Maryam Yousaf', email: 'maryam.yousaf@example.com', dateOfBirth: '1984-06-03' },
  { fullName: 'Daniyal Akhtar', email: 'daniyal.akhtar@example.com', dateOfBirth: '1996-01-22' },
  { fullName: 'Sadia Mirza', email: 'sadia.mirza@example.com', dateOfBirth: '1971-09-14' },
  { fullName: 'Waleed Anjum', email: 'waleed.anjum@example.com', dateOfBirth: '1959-12-08' },
  { fullName: 'Noreen Baig', email: 'noreen.baig@example.com', dateOfBirth: '1989-04-27' },
];

const HEALTHY: OutcomeInput = { code: 'NO_CHANGE', patientNote: 'Your eyes are healthy and your current glasses are still right for you. See you at your yearly check-up.' };
const DRY: OutcomeInput = {
  code: 'NO_CHANGE',
  patientNote: 'Your eyes are healthy. They are a little dry from screen work, so I have sent you a short care plan. See you in a year.',
};
const NEW_GLASSES: OutcomeInput = {
  code: 'NEW_PRESCRIPTION',
  patientNote: 'Your eyesight has changed slightly. New glasses will make reading and screen work more comfortable. Your care plan covers the dryness we talked about.',
};
/** What Dr Sana puts in a plan, with the clinic's own default directions. */
const PLAN_ITEMS = ['LUBRICATING_DROPS_PF', 'WARM_COMPRESS_MASK'];

const OPEN = ['BOOKED', 'CONFIRMED', 'CHECKED_IN'] as const;

export interface DemoDayReport {
  day: string;
  created: string[];
  /** Yesterday's (or older) demo visits nobody finished, completed now. */
  closed: number;
  notes: string[];
}

export async function fillDemoDay(prisma: PrismaClient, clock: Clock): Promise<DemoDayReport> {
  const { timezone } = await clinicSettings(prisma);
  const audit = new AuditService(prisma, clock);
  const availability = new AvailabilityService(prisma);
  const booking = new BookingService(prisma, availability, audit);
  const status = new AppointmentStatusService(prisma, audit);
  const outcomes = new OutcomesService(prisma, audit);
  // The token service only makes and reads private links, which this script never does.
  const noLinks = undefined as unknown as CarePlanTokenService;
  const plans = new CarePlansService(prisma, audit, noLinks);
  const planReader = new CarePlanLinkService(prisma, noLinks, audit);

  const now = clock.now();
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf('day');
  const report: DemoDayReport = { day: today.toISODate()!, created: [], closed: 0, notes: [] };

  // --- Everything needed is checked before anything is written ------------------
  const doctor = await prisma.staffUser.findUnique({ where: { email: DEMO_EMAILS.doctor } });
  const reception = await prisma.staffUser.findUnique({ where: { email: DEMO_EMAILS.staff } });
  const hina = await prisma.patient.findUnique({ where: { email: DEMO_EMAILS.patient } });
  if (!doctor?.resourceId || !reception || !hina) throw new Error('The demo accounts are missing. Run "npm run demo-accounts" first.');
  const doctorId = doctor.resourceId;
  const items = await prisma.careItem.findMany({ where: { code: { in: PLAN_ITEMS }, active: true } });
  if (items.length < PLAN_ITEMS.length) throw new Error(`The clinic's care item list needs these active items: ${PLAN_ITEMS.join(', ')}. "npm run demo-accounts" adds the standard list if it is empty.`);
  const planLines = PLAN_ITEMS.map((code) => ({ itemCode: code, directions: items.find((i) => i.code === code)!.defaultDirections }));

  /** Acting for a staff member; the audit log shows it came from the system, not their screen. */
  const as = (s: StaffUser): StaffActor => ({ type: 'STAFF', id: s.id, role: s.role, resourceId: s.resourceId, source: 'SYSTEM' });
  const sana = as(doctor);
  const desk = as(reception);

  await openWeekends();
  await closeLeftovers();
  await fillToday();
  await demoPatient(hina.id);
  await callBack(hina.id);
  return report;

  // --- Steps ----------------------------------------------------------------

  /** A day off can't be overridden, so without weekend hours a weekend would stay empty. */
  async function openWeekends() {
    const before = await prisma.workingHours.findMany({ where: { resourceId: doctorId } });
    const missing = WEEKEND.filter((d) => !before.some((w) => w.weekday === d));
    if (missing.length === 0) return;
    const added = hours(missing, '09:00', '17:00');
    await prisma.$transaction(async (tx) => {
      await tx.workingHours.createMany({ data: added.map((w) => ({ resourceId: doctorId, ...w })) });
      await audit.record(
        {
          actor: SYSTEM,
          action: 'WORKING_HOURS_REPLACED',
          entityType: 'Resource',
          entityId: doctorId,
          before: workingHoursState(before),
          after: workingHoursState([...before, ...added]),
        },
        tx,
      );
    });
    report.created.push('weekend hours for the demo doctor');
  }

  /** Demo visits from an earlier day that nobody finished: completed, as the doctor would have. */
  async function closeLeftovers() {
    const left = await prisma.appointment.findMany({
      where: { demoKey: { not: null }, status: { in: [...OPEN] }, startsAt: { lt: today.toJSDate() } },
      orderBy: { startsAt: 'asc' },
    });
    for (const a of left) {
      // The demo patient's visits end with a plan, so their latest result always has one.
      if (await complete(a.id, a.startsAt, a.patientId === hina!.id ? { outcome: DRY, plan: true } : { outcome: HEALTHY })) report.closed++;
    }
  }

  async function fillToday() {
    const people = await Promise.all(PEOPLE.map(demoPerson));
    // Clinic times. Where the time of day allows, one patient is waiting about now and the
    // later visits are still ahead; late in the day they are simply the last ones.
    const minute = clamp(roundUp(DateTime.fromJSDate(now, { zone: timezone }).diff(today, 'minutes').minutes - 15), hm('10:30'), hm('15:00'));
    const later = Math.max(hm('14:00'), minute + 30);
    const at = [hm('09:00'), hm('09:30'), minute, later, Math.max(hm('15:30'), later + 60)];

    const visits = [];
    for (const [i, person] of people.entries()) {
      visits.push(await visit(`today:${report.day}:${i + 1}`, person, today, at[i], `${PEOPLE[i].fullName}, today`));
    }
    const [opened, noPlan, waiting, confirmed] = visits;

    if (opened && (await complete(opened.id, now, { outcome: DRY, plan: true }))) {
      await openPlan(opened.id, people[0]);
    }
    if (noPlan) await complete(noPlan.id, now, { outcome: HEALTHY });
    if (waiting && (await statusOf(waiting.id)) === 'BOOKED') await status.checkIn(desk, waiting.id, now);
    // Confirmed the day before, so the rule (only before the visit starts) holds at any hour.
    if (confirmed && (await statusOf(confirmed.id)) === 'BOOKED') await status.confirm(desk, confirmed.id, today.minus({ hours: 7 }).toJSDate());
  }

  /** The account testers use: a past visit with a result and a plan, and one visit to come. */
  async function demoPatient(patientId: string) {
    const past = await visit('patient:past', patientId, today.minus({ days: 7 }), hm('11:00'), 'the demo patient, a week ago');
    if (past) await complete(past.id, new Date(past.endsAt.getTime() + 5 * 60_000), { outcome: NEW_GLASSES, plan: true });

    const upcoming = await prisma.appointment.count({ where: { patientId, status: { in: ['BOOKED', 'CONFIRMED'] }, startsAt: { gt: now } } });
    if (upcoming > 0) return;
    const day = today.plus({ days: 3 });
    await visit(await nextKey('patient:upcoming', day, 'visit'), patientId, day, hm('11:30'), 'the demo patient, upcoming');
  }

  async function callBack(patientId: string) {
    if ((await prisma.handoffRequest.count({ where: { demoKey: { not: null }, status: 'OPEN' } })) > 0) return;
    const demoKey = await nextKey('callback', today, 'handoff');
    await prisma.$transaction(async (tx) => {
      const request = await tx.handoffRequest.create({
        data: { demoKey, kind: 'CALLBACK', patientId, reason: 'Would like to talk about frames for the new prescription.', preferredTime: 'weekday afternoons', createdAt: now },
      });
      await audit.record({ actor: SYSTEM, action: 'HANDOFF_CREATED', entityType: 'HandoffRequest', entityId: request.id, after: handoffState(request) }, tx);
    });
    report.created.push('a call-back request');
  }

  // --- Helpers ----------------------------------------------------------------

  async function demoPerson(p: (typeof PEOPLE)[number]): Promise<string> {
    const { id } = await prisma.patient.upsert({
      where: { email: p.email },
      create: { fullName: p.fullName, email: p.email, dateOfBirth: new Date(p.dateOfBirth) },
      update: {}, // never changed once made
    });
    return id;
  }

  /**
   * The visit with this key, booked if it isn't there yet: the first free time from
   * `minute` on that day, else the closest before it. Null (with a note) when the day is full.
   */
  async function visit(demoKey: string, patientId: string, day: DateTime, minute: number, label: string) {
    const existing = await prisma.appointment.findUnique({ where: { demoKey } });
    if (existing) return existing;

    // Booked "the day before", so the times of a day already under way are allowed.
    const bookedAt = new Date(Math.min(now.getTime(), day.minus({ hours: 14 }).toMillis()));
    const { slots } = await availability.getSlots({ typeCode: TYPE, day: day.toISODate()!, doctorId, now: bookedAt });
    const wanted = day.plus({ minutes: minute }).toMillis();
    const starts = slots.map((s) => s.start);
    const start = starts.find((s) => s.getTime() >= wanted) ?? starts.at(-1);
    if (!start) {
      report.notes.push(`No free time for ${label}: the demo doctor's day is full or she is on leave.`);
      return null;
    }
    const { id } = await booking.bookByStaff(patientId, { typeCode: TYPE, start, doctorId }, bookedAt, desk);
    report.created.push(label);
    return prisma.appointment.update({ where: { id }, data: { demoKey } });
  }

  /**
   * Checks in, records the outcome and sends the plan: only the steps still missing, so it
   * can pick up where a stopped run left off. Leaves a visit alone once a tester has
   * cancelled it, marked a no-show or given it to another doctor.
   */
  async function complete(id: string, at: Date, as: { outcome: OutcomeInput; plan?: boolean }): Promise<boolean> {
    const a = await prisma.appointment.findUniqueOrThrow({ where: { id }, include: { allocations: { where: { active: true } }, carePlan: true } });
    if (a.status === 'CANCELLED' || a.status === 'NO_SHOW') return false;
    if (!a.allocations.some((x) => x.resourceId === doctorId)) return false;
    // Check-in is only allowed on the visit's own day.
    if (a.status === 'BOOKED' || a.status === 'CONFIRMED') await status.checkIn(desk, id, sameDay(at, a.startsAt) ? at : a.startsAt);
    if (a.status !== 'COMPLETED') await outcomes.record(sana, id, as.outcome, at);
    if (as.plan && a.carePlan?.status !== 'SENT') {
      // A draft means a tester is writing one, or a stopped run: either way it isn't replaced.
      if (!a.carePlan) await plans.saveDraft(sana, id, planLines, at);
      await plans.send(sana, id, at);
    }
    return true;
  }

  /** The patient read their plan, the way the Results page marks it. */
  async function openPlan(appointmentId: string, patientId: string) {
    const plan = await prisma.carePlan.findUnique({ where: { appointmentId } });
    if (plan?.status === 'SENT' && !plan.firstOpenedAt) {
      await planReader.latestFor(patientId, { type: 'PATIENT', id: patientId, source: 'SYSTEM' }, 'RESULTS', now);
    }
  }

  async function statusOf(id: string) {
    return (await prisma.appointment.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  }

  /** "callback:2026-12-23:1", then :2 if a tester has already dealt with the first. */
  async function nextKey(name: string, day: DateTime, table: 'visit' | 'handoff') {
    const prefix = `${name}:${day.toISODate()}:`;
    const where = { demoKey: { startsWith: prefix } };
    const used = table === 'visit' ? await prisma.appointment.count({ where }) : await prisma.handoffRequest.count({ where });
    return `${prefix}${used + 1}`;
  }

  function sameDay(a: Date, b: Date) {
    const day = (d: Date) => DateTime.fromJSDate(d, { zone: timezone }).toISODate();
    return day(a) === day(b);
  }
}

const hm = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
/** To the clinic's 15-minute grid. */
const roundUp = (minutes: number) => Math.ceil(minutes / 15) * 15;
