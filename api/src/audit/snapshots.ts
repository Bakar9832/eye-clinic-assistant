import type { Prisma, PrismaClient } from '../generated/prisma/client.js';

/**
 * What the audit log keeps as an entity's "before" and "after". One function per entity,
 * all here, so it's easy to see (and review) exactly what is stored.
 *
 * The rule: structured, non-sensitive state only. Never a doctor's note, a handoff's
 * reason, a date of birth, a password or token hash, or any other free text a person
 * typed. Times are ISO strings, people are ids.
 */

type Db = Prisma.TransactionClient | PrismaClient;
export type Snapshot = Prisma.InputJsonObject;

/** Keys that must never appear in before/after/details. AuditService refuses them. */
export const FORBIDDEN_KEYS = [
  'patientNote',
  'note',
  'notes',
  'dateOfBirth',
  'passwordHash',
  'tokenHash',
  'codeHash',
  'message',
  'reason',
  // A care plan's directions (and an item's defaults) are what the doctor told the patient.
  'directions',
  'defaultDirections',
  // A care plan link works on its own (with the date of birth), so it is never stored.
  'token',
];

/** Where the appointment is, when, with whom, and its status. */
export async function appointmentState(db: Db, appointmentId: string): Promise<Snapshot | null> {
  const a = await db.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      appointmentType: { select: { code: true } },
      allocations: { where: { active: true }, include: { resource: { select: { id: true, kind: true } } } },
    },
  });
  if (!a) return null;
  return {
    reference: a.reference,
    patientId: a.patientId,
    status: a.status,
    type: a.appointmentType.code,
    start: a.startsAt.toISOString(),
    end: a.endsAt.toISOString(),
    doctorId: a.allocations.find((x) => x.resource.kind === 'OPTOMETRIST')?.resourceId ?? null,
    resourceIds: [...new Set(a.allocations.map((x) => x.resourceId))].sort(),
  };
}

/** The appointment's status and its structured outcome code. The doctor's note is not here. */
export async function outcomeState(db: Db, appointmentId: string): Promise<Snapshot | null> {
  const a = await db.appointment.findUnique({
    where: { id: appointmentId },
    select: { status: true, outcome: { select: { code: true, glassesReadyAt: true } } },
  });
  if (!a) return null;
  return {
    status: a.status,
    outcome: a.outcome?.code ?? null,
    glassesReady: a.outcome ? a.outcome.glassesReadyAt !== null : false,
  };
}

/**
 * A care plan's state: whether it was sent and opened, its version and how many items.
 * Never the items: their names and directions are what the doctor recommended.
 */
export function carePlanState(
  p: { status: string; version: number; sendCount: number; firstOpenedAt: Date | null; lockedAt: Date | null; _count: { items: number } } | null,
): Snapshot | null {
  if (!p) return null;
  return {
    status: p.status,
    version: p.version,
    itemCount: p._count.items,
    sendCount: p.sendCount,
    opened: p.firstOpenedAt !== null,
    locked: p.lockedAt !== null,
  };
}

/** The care plan of an appointment, read for the audit log (inside the caller's transaction). */
export async function carePlanStateOf(db: Db, appointmentId: string): Promise<Snapshot | null> {
  const plan = await db.carePlan.findUnique({ where: { appointmentId }, include: { _count: { select: { items: true } } } });
  return carePlanState(plan);
}

/** An item on the clinic's list: what kind and whether offered. Its directions are left out. */
export function careItemState(i: { code: string; kind: string; active: boolean }): Snapshot {
  return { code: i.code, kind: i.kind, active: i.active };
}

/** A handoff's kind and status. Its reason may describe symptoms, so it is left out. */
export function handoffState(h: { kind: string; status: string }): Snapshot {
  return { kind: h.kind, status: h.status };
}

/** Only the settings that changed, before or after. */
export function pick(row: Record<string, unknown>, fields: string[]): Snapshot {
  return Object.fromEntries(fields.map((f) => [f, toJson(row[f])])) as Snapshot;
}

/** An appointment type's timings and whether it's offered. */
export function appointmentTypeState(t: {
  typicalMin: number;
  active: boolean;
  steps: { position: number; offsetMin: number; durationMin: number }[];
}): Snapshot {
  return {
    typicalMin: t.typicalMin,
    active: t.active,
    steps: t.steps.map((s) => ({ position: s.position, offsetMin: s.offsetMin, durationMin: s.durationMin })),
  };
}

export function workingHoursState(rows: { weekday: number; startMin: number; endMin: number }[]): Snapshot {
  return {
    windows: [...rows]
      .sort((a, b) => a.weekday - b.weekday || a.startMin - b.startMin)
      .map((w) => ({ weekday: w.weekday, startMin: w.startMin, endMin: w.endMin })),
  };
}

export function staffUserState(u: { role: string; active: boolean }): Snapshot {
  return { role: u.role, active: u.active };
}

/** Whether name and date of birth are set (never their values), and the time zone. */
export function profileState(p: { fullName: string | null; dateOfBirth: Date | null; timezone: string | null }): Snapshot {
  return { hasFullName: p.fullName !== null, hasDateOfBirthSet: p.dateOfBirth !== null, timezone: p.timezone };
}

function toJson(value: unknown): Prisma.InputJsonValue | null {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value as Prisma.InputJsonValue;
}

/** The forbidden keys found anywhere in a JSON value (for AuditService's check). */
export function forbiddenKeysIn(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(forbiddenKeysIn);
  return Object.entries(value).flatMap(([k, v]) => [...(FORBIDDEN_KEYS.includes(k) ? [k] : []), ...forbiddenKeysIn(v)]);
}
