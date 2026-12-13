import { HttpStatus, Injectable } from '@nestjs/common';
import { httpError } from '../http/http-error.js';
import { DateTime } from 'luxon';
import { AuditService, SYSTEM, type Actor } from '../audit/audit.service.js';
import { appointmentState } from '../audit/snapshots.js';
import { AvailabilityService, type SlotQuery } from '../availability/availability.service.js';
import type { Slot } from '../availability/types.js';
import { clinicSettings } from '../clinic-settings.js';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { isOverlapViolation, isUniqueViolation } from '../prisma/db-errors.js';
import { SchedulingError, type Reason } from '../scheduling-error.js';
import { recordGuardrail } from '../guardrails/guardrails.js';
import { generateReference } from './reference.js';
import { ACTIVE, nextStatus, statusesFor } from '../appointments/status.js';

export interface BookingRequest {
  typeCode: string;
  /** The start time the patient chose. The end is never taken from the caller. */
  start: Date;
  doctorId?: string;
}

export interface StaffBookingRequest extends BookingRequest {
  /** Present = staff accept breaking the soft rules listed in the warning, for this reason. */
  override?: { reason: string };
}

export interface RescheduleRequest {
  start: Date;
  /** Omitted = keep the same doctor. */
  doctorId?: string;
  /** Why. Optional for a patient; staff must give one (the audit log refuses otherwise). */
  reason?: string;
  /** How the audit log names it: a move, or staff changing only the doctor. */
  action?: 'APPOINTMENT_RESCHEDULED' | 'DOCTOR_CHANGED';
}

/** Staff merge two visits of one patient into one: `otherId` is cancelled, `keepId` kept. */
export interface MergeRequest {
  keepId: string;
  otherId: string;
  /** The kept visit's time, on the same day. Omitted = where it already is. */
  start?: Date;
  /** The kept visit's doctor. Omitted = its current one. */
  doctorId?: string;
  reason: string;
}

/** How many times to retry when another booking grabbed a resource at the same moment. */
const MAX_ATTEMPTS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Books, moves and cancels appointments.
 *
 * patientId always comes from the server side (the session), never from a request
 * body. Every change and its audit entry are written in one transaction.
 */
@Injectable()
export class BookingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
  ) {}

  /**
   * A patient books for themselves (chat, calendar, or the seed). The patient rules apply:
   * no staff-only types, the per-day limit and, for the patient's own actions, the rate
   * limit. Staff book through bookByStaff, which skips them.
   */
  async book(patientId: string, request: BookingRequest, now = new Date(), actor: Actor = SYSTEM) {
    return this.loggingRefusals('BOOK', patientId, actor, now, () => this.bookChecked(patientId, request, now, actor));
  }

  private async bookChecked(patientId: string, request: BookingRequest, now: Date, actor: Actor) {
    await this.requireCompleteProfile(patientId);
    await this.refuseStaffOnlyType(request.typeCode);
    await this.refuseTooManyChanges(patientId, now, actor);
    await this.refuseOverDailyLimit(patientId, request.start, now);
    const query = { typeCode: request.typeCode, day: await this.clinicDay(request.start), doctorId: request.doctorId, now };
    return this.placeOnSlot(query, request.start, now, (slot, typeId) => this.createAppointment(patientId, typeId, slot, actor));
  }

  /**
   * Reception or an admin books for a patient. Within the rules it's an ordinary booking.
   * Outside them, only soft rules (working hours, the grid) can be bent, and only when
   * the request carries override.reason after staff have seen the warnings. Hard rules
   * (other bookings, leave, skills, the past, midnight) are never bent, and the database
   * still refuses any overlap.
   */
  async bookByStaff(patientId: string, request: StaffBookingRequest, now: Date, actor: Actor) {
    await this.requireCompleteProfile(patientId);
    if (request.start < now) {
      throw new SchedulingError('INVALID_SLOT', [{ code: 'IN_THE_PAST', message: 'That time has already passed.' }]);
    }
    const query = { typeCode: request.typeCode, day: await this.clinicDay(request.start), doctorId: request.doctorId, now };

    try {
      return await this.placeOnSlot(query, request.start, now, (slot, typeId) =>
        this.createAppointment(patientId, typeId, slot, actor),
      );
    } catch (error) {
      if (!(error instanceof SchedulingError && error.code === 'INVALID_SLOT')) throw error;
    }

    const { type, slot, warnings } = await this.availability.overrideAt(query, request.start);
    if (!slot) {
      throw new SchedulingError('INVALID_SLOT', [
        {
          code: 'NOT_AVAILABLE',
          message:
            'Not possible even with an override: someone needed is on leave, busy, not qualified, ' +
            'or the visit would run past midnight.',
        },
      ]);
    }
    if (!request.override) throw new SchedulingError('OVERRIDE_REQUIRED', warnings);

    try {
      return await this.createAppointment(
        patientId,
        type.id,
        slot,
        actor,
        { override: true, warnings: warnings.map((w) => w.message) },
        request.override.reason,
      );
    } catch (error) {
      if (isOverlapViolation(error)) throw slotTaken();
      throw error;
    }
  }

  /**
   * Moves a patient's own upcoming appointment. The reference stays the same, so their
   * ticket stays valid. Old and new are swapped in one transaction: if the new time is
   * taken, nothing changes.
   */
  async reschedule(
    patientId: string,
    appointmentId: string,
    request: RescheduleRequest,
    now = new Date(),
    actor: Actor = SYSTEM,
  ) {
    return this.loggingRefusals('RESCHEDULE', patientId, actor, now, () =>
      this.rescheduleChecked(patientId, appointmentId, request, now, actor),
    );
  }

  private async rescheduleChecked(patientId: string, appointmentId: string, request: RescheduleRequest, now: Date, actor: Actor) {
    if (!UUID.test(appointmentId)) throw notFound();
    const appointment = await this.prisma.appointment.findFirst({
      where: { id: appointmentId, patientId },
      include: { appointmentType: true, allocations: { where: { active: true }, include: { resource: true } } },
    });
    if (!appointment) throw notFound();
    if (!nextStatus(appointment.status, 'RESCHEDULE') || appointment.startsAt <= now) throw notChangeable();
    await this.refuseTooManyChanges(patientId, now, actor);
    // A patient's rule: staff moving a visit aren't held to it (as with staff bookings).
    if (actor.type !== 'STAFF') await this.refuseOverDailyLimit(patientId, request.start, now, appointmentId);

    const doctorId =
      request.doctorId ?? appointment.allocations.find((a) => a.resource.kind === 'OPTOMETRIST')?.resourceId;
    const query: SlotQuery = {
      typeCode: appointment.appointmentType.code,
      day: await this.clinicDay(request.start),
      doctorId,
      now,
      ignoreAppointmentId: appointmentId,
    };

    return this.placeOnSlot(query, request.start, now, (slot) =>
      this.prisma.$transaction(async (tx) => {
        const before = await appointmentState(tx, appointmentId);
        await this.moveInTx(tx, appointmentId, patientId, slot, now);
        await this.audit.record(
          {
            actor,
            action: request.action ?? 'APPOINTMENT_RESCHEDULED',
            entityType: 'Appointment',
            entityId: appointmentId,
            details: { from: appointment.startsAt.toISOString(), to: slot.start.toISOString() },
            reason: request.reason,
            before,
            after: await appointmentState(tx, appointmentId),
          },
          tx,
        );
        return tx.appointment.findUniqueOrThrow({
          where: { id: appointmentId },
          include: { allocations: { where: { active: true } } },
        });
      }),
    );
  }

  /**
   * Puts an appointment on a new slot: the row's times (a confirmed visit at a new time
   * needs confirming again, so back to BOOKED) and its resource holds. Conditional, in
   * case it was cancelled or checked in meanwhile. Runs inside the caller's transaction.
   */
  private async moveInTx(tx: Prisma.TransactionClient, appointmentId: string, patientId: string, slot: Slot, now: Date) {
    const { count } = await tx.appointment.updateMany({
      where: { id: appointmentId, patientId, status: { in: statusesFor('RESCHEDULE') }, startsAt: { gt: now } },
      data: { startsAt: slot.start, endsAt: slot.end, status: nextStatus('CONFIRMED', 'RESCHEDULE')! },
    });
    if (count === 0) throw notChangeable();

    // Release the old holds first, so the new ones can overlap them (10:00 → 10:15).
    await tx.resourceAllocation.updateMany({ where: { appointmentId, active: true }, data: { active: false } });
    await tx.resourceAllocation.createMany({
      data: slot.assignments.map((a) => ({ appointmentId, resourceId: a.resourceId, startsAt: a.start, endsAt: a.end })),
    });
  }

  /**
   * Staff give an appointment another doctor at the same time. The new doctor must be
   * free then (and the rest of the visit is re-planned around them), as for any booking.
   */
  async changeDoctor(appointmentId: string, doctorId: string, reason: string, now: Date, actor: Actor) {
    if (!UUID.test(appointmentId)) throw notFound();
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { allocations: { where: { active: true }, include: { resource: true } } },
    });
    if (!appointment) throw notFound();
    const current = appointment.allocations.find((a) => a.resource.kind === 'OPTOMETRIST')?.resourceId;
    if (!current) throw httpError(HttpStatus.CONFLICT, 'NO_EXAM', 'This visit has no exam, so it has no doctor.');
    if (current === doctorId) throw httpError(HttpStatus.CONFLICT, 'SAME_DOCTOR', 'That doctor is already assigned.');
    return this.reschedule(
      appointment.patientId,
      appointmentId,
      { start: appointment.startsAt, doctorId, reason, action: 'DOCTOR_CHANGED' },
      now,
      actor,
    );
  }

  /**
   * Staff merge two visits of one patient into one: same type, same clinic day, both
   * still to come and changeable. The other is cancelled and points at the one kept;
   * the kept one moves to the chosen time and doctor, if any (the other's freed time
   * may be used). One transaction: if any part fails, nothing changes. Never longer
   * than one visit of that type, and never a new appointment.
   */
  async merge(request: MergeRequest, now: Date, actor: Actor) {
    const { keepId, otherId } = request;
    if (!UUID.test(keepId) || !UUID.test(otherId)) throw notFound();
    if (keepId === otherId) throw cannotMerge('SAME_APPOINTMENT', 'Choose two different appointments.');

    const load = (id: string) =>
      this.prisma.appointment.findUnique({
        where: { id },
        include: { appointmentType: true, allocations: { where: { active: true }, include: { resource: true } } },
      });
    const [keep, other] = await Promise.all([load(keepId), load(otherId)]);
    if (!keep || !other) throw notFound();
    if (keep.patientId !== other.patientId) throw cannotMerge('DIFFERENT_PATIENTS', 'Both visits must be for the same patient.');
    if (keep.appointmentTypeId !== other.appointmentTypeId) {
      throw cannotMerge('DIFFERENT_TYPES', 'Only two visits of the same type can be merged.');
    }
    const day = await this.clinicDay(keep.startsAt);
    if ((await this.clinicDay(other.startsAt)) !== day) throw cannotMerge('DIFFERENT_DAYS', 'Only two visits on the same day can be merged.');
    for (const a of [keep, other]) {
      if (!nextStatus(a.status, 'CANCEL') || a.startsAt <= now) {
        throw cannotMerge('NOT_MERGEABLE', 'Both visits must still be to come, and not checked in.');
      }
    }

    const start = request.start ?? keep.startsAt;
    if ((await this.clinicDay(start)) !== day) throw cannotMerge('DIFFERENT_DAYS', 'The merged visit stays on the same day.');
    const currentDoctor = keep.allocations.find((a) => a.resource.kind === 'OPTOMETRIST')?.resourceId;
    const doctorId = request.doctorId ?? currentDoctor;
    const moves = start.getTime() !== keep.startsAt.getTime() || doctorId !== currentDoctor;

    const save = (slot: Slot | null) =>
      this.prisma.$transaction(async (tx) => {
        const keepBefore = await appointmentState(tx, keepId);
        const otherBefore = await appointmentState(tx, otherId);

        // Conditional, like any cancel: it may have changed since it was read.
        const { count } = await tx.appointment.updateMany({
          where: { id: otherId, status: { in: statusesFor('CANCEL') }, startsAt: { gt: now } },
          data: { status: nextStatus('BOOKED', 'CANCEL')!, cancelledAt: now, mergedIntoId: keepId },
        });
        if (count === 0) throw cannotMerge('NOT_MERGEABLE', 'The other visit changed meanwhile. Reload and try again.');
        await tx.resourceAllocation.updateMany({ where: { appointmentId: otherId }, data: { active: false } });

        if (slot) await this.moveInTx(tx, keepId, keep.patientId, slot, now);

        await this.audit.record(
          {
            actor,
            action: 'APPOINTMENT_CANCELLED',
            entityType: 'Appointment',
            entityId: otherId,
            details: { mergedInto: keepId },
            reason: request.reason,
            before: otherBefore,
            after: await appointmentState(tx, otherId),
          },
          tx,
        );
        await this.audit.record(
          {
            actor,
            action: 'APPOINTMENT_MERGED',
            entityType: 'Appointment',
            entityId: keepId,
            details: { merged: otherId },
            reason: request.reason,
            before: keepBefore,
            after: await appointmentState(tx, keepId),
          },
          tx,
        );
        return tx.appointment.findUniqueOrThrow({ where: { id: keepId } });
      });

    if (!moves) return save(null);
    const query: SlotQuery = { typeCode: keep.appointmentType.code, day, doctorId, now, ignoreAppointmentId: [keepId, otherId] };
    return this.placeOnSlot(query, start, now, (slot) => save(slot));
  }

  /** A patient cancels one of their own future appointments (or staff, for them, with a reason). */
  async cancel(patientId: string, appointmentId: string, now = new Date(), actor: Actor = SYSTEM, reason?: string) {
    return this.loggingRefusals('CANCEL', patientId, actor, now, () => this.cancelChecked(patientId, appointmentId, now, actor, reason));
  }

  private async cancelChecked(patientId: string, appointmentId: string, now: Date, actor: Actor, reason?: string) {
    if (!UUID.test(appointmentId)) throw notFound();
    await this.refuseTooManyChanges(patientId, now, actor);

    return this.prisma.$transaction(async (tx) => {
      const appointment = await tx.appointment.findFirst({ where: { id: appointmentId, patientId } });
      if (!appointment) throw notFound();
      const before = await appointmentState(tx, appointmentId);

      // Conditional update: if two cancels race, only one changes the row.
      const { count } = await tx.appointment.updateMany({
        where: { id: appointmentId, patientId, status: { in: statusesFor('CANCEL') }, startsAt: { gt: now } },
        data: { status: nextStatus('BOOKED', 'CANCEL')!, cancelledAt: now },
      });
      if (count === 0) {
        throw new SchedulingError('NOT_CANCELLABLE', [
          { code: 'NOT_CANCELLABLE', message: 'Only upcoming appointments that have not been checked in can be cancelled.' },
        ]);
      }

      // Kept for history, but no longer blocks anyone's calendar.
      await tx.resourceAllocation.updateMany({ where: { appointmentId }, data: { active: false } });
      await this.audit.record(
        {
          actor,
          action: 'APPOINTMENT_CANCELLED',
          entityType: 'Appointment',
          entityId: appointmentId,
          reason,
          before,
          after: await appointmentState(tx, appointmentId),
        },
        tx,
      );
      return tx.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    });
  }

  /**
   * Every refusal of a patient's own action goes to the guardrail log for staff (spec:
   * log every rejected or blocked action: patient, action, reason, time). Here, the one
   * place all patient bookings pass through, so chat, calendar and the Confirm button
   * can't skip it. Staff and system actions aren't logged: they aren't guarded.
   */
  private async loggingRefusals<T>(action: string, patientId: string, actor: Actor, now: Date, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof SchedulingError && actor.type === 'PATIENT') {
        await recordGuardrail(this.prisma, {
          kind: 'BLOCKED',
          patientId,
          conversationId: actor.conversationId,
          action,
          reasonCode: error.code,
          message: error.reasons.map((r) => r.message).join(' '),
          at: now,
        });
      }
      throw error;
    }
  }

  /**
   * Finds the requested start among the real slots and saves it. If another booking
   * takes a resource at the same moment, the database refuses ours (exclusion
   * constraint) and we look again: a different technician or doctor may still be free.
   */
  private async placeOnSlot<T>(
    query: SlotQuery,
    start: Date,
    now: Date,
    save: (slot: Slot, typeId: string) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      // Recalculate every attempt: the database is the truth, not what the patient saw earlier.
      const { settings, type, slots } = await this.availability.getSlots(query);

      const slot = slots.find((s) => s.start.getTime() === start.getTime());
      if (!slot) {
        // First look: the request itself breaks a rule. Later look: it was fine a moment
        // ago, so someone else just took it.
        if (attempt === 1) throw new SchedulingError('INVALID_SLOT', this.explain(start, settings, type.steps, now));
        throw slotTaken();
      }

      try {
        return await save(slot, type.id);
      } catch (error) {
        if (isOverlapViolation(error)) {
          if (attempt < MAX_ATTEMPTS) continue;
          throw slotTaken();
        }
        throw error;
      }
    }
  }

  private async requireCompleteProfile(patientId: string) {
    const patient = await this.prisma.patient.findUnique({ where: { id: patientId } });
    if (!patient) throw new SchedulingError('NOT_FOUND', [{ code: 'NOT_FOUND', message: 'Patient not found.' }]);
    if (patient.fullName === null || patient.dateOfBirth === null) {
      throw new SchedulingError('PROFILE_INCOMPLETE', [
        { code: 'PROFILE_INCOMPLETE', message: 'Please add your name and date of birth before booking.' },
      ]);
    }
  }

  /**
   * At most ClinicSetting.maxAppointmentsPerDay upcoming BOOKED appointments per patient
   * on one clinic day, of any type (0 = no limit). A second one is almost always a
   * mistake (the agent once "moved" an appointment by booking another), and a family
   * books one Family check-up instead. Only upcoming BOOKED ones count, so after missing
   * a 10:00 visit the patient can still book 15:00. The refusal names the existing
   * booking, so it can be moved instead.
   *
   * Staff bookings skip this check. Not race-proof like double booking: two simultaneous
   * requests could both pass, which costs a cancellation, not a clash.
   */
  private async refuseOverDailyLimit(patientId: string, start: Date, now: Date, ignoreId?: string) {
    const { timezone, maxAppointmentsPerDay } = await clinicSettings(this.prisma);
    if (maxAppointmentsPerDay <= 0) return;
    const day = DateTime.fromJSDate(start, { zone: timezone }).startOf('day');
    const sameDay = await this.prisma.appointment.findMany({
      where: {
        patientId,
        status: { in: ACTIVE },
        startsAt: { gt: now, gte: day.toJSDate(), lt: day.plus({ days: 1 }).toJSDate() },
        ...(ignoreId ? { id: { not: ignoreId } } : {}),
      },
      include: { appointmentType: true },
      orderBy: { startsAt: 'asc' },
    });
    if (sameDay.length < maxAppointmentsPerDay) return;

    const [existing] = sameDay;
    const time = DateTime.fromJSDate(existing.startsAt, { zone: timezone }).toFormat('h:mm a');
    throw new SchedulingError('ALREADY_BOOKED', [
      {
        code: 'ALREADY_BOOKED',
        message:
          `You already have a ${existing.appointmentType.name} at ${time} that day (${existing.reference}). ` +
          'You can move that one instead. For several family members, book one Family check-up.',
      },
    ]);
  }

  /**
   * Urgent visits are for staff to give after triage. A patient saying "urgent" or
   * "emergency" never unlocks them or moves anyone up the queue; urgency is a flag for
   * staff, not a priority the patient can set.
   */
  private async refuseStaffOnlyType(typeCode: string) {
    const type = await this.prisma.appointmentType.findUnique({ where: { code: typeCode } });
    if (!type?.isUrgent) return; // unknown types are refused later, with the list of services
    throw new SchedulingError('STAFF_ONLY_TYPE', [
      {
        code: 'STAFF_ONLY_TYPE',
        message:
          `${type.name}s are arranged by the clinic's staff. ` +
          'For sudden vision loss, severe pain or an eye injury, go to the nearest emergency department now; ' +
          'otherwise book a regular appointment and staff will review it.',
      },
    ]);
  }

  /**
   * At most bookingActionLimit book/move/cancel actions by the patient within
   * bookingActionWindowMin minutes, counted from the audit log (so it covers chat and the
   * calendar alike). Only the patient's own actions count and are limited: staff and the
   * seed are exempt.
   */
  private async refuseTooManyChanges(patientId: string, now: Date, actor: Actor) {
    if (actor.type !== 'PATIENT') return;
    const { bookingActionLimit, bookingActionWindowMin } = await clinicSettings(this.prisma);
    const recent = await this.prisma.auditEvent.count({
      where: {
        actorType: 'PATIENT',
        actorId: patientId,
        action: { in: ['APPOINTMENT_BOOKED', 'APPOINTMENT_RESCHEDULED', 'APPOINTMENT_CANCELLED'] },
        at: { gt: new Date(now.getTime() - bookingActionWindowMin * 60_000) },
      },
    });
    if (recent < bookingActionLimit) return;
    throw new SchedulingError('TOO_MANY_CHANGES', [
      {
        code: 'TOO_MANY_CHANGES',
        message:
          `You've made ${recent} booking changes in the last ${bookingActionWindowMin} minutes. ` +
          'Please wait a little, or ask for a call from the clinic and staff will sort it out with you.',
      },
    ]);
  }

  /** The clinic-local day a start time falls on. */
  private async clinicDay(start: Date) {
    const { timezone } = await clinicSettings(this.prisma);
    return DateTime.fromJSDate(start, { zone: timezone }).toISODate()!;
  }

  /** The appointment, all its allocations and the audit entry: saved together or not at all. */
  private async createAppointment(
    patientId: string,
    appointmentTypeId: string,
    slot: Slot,
    actor: Actor,
    details?: Prisma.InputJsonObject,
    reason?: string,
  ) {
    for (let tries = 0; ; tries++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const appointment = await tx.appointment.create({
            data: {
              reference: generateReference(),
              patientId,
              appointmentTypeId,
              startsAt: slot.start,
              endsAt: slot.end,
              allocations: {
                create: slot.assignments.map((a) => ({ resourceId: a.resourceId, startsAt: a.start, endsAt: a.end })),
              },
            },
            include: { allocations: true },
          });
          await this.audit.record(
            {
              actor,
              action: 'APPOINTMENT_BOOKED',
              entityType: 'Appointment',
              entityId: appointment.id,
              details,
              reason,
              after: await appointmentState(tx, appointment.id),
            },
            tx,
          );
          return appointment;
        });
      } catch (error) {
        // 31^6 ≈ 887 million codes, so a clash is very rare; just draw another.
        if (isUniqueViolation(error) && tries < 5) continue;
        throw error;
      }
    }
  }

  /** Every rule the requested start breaks, for the patient, the agent and (later) staff overrides. */
  private explain(
    requestedStart: Date,
    settings: { timezone: string; slotGridMin: number },
    steps: { offsetMin: number; durationMin: number }[],
    now: Date,
  ): Reason[] {
    const reasons: Reason[] = [];
    const start = DateTime.fromJSDate(requestedStart, { zone: settings.timezone });
    const visitLength = Math.max(...steps.map((s) => s.offsetMin + s.durationMin));

    if (start.minute % settings.slotGridMin !== 0 || start.second !== 0 || start.millisecond !== 0) {
      reasons.push({
        code: 'NOT_ON_GRID',
        message: `Appointments start every ${settings.slotGridMin} minutes.`,
      });
    }
    if (requestedStart < now) {
      reasons.push({ code: 'IN_THE_PAST', message: 'That time has already passed.' });
    }
    // Ending exactly at midnight is fine; ending later is not.
    if (start.plus({ minutes: visitLength }) > start.startOf('day').plus({ days: 1 })) {
      reasons.push({ code: 'CROSSES_MIDNIGHT', message: 'The visit would run past midnight.' });
    }
    if (reasons.length === 0) {
      reasons.push({
        code: 'NOT_AVAILABLE',
        message: 'Not every part of this visit has a free, qualified person or machine at that time.',
      });
    }
    return reasons;
  }
}

/** Someone else's appointment looks exactly like a missing one, so ids can't be probed. */
function notFound() {
  return new SchedulingError('NOT_FOUND', [{ code: 'NOT_FOUND', message: 'Appointment not found.' }]);
}

function cannotMerge(code: string, message: string) {
  return httpError(HttpStatus.CONFLICT, code, message);
}

function notChangeable() {
  return new SchedulingError('NOT_CHANGEABLE', [
    { code: 'NOT_CHANGEABLE', message: 'Only upcoming, booked appointments can be moved.' },
  ]);
}

function slotTaken() {
  return new SchedulingError('SLOT_TAKEN', [
    { code: 'SLOT_TAKEN', message: 'Someone else booked that time a moment ago. Please choose another.' },
  ]);
}
