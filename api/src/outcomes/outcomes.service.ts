import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { clinicSettings } from '../clinic-settings.js';
import { PrismaClient, type OutcomeCode } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import type { StaffActor } from '../staff/staff.guard.js';
import { outcomeState } from '../audit/snapshots.js';
import { nextStatus, statusesFor } from '../appointments/status.js';

export interface OutcomeInput {
  code: OutcomeCode;
  patientNote: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The doctor decides: only the doctor who did the exam records its outcome, and only
 * they may correct it, within the clinic's edit window. Audit entries say that an
 * outcome was recorded or corrected, never what it says.
 */
@Injectable()
export class OutcomesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
  ) {}

  async record(doctor: StaffActor, appointmentId: string, input: OutcomeInput, now: Date) {
    const appointment = await this.ownExam(doctor, appointmentId);
    if (appointment.outcome || appointment.status === 'COMPLETED') {
      throw httpError(HttpStatus.CONFLICT, 'ALREADY_RECORDED', 'An outcome is already recorded. Correct it instead.');
    }
    if (appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW') {
      throw httpError(HttpStatus.CONFLICT, 'NOT_RECORDABLE', `This appointment is ${appointment.status === 'CANCELLED' ? 'cancelled' : 'marked as a no-show'}.`);
    }
    // Recording the outcome is what completes an exam (there is no separate check-out),
    // so it follows the same rule as any completion: the patient must be checked in.
    if (!nextStatus(appointment.status, 'COMPLETE')) {
      throw httpError(HttpStatus.CONFLICT, 'NOT_CHECKED_IN', 'The patient has not been checked in yet.');
    }

    return this.prisma.$transaction(async (tx) => {
      const before = await outcomeState(tx, appointmentId);
      // Conditional: if two saves race, only one moves the appointment to COMPLETED.
      const { count } = await tx.appointment.updateMany({
        where: { id: appointmentId, status: { in: statusesFor('COMPLETE') } },
        data: { status: nextStatus('CHECKED_IN', 'COMPLETE')! },
      });
      if (count === 0) throw httpError(HttpStatus.CONFLICT, 'ALREADY_RECORDED', 'An outcome is already recorded.');

      const outcome = await tx.outcome.create({
        data: { appointmentId, ...input, recordedByStaffId: doctor.id, recordedAt: now },
      });
      await this.audit.record(
        { actor: doctor, action: 'OUTCOME_RECORDED', entityType: 'Appointment', entityId: appointmentId, before, after: await outcomeState(tx, appointmentId) },
        tx,
      );
      return outcome;
    });
  }

  /** The outcome of this doctor's own exam, and until when they may still correct it. */
  async forCorrection(doctor: StaffActor, appointmentId: string) {
    await this.ownExam(doctor, appointmentId);
    const outcome = await this.prisma.outcome.findUnique({ where: { appointmentId } });
    if (!outcome) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'No outcome has been recorded yet.');
    if (outcome.recordedByStaffId !== doctor.id) {
      throw httpError(HttpStatus.FORBIDDEN, 'NOT_YOUR_OUTCOME', 'Only the doctor who recorded it can correct it.');
    }
    // Measured from the first recording, so corrections can't keep the window open.
    const { outcomeEditWindowHours } = await clinicSettings(this.prisma);
    return { outcome, outcomeEditWindowHours, editableUntil: new Date(outcome.recordedAt.getTime() + outcomeEditWindowHours * 3_600_000) };
  }

  async correct(doctor: StaffActor, appointmentId: string, input: OutcomeInput, now: Date) {
    const { outcomeEditWindowHours, editableUntil } = await this.forCorrection(doctor, appointmentId);
    if (now > editableUntil) {
      throw httpError(
        HttpStatus.CONFLICT,
        'EDIT_WINDOW_CLOSED',
        `Outcomes can only be corrected within ${outcomeEditWindowHours} hours of being recorded.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const before = await outcomeState(tx, appointmentId);
      const previous = await tx.outcome.findUniqueOrThrow({ where: { appointmentId }, select: { patientNote: true } });
      const updated = await tx.outcome.update({ where: { appointmentId }, data: { ...input, correctedAt: now } });
      await this.audit.record(
        {
          actor: doctor,
          action: 'OUTCOME_CORRECTED',
          entityType: 'Appointment',
          entityId: appointmentId,
          // Whether the note changed, never the note itself.
          details: { noteChanged: previous.patientNote !== updated.patientNote },
          before,
          after: await outcomeState(tx, appointmentId),
        },
        tx,
      );
      return updated;
    });
  }

  /** New-prescription results still waiting for their glasses, longest-waiting first. */
  waitingForGlasses() {
    return this.prisma.outcome.findMany({
      where: { code: 'NEW_PRESCRIPTION', glassesReadyAt: null },
      orderBy: { recordedAt: 'asc' },
      include: { appointment: { include: { patient: { select: { fullName: true } } } }, recordedBy: true },
    });
  }

  /**
   * Any staff member marks a new prescription's glasses as ready to collect; the patient
   * is then emailed once (NotificationsService). There is no undo: the email may already
   * have gone, so a mistake is fixed by phoning the patient.
   */
  async markGlassesReady(staff: StaffActor, appointmentId: string, now: Date) {
    const outcome = UUID.test(appointmentId) ? await this.prisma.outcome.findUnique({ where: { appointmentId } }) : null;
    if (!outcome) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'No result has been recorded for this appointment.');
    if (outcome.code !== 'NEW_PRESCRIPTION') {
      throw httpError(HttpStatus.CONFLICT, 'NO_NEW_GLASSES', 'Only a new prescription has glasses to collect.');
    }

    return this.prisma.$transaction(async (tx) => {
      const before = await outcomeState(tx, appointmentId);
      // Conditional, so two clicks (or two staff) mark it, and audit it, only once.
      const { count } = await tx.outcome.updateMany({
        where: { appointmentId, glassesReadyAt: null },
        data: { glassesReadyAt: now },
      });
      if (count === 0) throw httpError(HttpStatus.CONFLICT, 'ALREADY_MARKED', 'These glasses are already marked as ready.');
      await this.audit.record(
        { actor: staff, action: 'GLASSES_READY', entityType: 'Appointment', entityId: appointmentId, before, after: await outcomeState(tx, appointmentId) },
        tx,
      );
      return tx.outcome.findUniqueOrThrow({ where: { appointmentId } });
    });
  }

  /** The patient's most recent outcome, by appointment date. */
  latestFor(patientId: string) {
    return this.prisma.outcome.findFirst({
      where: { appointment: { patientId } },
      orderBy: { appointment: { startsAt: 'desc' } },
      include: { appointment: { include: { appointmentType: true } }, recordedBy: true },
    });
  }

  /** The appointment, if this doctor did its exam. */
  private async ownExam(doctor: StaffActor, appointmentId: string) {
    const notFound = httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
    if (!UUID.test(appointmentId)) throw notFound;

    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { allocations: true, outcome: true },
    });
    if (!appointment) throw notFound;

    // Holds of a cancelled appointment are inactive, so look at the ones for its current time.
    const examinedByMe = appointment.allocations.some(
      (a) => a.resourceId === doctor.resourceId && a.startsAt >= appointment.startsAt && a.endsAt <= appointment.endsAt,
    );
    if (!examinedByMe) {
      throw httpError(HttpStatus.FORBIDDEN, 'NOT_YOUR_PATIENT', 'Only the doctor who did this exam can record its outcome.');
    }
    return appointment;
  }
}
