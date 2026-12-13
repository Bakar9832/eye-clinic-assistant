import { Clock } from '../clock.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { AuditService, REASON_REQUIRED, type AuditInput } from './audit.service.js';
import { forbiddenKeysIn } from './snapshots.js';

/** A stand-in database that keeps what would have been written. */
function fakeDb(staffRole = 'STAFF') {
  const written: Record<string, unknown>[] = [];
  const db = {
    auditEvent: { create: async ({ data }: { data: Record<string, unknown> }) => void written.push(data) },
    staffUser: { findUnique: async () => ({ role: staffRole }) },
  } as unknown as PrismaClient;
  return { db, written };
}

const clock = { now: () => new Date('2030-01-07T04:00:00Z') } as Clock;
const staff = { type: 'STAFF', id: '00000000-0000-0000-0000-00000000000a', role: 'STAFF' } as const;

describe('AuditService.record', () => {
  it('fills role and source from the actor', async () => {
    const { db, written } = fakeDb();
    const audit = new AuditService(db, clock);
    await audit.record({ actor: { type: 'PATIENT', id: 'p' }, action: 'X' });
    await audit.record({ actor: { type: 'PATIENT', id: 'p', source: 'AGENT' }, action: 'X' });
    await audit.record({ actor: staff, action: 'X' });
    await audit.record({ actor: { type: 'SYSTEM' }, action: 'X' });
    expect(written.map((w) => [w.actorRole, w.source])).toEqual([
      ['PATIENT', 'WEB'],
      ['PATIENT', 'AGENT'],
      ['STAFF', 'STAFF'],
      [null, 'SYSTEM'],
    ]);
  });

  it("looks up a staff member's role when the actor doesn't carry it (e.g. at login)", async () => {
    const { db, written } = fakeDb('DOCTOR');
    await new AuditService(db, clock).record({ actor: { type: 'STAFF', id: staff.id }, action: 'LOGIN_SUCCEEDED' });
    expect(written[0].actorRole).toBe('DOCTOR');
  });

  it.each(REASON_REQUIRED)('%s by staff needs a reason of 3+ characters', async (action) => {
    const { db, written } = fakeDb();
    const audit = new AuditService(db, clock);
    for (const reason of [undefined, '', '   ', 'no']) {
      await expect(audit.record({ actor: staff, action, reason })).rejects.toMatchObject({ response: { error: 'REASON_REQUIRED' } });
    }
    await audit.record({ actor: staff, action, reason: '  Patient phoned  ' });
    expect(written).toEqual([expect.objectContaining({ reason: 'Patient phoned' })]);
  });

  it('a patient may cancel without a reason', async () => {
    const { db, written } = fakeDb();
    await new AuditService(db, clock).record({ actor: { type: 'PATIENT', id: 'p' }, action: 'APPOINTMENT_CANCELLED' });
    expect(written).toHaveLength(1);
  });

  it.each<[string, Partial<AuditInput>]>([
    ['a note in after', { after: { outcome: 'NO_CHANGE', patientNote: 'secret' } }],
    ['a date of birth deep in before', { before: { patient: { dateOfBirth: '1990-01-01' } } }],
    ['a free-text reason in details', { details: { items: [{ reason: 'red eye' }] } }],
  ])('refuses to store %s, and writes nothing', async (_name, extra) => {
    const { db, written } = fakeDb();
    await expect(new AuditService(db, clock).record({ actor: staff, action: 'X', ...extra })).rejects.toThrow(/sensitive fields/);
    expect(written).toHaveLength(0);
  });
});

describe('forbiddenKeysIn', () => {
  it('finds forbidden keys at any depth, and nothing in safe snapshots', () => {
    expect(forbiddenKeysIn({ a: [{ b: { passwordHash: 'x' } }], note: 'y' })).toEqual(['passwordHash', 'note']);
    expect(forbiddenKeysIn({ status: 'BOOKED', start: '2030-01-07T04:00:00Z', resourceIds: ['r'] })).toEqual([]);
    expect(forbiddenKeysIn(null)).toEqual([]);
  });
});
