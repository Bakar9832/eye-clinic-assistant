import { Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { Requires } from '../auth/permissions.js';
import { Clock } from '../clock.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { AppointmentStatusService } from './appointment-status.service.js';

/** The front desk's status actions. The doctor completes an exam by recording the outcome instead. */
@Controller('staff/appointments')
@UseGuards(StaffGuard)
export class StaffAppointmentsController {
  constructor(
    private readonly status: AppointmentStatusService,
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
}
