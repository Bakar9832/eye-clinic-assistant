import { HttpStatus, Injectable } from '@nestjs/common';
import type { Role } from '../auth/permissions.js';
import { Clock } from '../clock.js';
import { PrismaClient, type AuditActorType, type AuditSource, type Prisma } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { forbiddenKeysIn, type Snapshot } from './snapshots.js';

/** Who is acting. The id always comes from the session, never from a request body. */
export interface Actor {
  type: AuditActorType;
  id?: string;
  ip?: string;
  /** A staff member's role (StaffGuard sets it). Looked up if missing. */
  role?: Role;
  /** Where it came from, if not the usual for the actor type (the agent's tools say AGENT). */
  source?: AuditSource;
  /** The chat the action came from, if any. Only the guardrail log uses it; the audit log doesn't store it. */
  conversationId?: string;
}

export const SYSTEM: Actor = { type: 'SYSTEM' };

/**
 * The names of the fields a request actually set. Not Object.keys(body): validated DTO
 * classes carry every declared field, unset ones as undefined.
 */
export function changedFields(body: object): string[] {
  return Object.entries(body)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
}

export interface AuditInput {
  actor: Actor;
  action: string;
  entityType?: string;
  entityId?: string;
  /** Safe details only: never codes, tokens, dates of birth or doctors' notes. */
  details?: Prisma.InputJsonObject;
  /** Why. Required when staff cancel, move, change the doctor or merge (REASON_REQUIRED). */
  reason?: string;
  /** The entity's safe state before and after: build them with audit/snapshots.ts. */
  before?: Snapshot | null;
  after?: Snapshot | null;
}

/** The usual source for each kind of actor. */
const DEFAULT_SOURCE: Record<AuditActorType, AuditSource> = { PATIENT: 'WEB', STAFF: 'STAFF', SYSTEM: 'SYSTEM' };

/** Staff must say why they did these. (A patient may, but needn't.) */
export const REASON_REQUIRED = ['APPOINTMENT_CANCELLED', 'APPOINTMENT_RESCHEDULED', 'DOCTOR_CHANGED', 'APPOINTMENT_MERGED'];
export const MIN_REASON = 3;

export const reasonRequired = () =>
  httpError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', `Please give a reason (at least ${MIN_REASON} characters).`);

/** The same rule, checked up front by staff routes so nothing is computed for nothing. */
export function requireReason(reason: string | undefined): string {
  const trimmed = reason?.trim() ?? '';
  if (trimmed.length < MIN_REASON) throw reasonRequired();
  return trimmed;
}

/** Writes to the append-only audit log, optionally inside the caller's transaction. */
@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
  ) {}

  /**
   * Pass the caller's transaction (tx) whenever the event describes a change: then the
   * change and its entry are saved together or not at all. Throwing here (a missing
   * reason, a forbidden key) rolls the change back too.
   */
  async record(event: AuditInput, db: Prisma.TransactionClient | PrismaClient = this.prisma) {
    const { actor } = event;
    const reason = event.reason?.trim() || undefined;
    if (actor.type === 'STAFF' && REASON_REQUIRED.includes(event.action) && (!reason || reason.length < MIN_REASON)) {
      throw reasonRequired();
    }
    const forbidden = [event.before, event.after, event.details].flatMap(forbiddenKeysIn);
    if (forbidden.length > 0) {
      // A programming error, not the user's: say which key, so it's fixed in the snapshot.
      throw new Error(`Audit entry ${event.action} would store sensitive fields: ${forbidden.join(', ')}`);
    }

    await db.auditEvent.create({
      data: {
        at: this.clock.now(),
        actorType: actor.type,
        actorId: actor.id,
        actorRole: await this.roleOf(actor, db),
        source: actor.source ?? DEFAULT_SOURCE[actor.type],
        ip: actor.ip,
        action: event.action,
        entityType: event.entityType,
        entityId: event.entityId,
        details: event.details,
        reason,
        before: event.before ?? undefined,
        after: event.after ?? undefined,
      },
    });
  }

  private async roleOf(actor: Actor, db: Prisma.TransactionClient | PrismaClient): Promise<Role | null> {
    if (actor.type === 'PATIENT') return 'PATIENT';
    if (actor.type !== 'STAFF' || !actor.id) return null;
    if (actor.role) return actor.role;
    const staff = await db.staffUser.findUnique({ where: { id: actor.id }, select: { role: true } });
    return staff?.role ?? null;
  }
}
