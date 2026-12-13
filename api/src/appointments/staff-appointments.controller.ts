import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { requireReason } from '../audit/audit.service.js';
import { Requires } from '../auth/permissions.js';
import { BookingService } from '../booking/booking.service.js';
import { Clock } from '../clock.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { AppointmentStatusService } from './appointment-status.service.js';

/** Why: required (3+ characters) for every change staff make here except the status steps. */
class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class MoveDto extends ReasonDto {
  @IsISO8601() start!: string;
  /** Omitted = keep the doctor. */
  @IsOptional() @IsUUID() doctorId?: string;
}

class DoctorDto extends ReasonDto {
  @IsUUID() doctorId!: string;
}

class MergeDto extends ReasonDto {
  /** The other visit: it is cancelled, "merged into" this one. */
  @IsUUID() otherId!: string;
  @IsOptional() @IsISO8601() start?: string;
  @IsOptional() @IsUUID() doctorId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The front desk's actions on any patient's appointment: the status steps (the doctor
 * completes an exam by recording the outcome instead), and cancel, move, change the
 * doctor and merge, each with a reason. All go through the same services as the
 * patient's own changes, so the same rules and the database constraints apply.
 */
@Controller('staff/appointments')
@UseGuards(StaffGuard)
export class StaffAppointmentsController {
  constructor(
    private readonly status: AppointmentStatusService,
    private readonly booking: BookingService,
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
  ) {}

  @Post(':id/confirm')
  @Requires('appointment.confirm')
  @HttpCode(HttpStatus.OK)
  confirm(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    return this.status.confirm(staff, id, this.clock.now());
  }

  @Post(':id/check-in')
  @Requires('appointment.checkin')
  @HttpCode(HttpStatus.OK)
  checkIn(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    return this.status.checkIn(staff, id, this.clock.now());
  }

  @Post(':id/check-out')
  @Requires('appointment.checkout')
  @HttpCode(HttpStatus.OK)
  checkOut(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    return this.status.checkOut(staff, id);
  }

  @Post(':id/no-show')
  @Requires('appointment.no_show')
  @HttpCode(HttpStatus.OK)
  noShow(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    return this.status.noShow(staff, id, this.clock.now());
  }

  @Post(':id/cancel')
  @Requires('appointment.change_any')
  @HttpCode(HttpStatus.OK)
  async cancel(@CurrentStaff() staff: StaffActor, @Param('id') id: string, @Body() body: ReasonDto) {
    const reason = requireReason(body.reason);
    const cancelled = await this.booking.cancel(await this.patientOf(id), id, this.clock.now(), staff, reason);
    return { id: cancelled.id, status: cancelled.status };
  }

  @Post(':id/move')
  @Requires('appointment.change_any')
  @HttpCode(HttpStatus.OK)
  async move(@CurrentStaff() staff: StaffActor, @Param('id') id: string, @Body() body: MoveDto) {
    const reason = requireReason(body.reason);
    const moved = await this.booking.reschedule(
      await this.patientOf(id),
      id,
      { start: new Date(body.start), doctorId: body.doctorId, reason },
      this.clock.now(),
      staff,
    );
    return this.view(moved.id);
  }

  @Post(':id/doctor')
  @Requires('appointment.assign_doctor')
  @HttpCode(HttpStatus.OK)
  async changeDoctor(@CurrentStaff() staff: StaffActor, @Param('id') id: string, @Body() body: DoctorDto) {
    const reason = requireReason(body.reason);
    const changed = await this.booking.changeDoctor(id, body.doctorId, reason, this.clock.now(), staff);
    return this.view(changed.id);
  }

  /** :id is the visit kept; body.otherId the one merged into it. */
  @Post(':id/merge')
  @Requires('appointment.merge')
  @HttpCode(HttpStatus.OK)
  async merge(@CurrentStaff() staff: StaffActor, @Param('id') id: string, @Body() body: MergeDto) {
    const reason = requireReason(body.reason);
    const kept = await this.booking.merge(
      { keepId: id, otherId: body.otherId, start: body.start ? new Date(body.start) : undefined, doctorId: body.doctorId, reason },
      this.clock.now(),
      staff,
    );
    return { ...(await this.view(kept.id)), merged: { id: body.otherId, status: 'CANCELLED', mergedIntoId: kept.id } };
  }

  /** Whose appointment it is: read from the appointment, never taken from the request. */
  private async patientOf(id: string) {
    const a = UUID.test(id) ? await this.prisma.appointment.findUnique({ where: { id }, select: { patientId: true } }) : null;
    if (!a) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
    return a.patientId;
  }

  private async view(id: string) {
    const a = await this.prisma.appointment.findUniqueOrThrow({
      where: { id },
      include: { allocations: { where: { active: true }, include: { resource: { select: { id: true, kind: true, displayName: true } } } } },
    });
    const doctor = a.allocations.find((x) => x.resource.kind === 'OPTOMETRIST')?.resource ?? null;
    return {
      id: a.id,
      reference: a.reference,
      status: a.status,
      start: a.startsAt.toISOString(),
      end: a.endsAt.toISOString(),
      doctor: doctor ? { id: doctor.id, displayName: doctor.displayName } : null,
    };
  }
}
