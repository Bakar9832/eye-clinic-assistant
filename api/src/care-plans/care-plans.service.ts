import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { careItemState, carePlanStateOf } from '../audit/snapshots.js';
import { clinicSettings } from '../clinic-settings.js';
import { PrismaClient, type CareItemKind, type Prisma } from '../generated/prisma/client.js';
import { httpError } from '../http/http-error.js';
import { can } from '../auth/permissions.js';
import { isUuid, ownExam } from '../outcomes/own-exam.js';
import { isUniqueViolation } from '../prisma/db-errors.js';
import type { StaffActor } from '../staff/staff.guard.js';
import { CarePlanTokenService, expiresAt, linkFor } from './care-plan-token.service.js';
import { QUICK_STARTS } from './quick-starts.js';

export const MIN_ITEMS = 1;
export const MAX_ITEMS = 8;
export const MAX_DIRECTIONS = 300;

/** One line the doctor picked: an item from the clinic's list, and directions (default: the item's). */
export interface PlanLineInput {
  itemCode: string;
  directions?: string;
}

export interface CareItemInput {
  code: string;
  name: string;
  kind: CareItemKind;
  defaultDirections: string;
}

/** What front desk and admins may know about a plan. There is no field for its contents. */
export type CarePlanStatusView =
  | { status: 'NONE' }
  | { status: 'DRAFT' | 'SENT' | 'OPENED'; version: number; sentAt: string | null; firstOpenedAt: string | null; locked: boolean };

const WITH_ITEMS = {
  items: { orderBy: { position: 'asc' }, include: { careItem: { select: { code: true } } } },
} satisfies Prisma.CarePlanInclude;

export type CarePlanWithItems = Prisma.CarePlanGetPayload<{ include: typeof WITH_ITEMS }>;

/**
 * After-visit care plans. The doctor decides: only the doctor who did the exam writes,
 * sends or corrects its plan, picking from the clinic's own non-prescription items. The
 * code never picks, suggests or changes an item for them; it only checks the rules.
 *
 * The audit log says that a plan was saved, sent or corrected, and how many items it has.
 * Never which items, never the directions (FORBIDDEN_KEYS refuses them).
 */
@Injectable()
export class CarePlansService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
    private readonly tokens: CarePlanTokenService,
  ) {}

  // --- The clinic's list ----------------------------------------------------

  /** Doctors see the items they can pick (active ones); the admin sees all. */
  async catalogue(includeInactive: boolean) {
    const items = await this.prisma.careItem.findMany({
      where: includeInactive ? {} : { active: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    const active = new Set(items.filter((i) => i.active).map((i) => i.code));
    return {
      items: items.map((i) => ({ code: i.code, name: i.name, kind: i.kind, defaultDirections: i.defaultDirections, active: i.active })),
      // A quick start offers only items still on the list.
      quickStarts: QUICK_STARTS.map((q) => ({ key: q.key, name: q.name, itemCodes: q.itemCodes.filter((c) => active.has(c)) })),
    };
  }

  async createItem(admin: StaffActor, input: CareItemInput) {
    return this.prisma.$transaction(async (tx) => {
      try {
        const item = await tx.careItem.create({ data: input });
        await this.audit.record({ actor: admin, action: 'CARE_ITEM_CREATED', entityType: 'CareItem', entityId: item.id, after: careItemState(item) }, tx);
        return item;
      } catch (error) {
        if (isUniqueViolation(error)) throw httpError(HttpStatus.CONFLICT, 'CODE_TAKEN', `There is already an item with code ${input.code}.`);
        throw error;
      }
    });
  }

  /** The code stays (quick starts and old plans refer to it). Plans already written keep their own copy. */
  async updateItem(admin: StaffActor, code: string, change: Partial<Omit<CareItemInput, 'code'>> & { active?: boolean }) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.careItem.findUnique({ where: { code } });
      if (!before) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `No care item ${code}.`);
      const after = await tx.careItem.update({ where: { code }, data: change });
      await this.audit.record(
        {
          actor: admin,
          action: 'CARE_ITEM_UPDATED',
          entityType: 'CareItem',
          entityId: after.id,
          // Which fields changed, not their text.
          details: { fields: Object.keys(change).filter((k) => change[k as keyof typeof change] !== undefined) },
          before: careItemState(before),
          after: careItemState(after),
        },
        tx,
      );
      return after;
    });
  }

  // --- The doctor's plan ----------------------------------------------------

  /** The plan for this doctor's own exam (or null), and until when a sent one may be corrected. */
  async forDoctor(doctor: StaffActor, appointmentId: string, now: Date) {
    const appointment = await ownExam(this.prisma, doctor, appointmentId, 'see its care plan');
    const plan = await this.prisma.carePlan.findUnique({ where: { appointmentId }, include: WITH_ITEMS });
    const editableUntil = plan?.firstSentAt ? await this.editableUntil(plan.firstSentAt) : null;
    return {
      hasOutcome: appointment.outcome !== null,
      plan,
      editableUntil,
      // A draft is always editable; a sent plan only within the window.
      editable: plan === null || plan.status === 'DRAFT' || (editableUntil !== null && now <= editableUntil),
    };
  }

  /** Save (or start) a draft. A sent plan is changed with correct(), never here. */
  async saveDraft(doctor: StaffActor, appointmentId: string, lines: PlanLineInput[], now: Date) {
    const appointment = await ownExam(this.prisma, doctor, appointmentId, 'write its care plan');
    if (!appointment.outcome) {
      throw httpError(HttpStatus.CONFLICT, 'NO_OUTCOME', 'Record the outcome of this exam first, then add a care plan.');
    }
    const items = await this.checkLines(lines);

    return this.prisma.$transaction(async (tx) => {
      const before = await carePlanStateOf(tx, appointmentId);
      const existing = await tx.carePlan.findUnique({ where: { appointmentId } });
      if (existing?.status === 'SENT') {
        throw httpError(HttpStatus.CONFLICT, 'ALREADY_SENT', 'This care plan has been sent. Correct it instead.');
      }
      const plan = existing
        ? await tx.carePlan.update({ where: { id: existing.id }, data: { updatedAt: now } })
        : await this.createPlan(tx, appointmentId, doctor, now);
      await this.replaceItems(tx, plan.id, items);
      await this.audit.record(
        { actor: doctor, action: 'CARE_PLAN_SAVED', entityType: 'Appointment', entityId: appointmentId, before, after: await carePlanStateOf(tx, appointmentId) },
        tx,
      );
      return tx.carePlan.findUniqueOrThrow({ where: { id: plan.id }, include: WITH_ITEMS });
    });
  }

  /**
   * Send the plan to the patient. Sending a plan that was already sent ("Send again")
   * sends the same version again: a new email, and the link opens again if wrong dates
   * of birth had locked it.
   */
  async send(doctor: StaffActor, appointmentId: string, now: Date) {
    const appointment = await ownExam(this.prisma, doctor, appointmentId, 'send its care plan');
    const plan = await this.prisma.carePlan.findUnique({ where: { appointmentId } });
    if (!plan) throw httpError(HttpStatus.NOT_FOUND, 'NO_CARE_PLAN', 'Save a care plan first.');
    await this.requireDateOfBirth(appointment.patientId);

    return this.prisma.$transaction(async (tx) => {
      const before = await carePlanStateOf(tx, appointmentId);
      const resend = plan.status === 'SENT';
      // Conditional on the send count, so two clicks at once send (and audit) once.
      const { count } = await tx.carePlan.updateMany({
        where: { id: plan.id, sendCount: plan.sendCount },
        data: {
          status: 'SENT',
          ...(resend ? {} : { firstSentAt: now }),
          sentAt: now,
          sendCount: { increment: 1 },
          updatedAt: now,
          lockedAt: null,
          dobFailedAttempts: 0,
        },
      });
      if (count === 0) throw httpError(HttpStatus.CONFLICT, 'ALREADY_SENT', 'This care plan was just sent.');
      await this.audit.record(
        {
          actor: doctor,
          action: 'CARE_PLAN_SENT',
          entityType: 'Appointment',
          entityId: appointmentId,
          details: { resend },
          before,
          after: await carePlanStateOf(tx, appointmentId),
        },
        tx,
      );
      return tx.carePlan.findUniqueOrThrow({ where: { id: plan.id }, include: WITH_ITEMS });
    });
  }

  /**
   * Correct a sent plan, within the clinic's edit window (the same one as outcomes),
   * measured from the first send so corrections can't keep it open. A correction is a
   * new version, sent at once: the patient gets a new link and the old one stops working.
   */
  async correct(doctor: StaffActor, appointmentId: string, lines: PlanLineInput[], now: Date) {
    const appointment = await ownExam(this.prisma, doctor, appointmentId, 'correct its care plan');
    const plan = await this.prisma.carePlan.findUnique({ where: { appointmentId } });
    if (!plan || plan.status !== 'SENT' || !plan.firstSentAt) {
      throw httpError(HttpStatus.CONFLICT, 'NOT_SENT', 'Only a sent care plan is corrected. Save the draft instead.');
    }
    const editableUntil = await this.editableUntil(plan.firstSentAt);
    if (now > editableUntil) {
      const { outcomeEditWindowHours } = await clinicSettings(this.prisma);
      throw httpError(HttpStatus.CONFLICT, 'EDIT_WINDOW_CLOSED', `Care plans can only be corrected within ${outcomeEditWindowHours} hours of being sent.`);
    }
    await this.requireDateOfBirth(appointment.patientId);
    const items = await this.checkLines(lines);

    return this.prisma.$transaction(async (tx) => {
      const before = await carePlanStateOf(tx, appointmentId);
      const { count } = await tx.carePlan.updateMany({
        where: { id: plan.id, version: plan.version },
        data: {
          version: { increment: 1 },
          sentAt: now,
          sendCount: { increment: 1 },
          updatedAt: now,
          lockedAt: null,
          dobFailedAttempts: 0,
        },
      });
      if (count === 0) throw httpError(HttpStatus.CONFLICT, 'CHANGED', 'This care plan was just changed. Reload it and try again.');
      await this.replaceItems(tx, plan.id, items);
      await this.audit.record(
        { actor: doctor, action: 'CARE_PLAN_CORRECTED', entityType: 'Appointment', entityId: appointmentId, before, after: await carePlanStateOf(tx, appointmentId) },
        tx,
      );
      return tx.carePlan.findUniqueOrThrow({ where: { id: plan.id }, include: WITH_ITEMS });
    });
  }

  /**
   * "Copy link", for a patient with no email (a walk-in with only a phone): the front
   * desk, or the plan's own doctor, gets the same link the email would carry. Audited
   * as copied, without the link itself.
   */
  async shareLink(staff: StaffActor, appointmentId: string) {
    if (!isUuid(appointmentId)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
    // A doctor only for their own exams; the front desk for any patient.
    if (can(staff.role, 'careplan.write')) await ownExam(this.prisma, staff, appointmentId, 'share its care plan');

    const plan = await this.prisma.carePlan.findUnique({ where: { appointmentId } });
    if (!plan || plan.status !== 'SENT' || !plan.sentAt) {
      throw httpError(HttpStatus.CONFLICT, 'NOT_SENT', 'The doctor has not sent this care plan yet.');
    }
    if (plan.lockedAt) {
      throw httpError(HttpStatus.CONFLICT, 'LINK_LOCKED', 'The link is locked after too many wrong dates of birth. The doctor needs to send it again.');
    }
    await this.audit.record({ actor: staff, action: 'CARE_PLAN_LINK_COPIED', entityType: 'Appointment', entityId: appointmentId, details: { version: plan.version } });
    const token = this.tokens.mint({ id: plan.id, version: plan.version, sentAt: plan.sentAt });
    return { url: linkFor(token), expiresAt: expiresAt(plan.sentAt).toISOString() };
  }

  // --- Everyone else: status only ---------------------------------------------

  async status(appointmentId: string): Promise<CarePlanStatusView> {
    const plan = await this.prisma.carePlan.findUnique({
      where: { appointmentId },
      // Selected field by field: the items are never read here, so they can't leak from here.
      select: { status: true, version: true, sentAt: true, firstOpenedAt: true, lockedAt: true },
    });
    if (!plan) return { status: 'NONE' };
    return {
      status: carePlanWord(plan),
      version: plan.version,
      sentAt: plan.sentAt?.toISOString() ?? null,
      firstOpenedAt: plan.firstOpenedAt?.toISOString() ?? null,
      locked: plan.lockedAt !== null,
    };
  }

  // --- Helpers ----------------------------------------------------------------

  private async createPlan(tx: Prisma.TransactionClient, appointmentId: string, doctor: StaffActor, now: Date) {
    try {
      return await tx.carePlan.create({ data: { appointmentId, createdByStaffId: doctor.id, createdAt: now, updatedAt: now } });
    } catch (error) {
      // Two first saves at once: one appointment has one plan, so the other is told to reload.
      if (isUniqueViolation(error)) throw httpError(HttpStatus.CONFLICT, 'CHANGED', 'This care plan was just saved. Reload it and try again.');
      throw error;
    }
  }

  /** The new lines replace the old ones, each with its own copy of the item's name. */
  private async replaceItems(tx: Prisma.TransactionClient, carePlanId: string, items: { careItemId: string; name: string; directions: string }[]) {
    await tx.carePlanItem.deleteMany({ where: { carePlanId } });
    await tx.carePlanItem.createMany({ data: items.map((item, i) => ({ carePlanId, position: i + 1, ...item })) });
  }

  /** 1 to 8 different active items from the clinic's list, each with 1-300 characters of directions. */
  private async checkLines(lines: PlanLineInput[]) {
    const invalid = (message: string) => httpError(HttpStatus.BAD_REQUEST, 'INVALID_CARE_PLAN', message);
    if (lines.length < MIN_ITEMS || lines.length > MAX_ITEMS) throw invalid(`A care plan has ${MIN_ITEMS} to ${MAX_ITEMS} items.`);
    const codes = lines.map((l) => l.itemCode);
    if (new Set(codes).size !== codes.length) throw invalid('Each item can be in the plan only once.');

    const found = await this.prisma.careItem.findMany({ where: { code: { in: codes }, active: true } });
    const byCode = new Map(found.map((i) => [i.code, i]));
    const unknown = codes.filter((c) => !byCode.has(c));
    // No free-text products: only items on the clinic's list can be in a plan.
    if (unknown.length > 0) throw invalid(`Not on the clinic's list of care items: ${unknown.join(', ')}.`);

    return lines.map((line) => {
      const item = byCode.get(line.itemCode)!;
      const directions = (line.directions ?? item.defaultDirections).trim();
      if (directions.length < 1 || directions.length > MAX_DIRECTIONS) {
        throw invalid(`Directions for "${item.name}" must be 1 to ${MAX_DIRECTIONS} characters.`);
      }
      return { careItemId: item.id, name: item.name, directions };
    });
  }

  /** The link asks for the date of birth, so a patient without one on file can't open it. */
  private async requireDateOfBirth(patientId: string) {
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: patientId }, select: { dateOfBirth: true } });
    if (!patient.dateOfBirth) {
      throw httpError(HttpStatus.CONFLICT, 'DOB_MISSING', "Ask the front desk to add the patient's date of birth first: the link asks for it.");
    }
  }

  private async editableUntil(firstSentAt: Date) {
    const { outcomeEditWindowHours } = await clinicSettings(this.prisma);
    return new Date(firstSentAt.getTime() + outcomeEditWindowHours * 3_600_000);
  }
}

/** One word for staff lists: OPENED once the patient has read any version of a sent plan. */
export function carePlanWord(plan: { status: 'DRAFT' | 'SENT'; firstOpenedAt: Date | null } | null): 'NONE' | 'DRAFT' | 'SENT' | 'OPENED' {
  if (!plan) return 'NONE';
  return plan.status === 'SENT' && plan.firstOpenedAt ? 'OPENED' : plan.status;
}
