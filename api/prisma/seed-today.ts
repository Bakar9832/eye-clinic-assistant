// A realistic clinic day for the staff pages: today's visits in every status, written
// through the real services (booking rules, status flow, outcomes), so the schedule, the
// Handoffs page and the audit log all show what a day at the desk looks like.
// Made-up people only. Called by seed.ts; not used by the tests' own setup.
// The doctors work Monday to Friday, and a day off is as firm as leave (even for staff
// overriding the hours), so on a weekend there is no day to fill: only the merge pair.

import { DateTime } from 'luxon';
import { AppointmentStatusService } from '../src/appointments/appointment-status.service.js';
import { AuditService } from '../src/audit/audit.service.js';
import { AvailabilityService } from '../src/availability/availability.service.js';
import { BookingService } from '../src/booking/booking.service.js';
import { Clock } from '../src/clock.js';
import type { PrismaClient, StaffRole } from '../src/generated/prisma/client.js';
import { OutcomesService, type OutcomeInput } from '../src/outcomes/outcomes.service.js';
import type { StaffActor } from '../src/staff/staff.guard.js';
import { MON_FRI } from './clinic-data.js';

/** A clock the seed sets before each step, so audit entries carry the time it "happened". */
class SeedClock extends Clock {
  at = new Date();
  now() {
    return this.at;
  }
}

type Staff = { id: string; role: StaffRole; resourceId: string | null };
const actor = (s: Staff): StaffActor => ({ type: 'STAFF', id: s.id, role: s.role, resourceId: s.resourceId });

interface Plan {
  time: string;
  type: string;
  doctor?: 'ayesha' | 'hamza';
  who: [name: string, dateOfBirth: string, contact: { email?: string; phone?: string }];
  /** If this visit's time has passed: the patient didn't come. */
  noShow?: true;
}

// Mostly the doctors' working hours (Dr Ayesha has lunch 13:00-14:00). example.com
// addresses are reserved for documentation, and the phone number is not a real one.
const TODAY: Plan[] = [
  { time: '09:00', type: 'ROUTINE_EYE_TEST', doctor: 'ayesha', who: ['Bushra Naveed', '1983-02-14', { email: 'bushra.naveed@example.com' }] },
  { time: '09:30', type: 'FOLLOW_UP', doctor: 'hamza', who: ['Mariam Javed', '1990-08-21', { email: 'mariam.javed@example.com' }] },
  { time: '10:00', type: 'SCAN_ONLY', who: ['Imran Butt', '1958-12-05', { email: 'imran.butt@example.com' }] },
  { time: '10:30', type: 'ROUTINE_EYE_TEST', doctor: 'ayesha', who: ['Nadia Hussain', '1972-04-30', { email: 'nadia.hussain@example.com' }] },
  { time: '11:00', type: 'FOLLOW_UP', doctor: 'hamza', who: ['Kamran Shah', '1995-10-11', { email: 'kamran.shah@example.com' }], noShow: true },
  { time: '11:30', type: 'FOLLOW_UP', doctor: 'ayesha', who: ['Rukhsana Bibi', '1949-06-18', { phone: '+920000000001' }] },
  { time: '12:00', type: 'ROUTINE_EYE_TEST_WITH_SCAN', doctor: 'hamza', who: ['Tariq Mehmood', '1967-01-09', { email: 'tariq.mehmood@example.com' }] },
  { time: '14:00', type: 'ROUTINE_EYE_TEST', doctor: 'ayesha', who: ['Sobia Anwar', '1986-09-02', { email: 'sobia.anwar@example.com' }] },
  { time: '14:30', type: 'FOLLOW_UP', doctor: 'hamza', who: ['Usama Riaz', '1999-03-27', { email: 'usama.riaz@example.com' }] },
  { time: '15:00', type: 'CHILD_EYE_EXAM', doctor: 'ayesha', who: ['Ali Raza', '2017-11-15', { email: 'raza.family@example.com' }] },
  { time: '15:30', type: 'FOLLOW_UP', doctor: 'hamza', who: ['Hira Saleem', '1993-07-07', { email: 'hira.saleem@example.com' }] },
  { time: '16:00', type: 'FOLLOW_UP', doctor: 'ayesha', who: ['Faisal Iqbal', '1976-05-19', { email: 'faisal.iqbal@example.com' }] },
  { time: '16:30', type: 'SCAN_ONLY', who: ['Mehwish Tariq', '1981-12-24', { email: 'mehwish.tariq@example.com' }] },
];

// What the doctor writes for the patient: plain words, no measurements.
const OUTCOMES: OutcomeInput[] = [
  { code: 'NO_CHANGE', patientNote: 'Your eyes are healthy and your current glasses are still right for you. See you at your yearly check-up.' },
  { code: 'NEW_PRESCRIPTION', patientNote: 'Your eyesight has changed a little. New glasses will make reading more comfortable.' },
  { code: 'FOLLOW_UP_6_MONTHS', patientNote: "Everything looks fine today. I'd like to see you again in six months to keep an eye on things." },
];

const min = (n: number) => n * 60_000;

export async function seedToday(
  prisma: PrismaClient,
  timezone: string,
  people: { reception: Staff; drAyesha: Staff; drHamza: Staff },
) {
  const clock = new SeedClock();
  const audit = new AuditService(prisma, clock);
  const booking = new BookingService(prisma, new AvailabilityService(prisma), audit);
  const status = new AppointmentStatusService(prisma, audit);
  const outcomes = new OutcomesService(prisma, audit);
  const desk = actor(people.reception);
  const doctors = { ayesha: people.drAyesha, hamza: people.drHamza };

  const now = new Date();
  const today = DateTime.now().setZone(timezone).startOf('day');
  // The bookings were "made" two days ago: before any of today's times, so the rules allow them.
  const bookedAt = today.minus({ days: 2 }).set({ hour: 10 }).toJSDate();
  const confirmedAt = today.minus({ days: 1 }).set({ hour: 17 }).toJSDate();

  const mergePair = await bookTwice(prisma, booking, clock, desk, timezone, today, bookedAt, doctors.hamza);
  if (!MON_FRI.includes(today.weekday)) return { open: false as const, mergePair };

  // --- Book the day through the real rules -------------------------------------
  // Staff booking, within the working hours. The override is only a safety net (a
  // changed grid, say) and is logged with its reason if it is ever used.
  const visits: { id: string; plan: Plan; start: Date; end: Date; doctor?: Staff }[] = [];
  for (const plan of TODAY) {
    const [fullName, dateOfBirth, contact] = plan.who;
    const patient = await prisma.patient.create({
      data: { fullName, dateOfBirth: new Date(dateOfBirth), email: contact.email ?? null, phone: contact.phone ?? null },
    });
    const start = DateTime.fromISO(`${today.toISODate()}T${plan.time}`, { zone: timezone }).toJSDate();
    const doctor = plan.doctor ? doctors[plan.doctor] : undefined;
    clock.at = bookedAt;
    const a = await booking.bookByStaff(
      patient.id,
      { typeCode: plan.type, start, doctorId: doctor?.resourceId ?? undefined, override: { reason: 'Seeded demo day' } },
      bookedAt,
      desk,
    );
    visits.push({ id: a.id, plan, start: a.startsAt, end: a.endsAt, doctor });
  }

  // --- Move each visit along the status flow, as far as the time of day allows ----
  // Dr Ayesha (the demo doctor) always has one patient checked in and waiting for a
  // result, and one more still to check in, whatever time the seed runs.
  const done = (v: (typeof visits)[number]) => v.end.getTime() + min(10) <= now.getTime();
  const ayesha = visits.filter((v) => v.doctor === doctors.ayesha);
  const ahead = ayesha.filter((v) => !done(v));
  const [waiting, toCheckIn] = ahead.length >= 2 ? ahead : ayesha.slice(-2);

  let outcome = 0;
  for (const v of visits) {
    const checkIn = async () => {
      clock.at = new Date(Math.min(v.start.getTime() - min(5), now.getTime()));
      await status.checkIn(desk, v.id, clock.at);
    };

    if (v === waiting) {
      await checkIn();
    } else if (v === toCheckIn || !done(v)) {
      // Most patients confirm the day before; some don't answer.
      if (v === toCheckIn || visits.indexOf(v) % 3 !== 0) {
        clock.at = confirmedAt;
        await status.confirm(desk, v.id, confirmedAt);
      }
    } else if (v.plan.noShow) {
      clock.at = new Date(v.start.getTime() + min(20));
      await status.noShow(desk, v.id, clock.at);
    } else {
      await checkIn();
      clock.at = new Date(v.end.getTime() + min(5));
      if (v.doctor) await outcomes.record(actor(v.doctor), v.id, OUTCOMES[outcome++ % OUTCOMES.length], clock.at);
      else await status.checkOut(desk, v.id);
    }
  }

  return { open: true as const, visits: visits.length, waiting: waiting.plan.who[0], toCheckIn: toCheckIn.plan.who[0], mergePair };
}

/**
 * One patient booked twice on the next weekday (once by phone, once in the chat), ready
 * for staff to merge. Returns the day, or null if no two times could be found.
 */
async function bookTwice(
  prisma: PrismaClient,
  booking: BookingService,
  clock: SeedClock,
  desk: StaffActor,
  timezone: string,
  today: DateTime,
  bookedAt: Date,
  doctor: Staff,
) {
  const saad = await prisma.patient.create({
    data: { fullName: 'Saad Qureshi', dateOfBirth: new Date('1983-02-14'), email: 'saad.qureshi@example.com' },
  });
  let day = today.plus({ days: 1 });
  while (!MON_FRI.includes(day.weekday)) day = day.plus({ days: 1 });
  let twice = 0;
  for (const time of ['10:00', '10:15', '15:00', '15:15', '16:00', '16:15']) {
    if (twice === 2) break;
    const start = DateTime.fromISO(`${day.toISODate()}T${time}`, { zone: timezone }).toJSDate();
    try {
      clock.at = bookedAt;
      await booking.bookByStaff(saad.id, { typeCode: 'FOLLOW_UP', start, doctorId: doctor.resourceId ?? undefined }, bookedAt, desk);
      twice++;
    } catch {
      // Taken by the rest of the seeded calendar: try a later time.
    }
  }
  return twice === 2 ? day.toISODate() : null;
}
