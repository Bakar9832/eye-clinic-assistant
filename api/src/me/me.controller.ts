import { Body, Controller, Get, HttpStatus, Patch, UseGuards } from '@nestjs/common';
import { IsISO8601, IsOptional, IsString, Length, Validate } from 'class-validator';
import { AuditService, changedFields } from '../audit/audit.service.js';
import { CurrentPatient, SessionGuard, type PatientActor } from '../auth/session.guard.js';
import { Clock } from '../clock.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { IsTimezone } from '../http/is-timezone.js';
import { parseDateOfBirth } from './date-of-birth.js';
import { Requires } from '../auth/permissions.js';
import { profileState } from '../audit/snapshots.js';

class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  fullName?: string;

  /** YYYY-MM-DD. Can be set once; changing it later goes through the clinic. */
  @IsOptional()
  @IsISO8601({ strict: true })
  @Length(10, 10, { message: 'dateOfBirth must look like 1990-01-15' })
  dateOfBirth?: string;

  @IsOptional()
  @Validate(IsTimezone)
  timezone?: string;
}

/** The logged-in patient's own profile. Every query is scoped by the id from the session. */
@Controller('me')
@UseGuards(SessionGuard)
export class MeController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  @Get()
  @Requires('account.self')
  async profile(@CurrentPatient() me: PatientActor) {
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: me.id } });
    await this.audit.record({ actor: me, action: 'PROFILE_VIEWED', entityType: 'Patient', entityId: me.id });
    return toProfile(patient);
  }

  @Patch()
  @Requires('account.self')
  async update(@CurrentPatient() me: PatientActor, @Body() body: UpdateProfileDto) {
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: me.id } });

    // The date of birth is the second check before results are shown. If a stolen
    // session could change it, that check would be worthless.
    if (body.dateOfBirth !== undefined && patient.dateOfBirth !== null) {
      throw httpError(
        HttpStatus.CONFLICT,
        'DOB_ALREADY_SET',
        'Your date of birth is already set. Please contact the clinic to change it.',
      );
    }
    const dateOfBirth = body.dateOfBirth === undefined ? undefined : parseDateOfBirth(body.dateOfBirth, this.clock.now());

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.patient.update({
        where: { id: me.id },
        data: { fullName: body.fullName?.trim(), dateOfBirth, timezone: body.timezone },
      });
      // Which fields changed, never their values (except the time zone).
      await this.audit.record(
        {
          actor: me,
          action: 'PROFILE_UPDATED',
          entityType: 'Patient',
          entityId: me.id,
          details: { fields: changedFields(body) },
          before: profileState(patient),
          after: profileState(row),
        },
        tx,
      );
      return row;
    });
    return toProfile(updated);
  }
}

/** The date of birth is never sent back: it's the second factor for results. */
function toProfile(p: { email: string | null; fullName: string | null; dateOfBirth: Date | null; timezone: string | null }) {
  return {
    email: p.email,
    fullName: p.fullName,
    hasDateOfBirth: p.dateOfBirth !== null,
    timezone: p.timezone,
    profileComplete: p.fullName !== null && p.dateOfBirth !== null,
  };
}
