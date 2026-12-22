import { HttpStatus } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import type { StaffActor } from '../staff/staff.guard.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The appointment, if this doctor did its exam; otherwise 404 (no such appointment) or
 * 403 NOT_YOUR_PATIENT. Shared by outcomes and care plans: "only the doctor who did the
 * exam" is one rule, written once.
 *
 * `doing` finishes the refusal: "Only the doctor who did this exam can <doing>."
 */
export async function ownExam(prisma: PrismaClient, doctor: StaffActor, appointmentId: string, doing: string) {
  const notFound = httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
  if (!UUID.test(appointmentId)) throw notFound;

  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { allocations: true, outcome: true },
  });
  if (!appointment) throw notFound;

  // Holds of a cancelled appointment are inactive, so look at the ones for its current time.
  const examinedByMe = appointment.allocations.some(
    (a) => a.resourceId === doctor.resourceId && a.startsAt >= appointment.startsAt && a.endsAt <= appointment.endsAt,
  );
  if (!examinedByMe) {
    throw httpError(HttpStatus.FORBIDDEN, 'NOT_YOUR_PATIENT', `Only the doctor who did this exam can ${doing}.`);
  }
  return appointment;
}

export const isUuid = (value: string) => UUID.test(value);
