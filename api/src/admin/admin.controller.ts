import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { trim } from '../auth/auth.dto.js';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  Validate,
  ValidateNested,
} from 'class-validator';
import { clinicSettings } from '../clinic-settings.js';
import { Clock } from '../clock.js';
import { PrismaClient, StaffRole } from '../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService, normaliseEmail } from '../auth/auth.service.js';
import { httpError } from '../http/http-error.js';
import { IsTimezone } from '../http/is-timezone.js';
import { Requires } from '../auth/permissions.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { AdminService } from './admin.service.js';

/** The same rule as the clinic_settings CHECK constraints. */
const PHONE = /^\+?[0-9][0-9 ()-]{5,29}$/;

class SettingsDto {
  @IsOptional() @IsString() @Length(1, 100) name?: string;
  /** Where the clinic is. Viewers' own zones are separate and come from their browsers. */
  @IsOptional() @Validate(IsTimezone) timezone?: string;
  @IsOptional() @IsIn([5, 10, 15, 20, 30, 60], { message: 'slotGridMin must be 5, 10, 15, 20, 30 or 60' }) slotGridMin?: number;
  @IsOptional() @IsBoolean() offerRecheckAfterNewPrescription?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(720) outcomeEditWindowHours?: number;
  /** Shown on care plans. Digits, spaces, dashes and brackets, with an optional leading +. */
  @IsOptional() @Matches(PHONE, { message: 'clinicPhone must be a phone number like +92 51 0000 100' }) clinicPhone?: string;
  @IsOptional() @Matches(PHONE, { message: 'emergencyPhone must be a phone number like +92 51 0000 199' }) emergencyPhone?: string;
  // Guardrails. 0 = off for the per-day limit, the chat cap and the stall threshold.
  @IsOptional() @IsInt() @Min(0) @Max(10) maxAppointmentsPerDay?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) bookingActionLimit?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1440) bookingActionWindowMin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100000) dailyChatMessageCap?: number;
  @IsOptional() @IsInt() @Min(0) @Max(200) stallMessageThreshold?: number;
}

class StepDurationDto {
  @IsInt() @Min(1) position!: number;
  @IsInt() @Min(1) @Max(180) durationMin!: number;
}

class TypeDto {
  @IsOptional() @IsInt() @Min(1) @Max(180) typicalMin?: number;
  @IsOptional() @IsString() @Length(1, 1000) prepInstructions?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StepDurationDto)
  stepDurations?: StepDurationDto[];
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

class WindowDto {
  @IsInt() @Min(1) @Max(7) weekday!: number;
  @Matches(HHMM, { message: 'start must look like 09:00' }) start!: string;
  @Matches(HHMM, { message: 'end must look like 17:00' }) end!: string;
}

class WorkingHoursDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => WindowDto)
  windows!: WindowDto[];
}

const WITH_ZONE = /(Z|[+-]\d{2}:\d{2})$/;

class TimeOffDto {
  @IsISO8601({ strict: true }) @Matches(WITH_ZONE, { message: 'start must include a time zone' }) start!: string;
  @IsISO8601({ strict: true }) @Matches(WITH_ZONE, { message: 'end must include a time zone' }) end!: string;
  @IsOptional() @IsString() @Length(1, 200) reason?: string;
}

class StaffUserDto {
  @IsBoolean() active!: boolean;
}

class NewStaffUserDto {
  @Transform(trim) @IsEmail({}, { message: 'email must be an email address' }) email!: string;
  @IsString() @Length(1, 100) displayName!: string;
  @IsIn(Object.values(StaffRole)) role!: StaffRole;
  /** DOCTOR only: an existing doctor resource without an account. Omitted = a new one. */
  @IsOptional() @IsUUID() resourceId?: string;
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** How the clinic runs. Changes are admin-only and audited; reading is open to all staff. */
@Controller('staff')
@UseGuards(StaffGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Get('resources')
  @Requires('schedule.manage')
  async resources() {
    const resources = await this.prisma.resource.findMany({
      include: { workingHours: { orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }] } },
      orderBy: [{ kind: 'asc' }, { displayName: 'asc' }],
    });
    const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return resources.map((r) => ({
      id: r.id,
      kind: r.kind,
      displayName: r.displayName,
      skills: r.skills ?? [],
      active: r.active,
      workingHours: r.workingHours.map((w) => ({ weekday: w.weekday, start: hhmm(w.startMin), end: hhmm(w.endMin) })),
    }));
  }

  @Get('settings')
  @Requires('settings.manage')
  async settings() {
    const s = await clinicSettings(this.prisma);
    return {
      name: s.name,
      timezone: s.timezone,
      slotGridMin: s.slotGridMin,
      offerRecheckAfterNewPrescription: s.offerRecheckAfterNewPrescription,
      outcomeEditWindowHours: s.outcomeEditWindowHours,
      clinicPhone: s.clinicPhone,
      emergencyPhone: s.emergencyPhone,
      maxAppointmentsPerDay: s.maxAppointmentsPerDay,
      bookingActionLimit: s.bookingActionLimit,
      bookingActionWindowMin: s.bookingActionWindowMin,
      dailyChatMessageCap: s.dailyChatMessageCap,
      stallMessageThreshold: s.stallMessageThreshold,
    };
  }

  @Patch('settings')
  @Requires('settings.manage')
  updateSettings(@CurrentStaff() admin: StaffActor, @Body() body: SettingsDto) {
    return this.admin.updateSettings(admin, body, this.clock.now());
  }

  @Patch('appointment-types/:code')
  @Requires('settings.manage')
  async updateType(@CurrentStaff() admin: StaffActor, @Param('code') code: string, @Body() body: TypeDto) {
    const type = await this.admin.updateType(admin, code, body);
    return {
      code: type.code,
      typicalMin: type.typicalMin,
      calendarMin: Math.max(...type.steps.map((s) => s.offsetMin + s.durationMin)),
      active: type.active,
      steps: type.steps.map((s) => ({
        position: s.position,
        resourceKind: s.resourceKind,
        offsetMin: s.offsetMin,
        durationMin: s.durationMin,
      })),
    };
  }

  @Put('resources/:id/working-hours')
  @Requires('schedule.manage')
  async replaceWorkingHours(@CurrentStaff() admin: StaffActor, @Param('id') id: string, @Body() body: WorkingHoursDto) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Resource not found.');
    const windows = body.windows.map((w) => ({ weekday: w.weekday, startMin: toMinutes(w.start), endMin: toMinutes(w.end) }));
    if (windows.some((w) => w.startMin >= w.endMin)) {
      throw httpError(HttpStatus.BAD_REQUEST, 'INVALID_INPUT', 'Each window must end after it starts.');
    }
    return this.admin.replaceWorkingHours(admin, id, windows, this.clock.now());
  }

  @Post('resources/:id/time-off')
  @Requires('schedule.manage')
  @HttpCode(HttpStatus.CREATED)
  async addTimeOff(@CurrentStaff() admin: StaffActor, @Param('id') id: string, @Body() body: TimeOffDto) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Resource not found.');
    const timeOff = await this.admin.addTimeOff(admin, id, new Date(body.start), new Date(body.end), body.reason);
    return { id: timeOff.id, start: timeOff.startsAt.toISOString(), end: timeOff.endsAt.toISOString() };
  }

  /** Staff accounts, for switching them on and off. */
  @Get('users')
  @Requires('staff.manage')
  async staffUsers() {
    const users = await this.prisma.staffUser.findMany({ orderBy: [{ role: 'asc' }, { displayName: 'asc' }] });
    return users.map((u) => ({ id: u.id, email: u.email, displayName: u.displayName, role: u.role, active: u.active }));
  }

  /** A new staff account; the person gets an emailed code to choose their own password. */
  @Post('users')
  @Requires('staff.manage')
  @HttpCode(HttpStatus.CREATED)
  async createStaffUser(@CurrentStaff() admin: StaffActor, @Body() body: NewStaffUserDto) {
    const user = await this.admin.createStaffUser(admin, { ...body, email: normaliseEmail(body.email), displayName: body.displayName.trim() });
    await this.auth.sendStaffSetupCode(user.id);
    return { id: user.id, email: user.email, displayName: user.displayName, role: user.role, resourceId: user.resourceId, active: user.active };
  }

  /** A new code, for a lost email or a forgotten password: the old password stops working once they choose a new one. */
  @Post('users/:id/setup-code')
  @Requires('staff.manage')
  @HttpCode(HttpStatus.ACCEPTED)
  async resendSetupCode(@CurrentStaff() admin: StaffActor, @Param('id') id: string) {
    const user = /^[0-9a-f-]{36}$/i.test(id) ? await this.prisma.staffUser.findUnique({ where: { id } }) : null;
    if (!user?.active) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Active staff member not found.');
    await this.auth.sendStaffSetupCode(user.id);
    await this.audit.record({ actor: admin, action: 'STAFF_SETUP_CODE_SENT', entityType: 'StaffUser', entityId: user.id });
    return { sent: true };
  }

  @Patch('users/:id')
  @Requires('staff.manage')
  async updateStaffUser(@CurrentStaff() admin: StaffActor, @Param('id') id: string, @Body() body: StaffUserDto) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Staff member not found.');
    const user = await this.admin.setStaffActive(admin, id, body.active);
    return { id: user.id, email: user.email, role: user.role, active: user.active };
  }
}
