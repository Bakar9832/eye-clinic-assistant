import { HttpStatus, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { AuditService } from '../audit/audit.service.js';
import { appointmentState, handoffState } from '../audit/snapshots.js';
import { clinicSettings } from '../clinic-settings.js';
import { PrismaClient, type AppointmentStatus, type Prisma } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import type { StaffActor } from '../staff/staff.guard.js';
import { nextStatus, statusesFor, type StatusEvent } from './status.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WORDS: Record<AppointmentStatus, string> = {
  BOOKED: 'booked',
  CONFIRMED: 'confirmed',
  CHECKED_IN: 'checked in',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  NO_SHOW: 'marked as a no-show',
};

const notFound = () => httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
const conflict = (code: string, message: string) => httpError(HttpStatus.CONFLICT, code, message);

type Loaded = Prisma.AppointmentGetPayload<{
  include: { appointmentType: true; allocations: { where: { active: true }; include: { resource: true } } };
}>;

/**
 * Staff move an appointment along its status flow: confirm, check in, check out, no-show.
 * Which moves are allowed is decided by status.ts alone; this adds the time rules and
 * the side effects, each change in one transaction with its audit entry.
 */
@Injectable()
export class AppointmentStatusService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
  ) {}

  /** The patient said they're coming. Only before the visit starts. */
  async confirm(staff: StaffActor, id: string, now: Date) {
    const a = await this.load(id);
    this.allowed(a, 'CONFIRM');
    if (a.startsAt <= now) throw conflict('TOO_LATE', 'This visit has already started.');
    return this.move(staff, a, 'CONFIRM', 'APPOINTMENT_CONFIRMED');
  }

  /** The patient is at the desk. Only on the visit's own (clinic) day. */
  async checkIn(staff: StaffActor, id: string, now: Date) {
    const a = await this.load(id);
    this.allowed(a, 'CHECK_IN');
    const { timezone } = await clinicSettings(this.prisma);
    const day = (d: Date) => DateTime.fromJSDate(d, { zone: timezone }).toISODate();
    if (day(a.startsAt) !== day(now)) throw conflict('NOT_TODAY', 'Patients can only be checked in on the day of their visit.');
    return this.move(staff, a, 'CHECK_IN', 'APPOINTMENT_CHECKED_IN', { checkedInAt: now });
  }

  /**
   * Completes a visit without a doctor's exam (a scan, say). A visit with an exam is
   * completed by the doctor recording the outcome, so it can't be checked out here.
   */
  async checkOut(staff: StaffActor, id: string) {
    const a = await this.load(id);
    this.allowed(a, 'COMPLETE');
    if (a.allocations.some((x) => x.resource.kind === 'OPTOMETRIST')) {
      throw conflict('OUTCOME_COMPLETES_EXAM', "This visit has an exam: it's completed when the doctor records the outcome.");
    }
    return this.move(staff, a, 'COMPLETE', 'APPOINTMENT_CHECKED_OUT');
  }

  /**
   * The patient didn't come. Only once the visit should have started. Frees what's left
   * of its time, and leaves a task on the Handoffs page to contact the patient.
   */
  async noShow(staff: StaffActor, id: string, now: Date) {
    const a = await this.load(id);
    this.allowed(a, 'NO_SHOW');
    if (a.startsAt > now) throw conflict('TOO_EARLY', "The visit hasn't started yet.");
    const { timezone } = await clinicSettings(this.prisma);
    const when = DateTime.fromJSDate(a.startsAt, { zone: timezone }).toFormat("ccc d LLL, HH:mm '(clinic time)'");

    return this.move(staff, a, 'NO_SHOW', 'APPOINTMENT_NO_SHOW', {}, async (tx) => {
      await tx.resourceAllocation.updateMany({ where: { appointmentId: a.id }, data: { active: false } });
      const task = await tx.handoffRequest.create({
        data: {
          kind: 'NO_SHOW',
          patientId: a.patientId,
          // Written by the system, from structured data: no clinical details.
          reason: `Missed ${a.appointmentType.name} on ${when}, ticket ${a.reference}. Please contact the patient to rebook.`,
          createdAt: now,
        },
      });
      await this.audit.record(
        { actor: staff, action: 'HANDOFF_CREATED', entityType: 'HandoffRequest', entityId: task.id, after: handoffState(task) },
        tx,
      );
    });
  }

  private async load(id: string): Promise<Loaded> {
    const a = UUID.test(id)
      ? await this.prisma.appointment.findUnique({
          where: { id },
          include: { appointmentType: true, allocations: { where: { active: true }, include: { resource: true } } },
        })
      : null;
    if (!a) throw notFound();
    return a;
  }

  /** Refuses a move the state machine doesn't allow, saying why. */
  private allowed(a: { status: AppointmentStatus }, event: StatusEvent) {
    if (!nextStatus(a.status, event)) {
      throw conflict('INVALID_STATUS', `This appointment is ${WORDS[a.status]}, so it can't be ${PAST[event]}.`);
    }
  }

  /**
   * The change itself: a conditional update (only from a status the event allows, so two
   * staff clicking at once change it once), the side effects, and the audit entry.
   */
  private async move(
    staff: StaffActor,
    a: Loaded,
    event: StatusEvent,
    action: string,
    data: Prisma.AppointmentUpdateManyMutationInput = {},
    also?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const to = nextStatus(a.status, event)!;
    return this.prisma.$transaction(async (tx) => {
      const before = await appointmentState(tx, a.id);
      const { count } = await tx.appointment.updateMany({
        where: { id: a.id, status: { in: statusesFor(event) } },
        data: { ...data, status: to },
      });
      if (count === 0) throw conflict('INVALID_STATUS', 'Someone else changed this appointment just now. Reload and try again.');
      await also?.(tx);
      await this.audit.record(
        { actor: staff, action, entityType: 'Appointment', entityId: a.id, before, after: await appointmentState(tx, a.id) },
        tx,
      );
      const saved = await tx.appointment.findUniqueOrThrow({ where: { id: a.id } });
      return { id: saved.id, status: saved.status, checkedInAt: saved.checkedInAt?.toISOString() ?? null };
    });
  }
}

const PAST: Record<StatusEvent, string> = {
  CONFIRM: 'confirmed',
  CHECK_IN: 'checked in',
  COMPLETE: 'completed',
  NO_SHOW: 'marked as a no-show',
  CANCEL: 'cancelled',
  RESCHEDULE: 'moved',
};
