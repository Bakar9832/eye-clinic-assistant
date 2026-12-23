// The three demo accounts testers log in with: made once, renamed from their old addresses
// if needed, and given a fresh password on every run. Used by demo-accounts.ts.

import { AuditService, SYSTEM } from '../src/audit/audit.service.js';
import { hashPassword } from '../src/auth/password.js';
import type { Clock } from '../src/clock.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { careItemState } from '../src/audit/snapshots.js';
import { CARE_ITEMS } from './care-items.js';
import { hours, MON_FRI } from './clinic-data.js';
import { DEMO_EMAILS } from './demo-data.js';

/**
 * The first addresses. mail.co is a real domain: a care plan or a password-reset code sent
 * there could reach a stranger. example.com is reserved and has no inboxes.
 */
export const OLD_EMAILS = { patient: 'demo.patient@mail.co', doctor: 'demo.doctor@mail.co', staff: 'demo.staff@mail.co' };
const DOCTOR_NAME = 'Dr Sana';
const RECEPTION_NAME = 'Zara Siddiqui';

/**
 * A clinic whose data is older than care plans has an empty item list, so doctors have
 * nothing to pick from. Adds the standard list only then: a list the admin keeps is never
 * changed. Returns how many were added.
 */
export async function ensureCareItems(prisma: PrismaClient, clock: Clock): Promise<number> {
  if ((await prisma.careItem.count()) > 0) return 0;
  const audit = new AuditService(prisma, clock);
  await prisma.$transaction(async (tx) => {
    for (const data of CARE_ITEMS) {
      const item = await tx.careItem.create({ data });
      await audit.record({ actor: SYSTEM, action: 'CARE_ITEM_CREATED', entityType: 'CareItem', entityId: item.id, after: careItemState(item) }, tx);
    }
  });
  return CARE_ITEMS.length;
}

/** Returns how many accounts were moved to their new address. */
export async function setUpDemoLogins(prisma: PrismaClient, clock: Clock, password: string): Promise<number> {
  const moved = await moveAddresses(prisma, clock);

  const doctorAccount = await prisma.staffUser.findUnique({ where: { email: DEMO_EMAILS.doctor } });
  const resourceId =
    doctorAccount?.resourceId ??
    (
      await prisma.resource.create({
        data: { kind: 'OPTOMETRIST', displayName: DOCTOR_NAME, skills: [], workingHours: { create: hours([...MON_FRI, 6, 7], '09:00', '17:00') } },
      })
    ).id;

  // Hashed separately, so each account has its own salt.
  await prisma.staffUser.upsert({
    where: { email: DEMO_EMAILS.doctor },
    create: { email: DEMO_EMAILS.doctor, displayName: DOCTOR_NAME, role: 'DOCTOR', resourceId, passwordHash: await hashPassword(password) },
    update: { passwordHash: await hashPassword(password), active: true },
  });
  await prisma.staffUser.upsert({
    where: { email: DEMO_EMAILS.staff },
    create: { email: DEMO_EMAILS.staff, displayName: RECEPTION_NAME, role: 'STAFF', passwordHash: await hashPassword(password) },
    update: { passwordHash: await hashPassword(password), active: true, displayName: RECEPTION_NAME },
  });
  await prisma.patient.upsert({
    where: { email: DEMO_EMAILS.patient },
    create: { email: DEMO_EMAILS.patient, fullName: 'Hina Malik', dateOfBirth: new Date('1991-04-12'), passwordHash: await hashPassword(password) },
    update: { passwordHash: await hashPassword(password) },
  });
  return moved;
}

/**
 * Same accounts, same visits, new address. All or nothing: if a new address already belongs
 * to another account, it stops before changing anything rather than merging two people.
 */
async function moveAddresses(prisma: PrismaClient, clock: Clock): Promise<number> {
  const audit = new AuditService(prisma, clock);
  return prisma.$transaction(async (tx) => {
    let moved = 0;
    const patient = await tx.patient.findUnique({ where: { email: OLD_EMAILS.patient } });
    if (patient) {
      if (await tx.patient.findUnique({ where: { email: DEMO_EMAILS.patient } })) throw clash(DEMO_EMAILS.patient);
      await tx.patient.update({ where: { id: patient.id }, data: { email: DEMO_EMAILS.patient } });
      await tx.session.deleteMany({ where: { patientId: patient.id } });
      // The log says that the address changed, never what it was.
      await audit.record({ actor: SYSTEM, action: 'DEMO_ADDRESS_CHANGED', entityType: 'Patient', entityId: patient.id }, tx);
      moved++;
    }
    for (const key of ['doctor', 'staff'] as const) {
      const account = await tx.staffUser.findUnique({ where: { email: OLD_EMAILS[key] } });
      if (!account) continue;
      if (await tx.staffUser.findUnique({ where: { email: DEMO_EMAILS[key] } })) throw clash(DEMO_EMAILS[key]);
      await tx.staffUser.update({ where: { id: account.id }, data: { email: DEMO_EMAILS[key] } });
      await tx.session.deleteMany({ where: { staffUserId: account.id } });
      await audit.record({ actor: SYSTEM, action: 'DEMO_ADDRESS_CHANGED', entityType: 'StaffUser', entityId: account.id }, tx);
      moved++;
    }
    return moved;
  });
}

const clash = (email: string) => new Error(`${email} already belongs to another account. Nothing was changed.`);
