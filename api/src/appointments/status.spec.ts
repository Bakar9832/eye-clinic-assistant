import type { AppointmentStatus } from '../generated/prisma/client.js';
import { ACTIVE, CHANGEABLE, nextStatus, type StatusEvent } from './status.js';

const STATUSES: AppointmentStatus[] = ['BOOKED', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];
const EVENTS: StatusEvent[] = ['CONFIRM', 'CHECK_IN', 'COMPLETE', 'NO_SHOW', 'CANCEL', 'RESCHEDULE'];

/** The whole table, written out by hand: every status × every event. '-' = not allowed. */
const EXPECTED: Record<AppointmentStatus, Record<StatusEvent, AppointmentStatus | '-'>> = {
  BOOKED: { CONFIRM: 'CONFIRMED', CHECK_IN: 'CHECKED_IN', COMPLETE: '-', NO_SHOW: 'NO_SHOW', CANCEL: 'CANCELLED', RESCHEDULE: 'BOOKED' },
  CONFIRMED: { CONFIRM: '-', CHECK_IN: 'CHECKED_IN', COMPLETE: '-', NO_SHOW: 'NO_SHOW', CANCEL: 'CANCELLED', RESCHEDULE: 'BOOKED' },
  CHECKED_IN: { CONFIRM: '-', CHECK_IN: '-', COMPLETE: 'COMPLETED', NO_SHOW: '-', CANCEL: '-', RESCHEDULE: '-' },
  COMPLETED: { CONFIRM: '-', CHECK_IN: '-', COMPLETE: '-', NO_SHOW: '-', CANCEL: '-', RESCHEDULE: '-' },
  CANCELLED: { CONFIRM: '-', CHECK_IN: '-', COMPLETE: '-', NO_SHOW: '-', CANCEL: '-', RESCHEDULE: '-' },
  NO_SHOW: { CONFIRM: '-', CHECK_IN: '-', COMPLETE: '-', NO_SHOW: '-', CANCEL: '-', RESCHEDULE: '-' },
};

describe('the appointment status machine', () => {
  for (const from of STATUSES) {
    it.each(EVENTS)(`${from} + %s`, (event) => {
      expect(nextStatus(from, event) ?? '-').toBe(EXPECTED[from][event]);
    });
  }

  it('COMPLETED, CANCELLED and NO_SHOW are final', () => {
    for (const from of ['COMPLETED', 'CANCELLED', 'NO_SHOW'] as const) {
      expect(EVENTS.map((e) => nextStatus(from, e)).filter(Boolean)).toEqual([]);
    }
  });

  it('every status can be reached from BOOKED', () => {
    // A Set visits values added while it's being iterated, so one loop walks the graph.
    const seen = new Set<AppointmentStatus>(['BOOKED']);
    for (const from of seen) {
      for (const e of EVENTS) {
        const to = nextStatus(from, e);
        if (to) seen.add(to);
      }
    }
    expect([...seen].sort()).toEqual([...STATUSES].sort());
  });

  it('a patient may change a booked or confirmed visit; a checked-in one still holds its time', () => {
    expect(CHANGEABLE).toEqual(['BOOKED', 'CONFIRMED']);
    expect(ACTIVE).toEqual(['BOOKED', 'CONFIRMED', 'CHECKED_IN']);
  });
});
