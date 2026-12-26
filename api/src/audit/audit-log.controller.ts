import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsNumberString, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { Requires } from '../auth/permissions.js';
import { AuditSource, PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { AuditService } from './audit.service.js';

const ROLES = ['PATIENT', 'STAFF', 'DOCTOR', 'ADMIN', 'ENGINEER'];

/** The admin page's filters. All optional; together they narrow (AND). */
class AuditQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsString() @Length(1, 60) action?: string;
  @IsOptional() @IsIn(ROLES) actorRole?: string;
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @IsIn(Object.values(AuditSource)) source?: AuditSource;
  @IsOptional() @IsString() @Length(1, 40) entityType?: string;
  @IsOptional() @IsUUID() entityId?: string;
  /** Everything about one patient: by them, on their record, or on their appointments. */
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @IsNumberString({ no_symbols: true }) @Length(1, 19) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

/**
 * The audit log, read-only, for admins. There is no route that changes or deletes an
 * entry, and the database refuses UPDATE, DELETE and TRUNCATE on the table anyway.
 */
@Controller('staff/audit')
@UseGuards(StaffGuard)
@Requires('auditlog.view')
export class AuditLogController {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@CurrentStaff() admin: StaffActor, @Query() q: AuditQuery) {
    const limit = q.limit ?? 50;
    const where: Prisma.AuditEventWhereInput = {
      at: { gte: q.from ? new Date(q.from) : undefined, lt: q.to ? new Date(q.to) : undefined },
      action: q.action,
      actorRole: q.actorRole,
      actorId: q.actorId,
      source: q.source,
      entityType: q.entityType,
      entityId: q.entityId,
      ...(q.patientId
        ? {
            OR: [
              { actorId: q.patientId },
              { entityId: q.patientId },
              { before: { path: ['patientId'], equals: q.patientId } },
              { after: { path: ['patientId'], equals: q.patientId } },
            ],
          }
        : {}),
    };

    // Newest first, by seq; the cursor is the last seq of the previous page, so new rows
    // arriving meanwhile don't shift the pages.
    const rows = await this.prisma.auditEvent.findMany({
      where: q.cursor ? { AND: [where, { seq: { lt: BigInt(q.cursor) } }] } : where,
      orderBy: { seq: 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);

    // Reading the log is itself logged: who looked, with which filters.
    const filters = Object.fromEntries(Object.entries(q).filter(([k, v]) => v !== undefined && k !== 'cursor' && k !== 'limit'));
    await this.audit.record({ actor: admin, action: 'AUDIT_LOG_VIEWED', details: { filters, found: page.length } });

    const names = await this.namesOf(page);
    return {
      entries: page.map((e) => ({
        id: e.id,
        at: e.at.toISOString(),
        actor: { type: e.actorType, id: e.actorId, role: e.actorRole, name: e.actorId ? (names.get(e.actorId) ?? null) : null },
        source: e.source,
        action: e.action,
        entityType: e.entityType,
        entityId: e.entityId,
        reason: e.reason,
        before: e.before,
        after: e.after,
        details: e.details,
        ip: e.ip,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].seq.toString() : null,
    };
  }

  /** Display names for the actors on this page: staff names, patients' names. */
  private async namesOf(rows: { actorType: string; actorId: string | null }[]) {
    const ids = (type: string) => [...new Set(rows.filter((r) => r.actorType === type && r.actorId).map((r) => r.actorId!))];
    const [staff, patients] = await Promise.all([
      this.prisma.staffUser.findMany({ where: { id: { in: ids('STAFF') } }, select: { id: true, displayName: true } }),
      this.prisma.patient.findMany({ where: { id: { in: ids('PATIENT') } }, select: { id: true, fullName: true } }),
    ]);
    return new Map<string, string | null>([
      ...staff.map((s) => [s.id, s.displayName] as const),
      ...patients.map((p) => [p.id, p.fullName] as const),
    ]);
  }
}
