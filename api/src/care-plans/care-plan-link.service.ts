import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService, type Actor } from '../audit/audit.service.js';
import { carePlanStateOf } from '../audit/snapshots.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { CarePlanTokenService } from './care-plan-token.service.js';
import { patientCarePlan, type PatientCarePlan } from './care-plan-view.js';

/** Wrong dates of birth on one link before it locks. The doctor sending it again unlocks it. */
export const MAX_LINK_DOB_ATTEMPTS = 5;

/**
 * One answer for every link that doesn't work: tampered, expired, replaced by a
 * correction, for a plan that doesn't exist or isn't sent. Telling them apart would
 * tell a stranger something about the plan, so the link says nothing.
 */
export const linkInvalid = () =>
  httpError(
    HttpStatus.NOT_FOUND,
    'LINK_INVALID',
    "This link doesn't work. It may have expired or been replaced by a newer one. Please contact the clinic.",
  );

/**
 * Opening a care plan from its private link. Who it is for comes only from the signed
 * token; the date of birth is the second check, the same one Results asks for.
 */
@Injectable()
export class CarePlanLinkService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly tokens: CarePlanTokenService,
    private readonly audit: AuditService,
  ) {}

  async open(token: string, dateOfBirth: string, ip: string | undefined, now: Date): Promise<PatientCarePlan> {
    const link = this.tokens.verify(token);
    if (!link) throw linkInvalid();
    const plan = await this.prisma.carePlan.findUnique({
      where: { id: link.planId },
      include: { appointment: { select: { id: true, patientId: true, patient: { select: { dateOfBirth: true } } } } },
    });
    if (!plan || plan.status !== 'SENT' || plan.version !== link.version) throw linkInvalid();

    const appointmentId = plan.appointment.id;
    // Only someone holding a valid link learns that it is locked.
    if (plan.lockedAt) throw linkLocked();

    const visitor: Actor = { type: 'SYSTEM', source: 'WEB', ip };
    const expected = plan.appointment.patient.dateOfBirth?.toISOString().slice(0, 10);
    if (!expected || expected !== dateOfBirth) {
      // Counted in the database, so guesses sent in parallel can't share one attempt.
      const { count } = await this.prisma.carePlan.updateMany({
        where: { id: plan.id, version: plan.version, lockedAt: null },
        data: { dobFailedAttempts: { increment: 1 } },
      });
      if (count === 0) throw linkLocked(); // locked (or replaced) in the meantime
      const { dobFailedAttempts } = await this.prisma.carePlan.findUniqueOrThrow({ where: { id: plan.id }, select: { dobFailedAttempts: true } });
      if (dobFailedAttempts >= MAX_LINK_DOB_ATTEMPTS) {
        await this.prisma.$transaction(async (tx) => {
          const before = await carePlanStateOf(tx, appointmentId);
          const locked = await tx.carePlan.updateMany({ where: { id: plan.id, lockedAt: null }, data: { lockedAt: now } });
          if (locked.count > 0) {
            await this.audit.record(
              { actor: visitor, action: 'CARE_PLAN_LOCKED', entityType: 'Appointment', entityId: appointmentId, before, after: await carePlanStateOf(tx, appointmentId) },
              tx,
            );
          }
        });
        throw linkLocked();
      }
      await this.audit.record({ actor: visitor, action: 'CARE_PLAN_DOB_FAILED', entityType: 'Appointment', entityId: appointmentId });
      throw httpError(HttpStatus.UNAUTHORIZED, 'DOB_MISMATCH', "That date of birth doesn't match. Please check it and try again.");
    }

    // The right date: wrong guesses before it no longer count.
    const firstTime = await this.prisma.$transaction(async (tx) => {
      const opened = await tx.carePlan.updateMany({ where: { id: plan.id, firstOpenedAt: null }, data: { firstOpenedAt: now } });
      await tx.carePlan.update({ where: { id: plan.id }, data: { dobFailedAttempts: 0 } });
      return opened.count > 0;
    });
    // The person who knew the link and the date of birth: the patient.
    await this.recordOpened({ type: 'PATIENT', id: plan.appointment.patientId, source: 'WEB', ip }, appointmentId, 'LINK', plan.version, firstTime);
    return (await patientCarePlan(this.prisma, plan.id))!;
  }

  /**
   * A logged-in patient's latest sent plan, for Results and the chat. Callers check the
   * session's date-of-birth unlock first, as for results. Marks it opened, like the link.
   */
  async latestFor(patientId: string, actor: Actor, via: 'RESULTS' | 'CHAT', now: Date): Promise<PatientCarePlan | null> {
    const plan = await this.prisma.carePlan.findFirst({
      where: { status: 'SENT', appointment: { patientId } },
      orderBy: { appointment: { startsAt: 'desc' } },
      select: { id: true, version: true, appointmentId: true },
    });
    if (!plan) return null;
    const opened = await this.prisma.carePlan.updateMany({ where: { id: plan.id, firstOpenedAt: null }, data: { firstOpenedAt: now } });
    await this.recordOpened(actor, plan.appointmentId, via, plan.version, opened.count > 0);
    return patientCarePlan(this.prisma, plan.id);
  }

  private recordOpened(actor: Actor, appointmentId: string, via: 'LINK' | 'RESULTS' | 'CHAT', version: number, first: boolean) {
    return this.audit.record({ actor, action: 'CARE_PLAN_OPENED', entityType: 'Appointment', entityId: appointmentId, details: { via, version, first } });
  }
}

function linkLocked() {
  return httpError(
    HttpStatus.LOCKED,
    'LINK_LOCKED',
    'This link is locked after too many wrong dates of birth. Please call the clinic and ask your doctor to send it again.',
  );
}
