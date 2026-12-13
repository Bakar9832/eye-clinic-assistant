import type { AppointmentStatus } from '../generated/prisma/client.js';

/**
 * The appointment's life, in one place. Every status change in the API names one of these
 * events; the table says which statuses it may start from and where it leads. Code that
 * changes a status asks here (and uses statusesFor() in its conditional UPDATE, so a
 * race between two changes is settled by the database, not by a stale read).
 *
 *   BOOKED ──confirm──▶ CONFIRMED ──check in──▶ CHECKED_IN ──complete──▶ COMPLETED
 *     │  ╰───────────check in──────────────────────▲
 *     ├──cancel / no-show──▶ CANCELLED / NO_SHOW   (from BOOKED or CONFIRMED)
 *     ╰──reschedule──▶ BOOKED                      (from BOOKED or CONFIRMED: a new time
 *                                                    needs a new confirmation)
 *
 * COMPLETED, CANCELLED and NO_SHOW are final. Once checked in, the visit is under way:
 * it can only be completed (the doctor's outcome, or staff check-out for a visit without
 * an exam).
 */
export type StatusEvent = 'CONFIRM' | 'CHECK_IN' | 'COMPLETE' | 'NO_SHOW' | 'CANCEL' | 'RESCHEDULE';

const TRANSITIONS: Record<StatusEvent, { from: AppointmentStatus[]; to: AppointmentStatus }> = {
  CONFIRM: { from: ['BOOKED'], to: 'CONFIRMED' },
  CHECK_IN: { from: ['BOOKED', 'CONFIRMED'], to: 'CHECKED_IN' },
  COMPLETE: { from: ['CHECKED_IN'], to: 'COMPLETED' },
  NO_SHOW: { from: ['BOOKED', 'CONFIRMED'], to: 'NO_SHOW' },
  CANCEL: { from: ['BOOKED', 'CONFIRMED'], to: 'CANCELLED' },
  RESCHEDULE: { from: ['BOOKED', 'CONFIRMED'], to: 'BOOKED' },
};

/** Where this event leads from this status, or null if it isn't allowed. */
export function nextStatus(from: AppointmentStatus, event: StatusEvent): AppointmentStatus | null {
  const t = TRANSITIONS[event];
  return t.from.includes(from) ? t.to : null;
}

/** The statuses an event may start from: for the WHERE of a conditional update. */
export function statusesFor(event: StatusEvent): AppointmentStatus[] {
  return [...TRANSITIONS[event].from];
}

/** Statuses of a visit that is still going to happen (or is happening): it holds its time. */
export const ACTIVE: AppointmentStatus[] = ['BOOKED', 'CONFIRMED', 'CHECKED_IN'];

/** Statuses a patient still sees as "upcoming" and may change. */
export const CHANGEABLE: AppointmentStatus[] = statusesFor('CANCEL');
