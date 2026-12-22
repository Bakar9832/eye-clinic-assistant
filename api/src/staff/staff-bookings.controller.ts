import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { trim } from '../auth/auth.dto.js';
import { IsEmail, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { BookDto } from '../booking/booking.dto.js';
import { BookingService } from '../booking/booking.service.js';
import { Clock } from '../clock.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { can, Requires } from '../auth/permissions.js';
import { CurrentStaff, StaffGuard, type StaffActor } from './staff.guard.js';
import { carePlanWord } from '../care-plans/care-plans.service.js';
import { AuditService } from '../audit/audit.service.js';
import { normaliseEmail } from '../auth/auth.service.js';
import { parseDateOfBirth } from '../me/date-of-birth.js';
import { isUniqueViolation } from '../prisma/db-errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "+92 300-123 4567" → "+923001234567": what the database's CHECK accepts. */
export const normalisePhone = (phone: string) => phone.replace(/[\s\-().]/g, '');

/**
 * A walk-in or phone-in patient, created by staff: enough to book (name and date of
 * birth, as every booking needs) and to reach them (email or phone, at least one).
 * They can log in later by signing up with that email.
 */
class NewPatientDto {
  @IsString() @Length(1, 100) fullName!: string;
  @IsString() dateOfBirth!: string;
  @IsOptional() @Transform(trim) @IsEmail({}, { message: 'email must be an email address' }) email?: string;
  @IsOptional() @IsString() @Matches(/^\+?[\d\s\-().]{7,25}$/, { message: 'phone must be a phone number' }) phone?: string;
}

class OverrideDto {
  /** Why the soft rules are being bent. Kept in the audit log. */
  @IsString()
  @Length(10, 300, { message: 'override reason must be 10-300 characters' })
  reason!: string;
}

class StaffBookDto extends BookDto {
  /**
   * Staff say who they're booking for. Patients can never send this field; staff can,
   * because their role allows it, and every such booking is audited with their id.
   */
  @IsUUID()
  patientId!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OverrideDto)
  override?: OverrideDto;
}

/** Reception and admins booking on a patient's behalf (phone calls, the front desk). */
@Controller('staff')
@UseGuards(StaffGuard)
export class StaffBookingsController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly booking: BookingService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  @Post('patients')
  @Requires('patient.create')
  @HttpCode(HttpStatus.CREATED)
  async createPatient(@CurrentStaff() staff: StaffActor, @Body() body: NewPatientDto) {
    const email = body.email ? normaliseEmail(body.email) : null;
    const phone = body.phone ? normalisePhone(body.phone) : null;
    if (!email && !phone) {
      throw httpError(HttpStatus.BAD_REQUEST, 'CONTACT_REQUIRED', 'Give an email address or a phone number (or both).');
    }
    if (phone && !/^\+?\d{7,15}$/.test(phone)) throw httpError(HttpStatus.BAD_REQUEST, 'INVALID_INPUT', 'phone must be 7-15 digits.');
    const dateOfBirth = parseDateOfBirth(body.dateOfBirth, this.clock.now());

    // Same email or phone = the same person: say so, and let staff use the existing record.
    const existing = await this.prisma.patient.findFirst({
      where: { OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])] },
      select: { id: true },
    });
    if (existing) {
      throw httpError(HttpStatus.CONFLICT, 'PATIENT_EXISTS', 'A patient with this email or phone already exists.', { patientId: existing.id });
    }

    try {
      const patient = await this.prisma.$transaction(async (tx) => {
        const created = await tx.patient.create({ data: { fullName: body.fullName.trim(), dateOfBirth, email, phone } });
        // Which contact details exist, not what they are.
        await this.audit.record(
          { actor: staff, action: 'PATIENT_CREATED', entityType: 'Patient', entityId: created.id, after: { hasEmail: !!email, hasPhone: !!phone } },
          tx,
        );
        return created;
      });
      return { id: patient.id, fullName: patient.fullName, email: patient.email, phone: patient.phone };
    } catch (error) {
      // Two desks registering the same person at once: the unique index decides.
      if (isUniqueViolation(error)) throw httpError(HttpStatus.CONFLICT, 'PATIENT_EXISTS', 'A patient with this email or phone already exists.');
      throw error;
    }
  }

  /**
   * One patient's profile for staff: contact details and visits. Never the date of birth
   * (only whether it's set: it guards results). A doctor sees only patients whose exam
   * they have (had) on their schedule; others read as not found.
   */
  @Get('patients/:id')
  @Requires('patient.view_profile')
  async patientProfile(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    // Staff who may search all patients see any of them; a doctor only their own.
    const seesAll = can(staff.role, 'patient.search');
    const doctorId = seesAll ? null : staff.resourceId;
    const patient = UUID.test(id) && (seesAll || doctorId)
      ? await this.prisma.patient.findFirst({
          where: {
            id,
            // Booked with this doctor for an exam (current holds only, so not a visit moved away).
            ...(doctorId ? { appointments: { some: { allocations: { some: { resourceId: doctorId, active: true } } } } } : {}),
          },
          include: {
            appointments: {
              orderBy: { startsAt: 'desc' },
              take: 50,
              include: {
                appointmentType: { select: { code: true, name: true } },
                allocations: { where: { active: true }, include: { resource: { select: { kind: true, displayName: true } } } },
                carePlan: { select: { status: true, firstOpenedAt: true, lockedAt: true } },
              },
            },
          },
        })
      : null;
    if (!patient) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Patient not found.');
    await this.audit.record({ actor: staff, action: 'PATIENT_VIEWED', entityType: 'Patient', entityId: patient.id });
    return {
      id: patient.id,
      fullName: patient.fullName,
      email: patient.email,
      phone: patient.phone,
      hasDateOfBirth: patient.dateOfBirth !== null,
      canLogIn: patient.passwordHash !== null,
      appointments: patient.appointments.map((a) => ({
        id: a.id,
        reference: a.reference,
        start: a.startsAt.toISOString(),
        status: a.status,
        type: a.appointmentType,
        doctor: a.allocations.find((x) => x.resource.kind === 'OPTOMETRIST')?.resource.displayName ?? null,
        mergedIntoId: a.mergedIntoId,
        // For the front desk: whether the doctor's care plan went out and was read. Never its items.
        carePlan: carePlanWord(a.carePlan),
        carePlanLocked: a.carePlan?.lockedAt != null,
      })),
    };
  }

  /** Find a patient by name, email or phone. Enough to identify them; no date of birth. */
  @Get('patients')
  @Requires('patient.search')
  async findPatients(@CurrentStaff() staff: StaffActor, @Query('query') query?: string) {
    const q = query?.trim() ?? '';
    if (q.length < 2) throw httpError(HttpStatus.BAD_REQUEST, 'INVALID_INPUT', 'Search for at least 2 characters.');
    const patients = await this.prisma.patient.findMany({
      where: {
        OR: [
          { fullName: { contains: q, mode: 'insensitive' } },
          { email: { contains: q.toLowerCase() } },
          ...(normalisePhone(q).length >= 4 && /^\+?\d+$/.test(normalisePhone(q)) ? [{ phone: { contains: normalisePhone(q) } }] : []),
        ],
      },
      select: { id: true, fullName: true, email: true, phone: true },
      orderBy: { fullName: 'asc' },
      take: 20,
    });
    // Whose records were shown, not what was typed (it may be a name).
    await this.audit.record({
      actor: staff,
      action: 'PATIENTS_SEARCHED',
      entityType: 'Patient',
      details: { found: patients.length, patientIds: patients.map((p) => p.id) },
    });
    return patients;
  }

  @Post('appointments')
  @Requires('appointment.book_for_patient')
  @HttpCode(HttpStatus.CREATED)
  async book(@CurrentStaff() staff: StaffActor, @Body() body: StaffBookDto) {
    const appointment = await this.booking.bookByStaff(
      body.patientId,
      { typeCode: body.typeCode, start: new Date(body.start), doctorId: body.doctorId, override: body.override },
      this.clock.now(),
      staff,
    );
    return {
      id: appointment.id,
      reference: appointment.reference,
      start: appointment.startsAt.toISOString(),
      end: appointment.endsAt.toISOString(),
      status: appointment.status,
    };
  }
}
