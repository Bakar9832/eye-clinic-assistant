import { requestCallback } from '../guardrails/callbacks.js';
import { recordGuardrail } from '../guardrails/guardrails.js';
import { flagIfUrgentConversation } from '../guardrails/urgent.js';
import { HttpException, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { z } from 'zod';
import type { AgentIdentity } from '../agent/agent-token.service.js';
import { AuditService, type Actor } from '../audit/audit.service.js';
import { AvailabilityService } from '../availability/availability.service.js';
import type { Slot } from '../availability/types.js';
import { BookingService } from '../booking/booking.service.js';
import { clinicSettings } from '../clinic-settings.js';
import { Clock } from '../clock.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { OffersService } from '../offers/offers.service.js';
import { ResultsService } from '../results/results.service.js';
import { SchedulingError } from '../scheduling-error.js';
import { handoffState } from '../audit/snapshots.js';
import { CHANGEABLE } from '../appointments/status.js';
import { CarePlanLinkService } from '../care-plans/care-plan-link.service.js';
import type { PatientCarePlan } from '../care-plans/care-plan-view.js';

/** Shown by the web page next to the agent's reply, straight from the tool. Never sent to the LLM. */
export type Card =
  | { type: 'doctor_note'; note: string; doctorName: string; recordedAt: string; edited: boolean; editedAt: string | null }
  | { type: 'dob_prompt' }
  | { type: 'ticket'; reference: string; start: string; doctor: string | null; prepInstructions: string }
  // A free time the patient asked about. Its Confirm button books it from the page, so a
  // question is never turned into a booking by the model.
  | { type: 'booking_offer'; typeCode: string; typeName: string; start: string; doctorId: string | null; doctor: string | null }
  // Added by the chat (not a tool) when a conversation stalls: a button to ask for a call back.
  | { type: 'callback_offer'; loggedIn: boolean }
  // The real free times a tool found, as buttons. For a patient a tap books that time from the
  // page; for a guest it opens the booking page with that time chosen (nothing is booked).
  | { type: 'slot_choices'; typeCode: string; typeName: string; slots: { start: string; doctorId: string | null; doctor: string | null }[] }
  // The tool needs a login: Log in and Sign up buttons.
  | { type: 'login_prompt' }
  // The doctor's care plan, in full, for the patient to read. The model gets only that it exists.
  // Saved in the chat history with plan: null (see storedCards), so the page then links to Results.
  | { type: 'care_plan'; plan: PatientCarePlan | null };

/**
 * Cards as saved with a chat message. A care plan is kept out: the history route has no
 * date-of-birth check, and a saved copy would outlive a correction. The page shows a link
 * to Results in its place.
 */
export function storedCards(cards: Card[]): Card[] {
  return cards.map((c) => (c.type === 'care_plan' ? { type: 'care_plan', plan: null } : c));
}

/** One login box per reply, however many tools asked for a login. */
export function withoutRepeatedLogin(cards: Card[]): Card[] {
  const first = cards.findIndex((c) => c.type === 'login_prompt');
  return cards.filter((c, i) => c.type !== 'login_prompt' || i === first);
}

/** What a tool returns: `data` goes to the model, `cards` go to the page. */
export interface ToolResult {
  data: unknown;
  cards?: Card[];
  isError?: boolean;
}

// Each format is both checked (regex) and described: some model providers drop regex
// patterns from tool schemas, so the description is what tells the model the format.
const DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD in clinic time')
  .describe('A date in clinic time, YYYY-MM-DD, e.g. 2030-01-07.');
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
// Checked against the date (see clinicTime): a small model picked a Thursday, called it Friday and moved the visit there.
const WEEKDAY = z
  .enum(WEEKDAYS)
  .describe('The day of the week the patient wants, e.g. Friday. If they gave only a date, the weekday of that date. Must match date.');
const TIME = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour, in clinic time')
  .describe('A time in clinic time, 24-hour HH:MM, e.g. 09:30.');
const TYPE = z
  .string()
  .regex(/^[A-Z_]{1,50}$/, 'an appointment type code from list_appointment_types')
  .describe('An appointment type code from list_appointment_types, e.g. ROUTINE_EYE_TEST.');
const DOCTOR = z.string().min(2).max(60).describe('Doctor name, e.g. "Dr Ayesha". Leave out for any doctor.');
const REFERENCE = z
  .string()
  .regex(/^EC-[A-Z0-9]{6}$/, 'a booking reference like EC-7K3QFM')
  .describe("A booking reference from the patient's appointments, e.g. EC-7K3QFM.");

/**
 * Every tool's input. Strict objects: unknown fields (patientId, ...) are rejected, not
 * ignored. None of them has an identity field: who the patient is comes only from the
 * verified agent token, so the model can't choose whose data to touch.
 */
export const TOOL_INPUTS = {
  list_appointment_types: z.strictObject({}),
  check_availability: z.strictObject({
    type: TYPE,
    doctor: DOCTOR.optional(),
    date_from: DATE,
    date_to: DATE.optional().describe('Last day to search, at most 7 days after date_from. Default: date_from.'),
    time_from: TIME.optional().describe('Only slots starting at or after this clinic time, e.g. 09:00 for "morning".'),
    time_to: TIME.optional().describe('Only slots starting before this clinic time, e.g. 12:00 for "morning".'),
    near: TIME.optional().describe(
      'A time the patient asked about, e.g. 14:00. Each day then says whether that exact time is free ' +
        '(requested_time_free) and lists the free times closest to it.',
    ),
  }),
  propose_booking: z.strictObject({ type: TYPE, date: DATE, weekday: WEEKDAY, time: TIME, doctor: DOCTOR.optional() }),
  book: z.strictObject({ type: TYPE, date: DATE, weekday: WEEKDAY, time: TIME, doctor: DOCTOR.optional() }),
  reschedule: z.strictObject({
    reference: REFERENCE,
    date: DATE,
    weekday: WEEKDAY,
    time: TIME,
    doctor: DOCTOR.optional().describe('Leave out to keep the same doctor.'),
  }),
  cancel: z.strictObject({ reference: REFERENCE }),
  get_my_appointments: z.strictObject({}),
  get_my_outcome: z.strictObject({}),
  get_offers: z.strictObject({}),
  get_my_care_plan: z.strictObject({}),
  handoff_to_staff: z.strictObject({
    reason: z.string().min(1).max(500).describe('What the patient needs, in a sentence, for a member of staff.'),
  }),
  request_callback: z.strictObject({
    reason: z.string().min(1).max(500).describe('What the call is about, in a sentence, for a member of staff.'),
    preferred_time: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe('When suits the patient, in their words, e.g. "weekday afternoons". Leave out if they have no preference.'),
  }),
} as const;

export type ToolName = keyof typeof TOOL_INPUTS;

/**
 * The inputs as the model sees them: `type` lists the clinic's real codes, each with its
 * name. With only a format and one example, a small model copied the example
 * (ROUTINE_EYE_TEST) for a follow-up instead of looking the code up. The codes are read
 * from the database, so a new appointment type reaches the tools without a code change.
 * Listed, not enforced as an enum: an unknown service ("dental") then reaches the booking
 * code, whose refusal says in plain words that the clinic only offers eye care and what
 * it does offer. The schema's own enum error was protocol jargon.
 */
function toolInputs(types: { code: string; name: string }[]) {
  if (types.length === 0) return TOOL_INPUTS;
  const type = TYPE.describe(`The appointment type code: ${types.map((t) => `${t.code} = ${t.name}`).join(', ')}.`);
  return {
    ...TOOL_INPUTS,
    check_availability: TOOL_INPUTS.check_availability.extend({ type }),
    propose_booking: TOOL_INPUTS.propose_booking.extend({ type }),
    book: TOOL_INPUTS.book.extend({ type }),
  };
}

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  list_appointment_types:
    'Appointment types (code, name, how long the patient should expect, preparation) and which doctors do each.',
  check_availability:
    'Free start times for an appointment type, by clinic day. Times are clinic time (with the viewer\'s time if different). No login needed.',
  propose_booking:
    'For a QUESTION about one exact time ("Can I book 2pm?", "Is 2pm free?"). Checks that time without booking it. ' +
    'If it is free, the page shows a button for it; if not, it returns the closest free times, also shown as buttons. Never books.',
  book:
    'Book an appointment for the logged-in patient. Checks the time itself and refuses, with the reason, if it is ' +
    'not free, so there is no need to call check_availability first. Returns the ticket.',
  reschedule:
    "Move one of the logged-in patient's own upcoming appointments, by its reference, to a new time. Checks the " +
    'new time itself and refuses, with the reason, if it is not free.',
  cancel: "Cancel one of the logged-in patient's own upcoming appointments, by its reference.",
  get_my_appointments: "The logged-in patient's appointments, with references and status.",
  get_my_outcome:
    "The logged-in patient's latest result. Needs their date of birth confirmed in the secure box on the page " +
    '(never in the chat). The doctor\'s note is shown to the patient directly; never repeat, summarise or interpret it. ' +
    'For a new prescription it also says whether the glasses are ready to collect.',
  get_offers:
    "Offers that fit the logged-in patient's latest result, each shown only once. Needs the date-of-birth check. " +
    'Mention an offer once, briefly; never push it.',
  get_my_care_plan:
    "Whether the logged-in patient's doctor sent them a care plan after their latest visit (the visit date and how many " +
    'items). Needs the date-of-birth check. The plan itself is shown to the patient in a card; you never see it. ' +
    'Never name, repeat, explain or change any item or direction. For questions about it, or a different product, offer a call back.',
  handoff_to_staff:
    'Pass the conversation to clinic staff: medical questions, complaints, anything you are unsure about. No login needed.',
  request_callback:
    'Ask clinic staff to call the logged-in patient back; they use the contact details on the account. For: wanting a person, ' +
    'upset or confused, medical advice or what results mean, a task that failed twice (a tool said suggest_callback), ' +
    'or too many booking changes. Needs login.',
};

/** A refusal the model can read and explain. */
class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MAX_DAYS = 7;
/** Longer than an agent token lasts, so a turn is never forgotten while it can still act. */
const TURN_MEMORY_MS = 10 * 60_000;
/** Time buttons shown under a reply: enough to choose from, not a wall. */
const MAX_SLOT_BUTTONS = 8;
const MAX_SLOTS_PER_DAY = 16;
/** How many times to offer around a time the patient asked about. */
const NEAR_SLOTS = 4;

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The free slots closest to a clinic time (ties: the earlier one), back in time order. */
function closestTo<T extends { start: Date }>(near: string, slots: T[], clinicTime: (start: Date) => string): T[] {
  const distance = (s: T) => Math.abs(minutes(clinicTime(s.start)) - minutes(near));
  return [...slots]
    .sort((a, b) => distance(a) - distance(b) || a.start.getTime() - b.start.getTime())
    .slice(0, NEAR_SLOTS)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** The clinic's tools, as the agent sees them. Each call acts strictly as the token's patient. */
@Injectable()
export class ClinicToolsService {
  /**
   * Chat turns in which a booking was refused with ALREADY_BOOKED. In memory: a turn lives
   * inside one chat request to this process, so a restart ends the turn too. With several
   * API instances it would have to move to the database.
   */
  private readonly alreadyBookedTurns = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly availability: AvailabilityService,
    private readonly booking: BookingService,
    private readonly results: ResultsService,
    private readonly offers: OffersService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly carePlans: CarePlanLinkService,
  ) {}

  /** The tool inputs to advertise, with the active appointment types as of now. */
  async inputs() {
    // Staff-only (urgent) types aren't offered: patients can't book them.
    const types = await this.prisma.appointmentType.findMany({
      where: { active: true, isUrgent: false },
      select: { code: true, name: true },
      orderBy: { name: 'asc' },
    });
    return toolInputs(types);
  }

  /** Runs one tool. Refusals come back as data the model can explain, not as crashes. */
  async call(name: ToolName, rawArgs: unknown, who: AgentIdentity): Promise<ToolResult> {
    const parsed = TOOL_INPUTS[name].safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return { isError: true, data: { error: 'INVALID_ARGUMENTS', message: z.prettifyError(parsed.error) } };
    }
    try {
      return await this.run(name, parsed.data as never, who);
    } catch (error) {
      if (error instanceof ToolError) {
        // The page gets the way to log in from here, not from the model.
        const cards: Card[] = error.code === 'LOGIN_REQUIRED' ? [{ type: 'login_prompt' }] : [];
        return { isError: true, data: { error: error.code, message: error.message }, ...(cards.length ? { cards } : {}) };
      }
      if (error instanceof SchedulingError) {
        if (error.code === 'ALREADY_BOOKED') this.rememberAlreadyBooked(who);
        const suggestCallback = await this.failedTwice(name, error.code, who);
        return { isError: true, data: { error: error.code, reasons: error.reasons, ...(suggestCallback ? { suggest_callback: true } : {}) } };
      }
      if (error instanceof HttpException) return { isError: true, data: error.getResponse() };
      throw error;
    }
  }

  private async run(name: ToolName, args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    switch (name) {
      case 'list_appointment_types':
        return this.listTypes();
      case 'check_availability':
        return this.checkAvailability(args, who);
      case 'propose_booking':
        return this.proposeBooking(args, who);
      case 'book':
        return this.book(args, who);
      case 'reschedule':
        return this.reschedule(args, who);
      case 'cancel':
        return this.cancel(args, who);
      case 'get_my_appointments':
        return this.myAppointments(who);
      case 'get_my_outcome':
        return this.myOutcome(who);
      case 'get_offers':
        return this.myOffers(who);
      case 'get_my_care_plan':
        return this.myCarePlan(who);
      case 'handoff_to_staff':
        return this.handoff(args, who);
      case 'request_callback':
        return this.callback(args, who);
    }
  }

  // --- Public tools ---------------------------------------------------------

  private async listTypes(): Promise<ToolResult> {
    const [types, doctors] = await Promise.all([
      this.prisma.appointmentType.findMany({
        where: { active: true, isUrgent: false },
        include: { steps: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.resource.findMany({ where: { kind: 'OPTOMETRIST', active: true }, orderBy: { displayName: 'asc' } }),
    ]);
    return {
      data: {
        appointment_types: types.map((t) => {
          const exam = t.steps.find((s) => s.resourceKind === 'OPTOMETRIST');
          return {
            code: t.code,
            name: t.name,
            usual_minutes: t.typicalMin,
            urgent: t.isUrgent,
            preparation: t.prepInstructions,
            doctors: exam
              ? doctors.filter((d) => !exam.requiredSkill || d.skills.includes(exam.requiredSkill)).map((d) => d.displayName)
              : [],
          };
        }),
      },
    };
  }

  private async checkAvailability(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const { timezone, slotGridMin } = await this.settings();
    const from = DateTime.fromISO(args.date_from!, { zone: timezone });
    const to = DateTime.fromISO(args.date_to ?? args.date_from!, { zone: timezone });
    if (!from.isValid || !to.isValid || to < from) throw new ToolError('INVALID_DATES', 'date_to must not be before date_from.');
    if (to.diff(from, 'days').days >= MAX_DAYS) {
      throw new ToolError('RANGE_TOO_LONG', `Search at most ${MAX_DAYS} days at a time.`);
    }
    const doctorId = args.doctor ? await this.doctorId(args.doctor) : undefined;
    // "From 10:00 to 10:00" (or 10:01) holds at most one start time. It means "at 10:00", and
    // an empty answer sent a small model searching every appointment type in turn.
    const window = args.time_from && args.time_to ? minutes(args.time_to) - minutes(args.time_from) : null;
    if (window !== null && window >= 0 && window < slotGridMin) {
      args = { ...args, near: args.near ?? args.time_from, time_from: undefined, time_to: undefined };
    }

    const days = [];
    const choices: SlotChoice[] = [];
    for (let day = from; day <= to; day = day.plus({ days: 1 })) {
      const { slots, names } = await this.availability.getSlots({
        typeCode: args.type!,
        day: day.toISODate()!,
        doctorId,
        now: this.clock.now(),
      });
      const clinicTime = (start: Date) => DateTime.fromJSDate(start, { zone: timezone }).toFormat('HH:mm');
      const matching = slots.filter((s) => {
        const time = clinicTime(s.start);
        return (!args.time_from || time >= args.time_from) && (!args.time_to || time < args.time_to);
      });
      // Without `near`, a day lists its first free times, and a time asked about later in
      // the day could be cut off and look taken. With it, the code picks the closest ones.
      const shown = args.near ? closestTo(args.near, matching, clinicTime) : matching.slice(0, MAX_SLOTS_PER_DAY);
      days.push({
        date: day.toISODate(),
        weekday: day.toFormat('cccc'),
        ...(args.near ? { requested_time_free: matching.some((s) => clinicTime(s.start) === args.near) } : {}),
        slots: shown.map((s) => ({ ...this.times(s.start, timezone, who.viewerTimezone), doctor: examDoctor(s, names)?.displayName ?? null })),
        more: matching.length - shown.length,
      });
      choices.push(...shown.map((s) => slotChoice(s, names)));
    }
    // The times as buttons, for guests too: built here from the real free times, not by the model.
    const type = await this.prisma.appointmentType.findUnique({ where: { code: args.type! } });
    return { data: { clinic_timezone: timezone, viewer_timezone: who.viewerTimezone, days }, cards: type ? slotChoices(type, choices) : [] };
  }

  /**
   * "Can I book 2pm?" A question, so nothing is booked: the patient confirms with the
   * card's button (or by saying so, and the model then calls book). Gemini read such
   * questions as instructions and booked; with this tool there is one that fits them.
   */
  private async proposeBooking(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const { timezone } = await this.settings();
    const start = await this.clinicTime(args.date!, args.weekday!, args.time!);
    const doctorId = args.doctor ? await this.doctorId(args.doctor) : undefined;
    const { type, slots, names } = await this.availability.getSlots({ typeCode: args.type!, day: args.date!, doctorId, now: this.clock.now() });
    const clinicTime = (at: Date) => DateTime.fromJSDate(at, { zone: timezone }).toFormat('HH:mm');

    const slot = slots.find((s) => s.start.getTime() === start.getTime());
    if (!slot) {
      const closest = closestTo(args.time!, slots, clinicTime);
      return {
        data: {
          status: 'NOT_FREE',
          closest_free: closest.map((s) => ({
            ...this.times(s.start, timezone, who.viewerTimezone),
            doctor: examDoctor(s, names)?.displayName ?? null,
          })),
        },
        cards: slotChoices(type, closest.map((s) => slotChoice(s, names))),
      };
    }

    const doctor = examDoctor(slot, names);
    const free = { status: 'FREE', type: type.name, ...this.times(start, timezone, who.viewerTimezone), doctor: doctor?.displayName ?? null };
    if (!who.patientId) {
      return {
        data: { ...free, instruction: 'Say the time is free. The page shows it as a button that opens the booking page, where the visitor logs in and confirms.' },
        cards: slotChoices(type, [slotChoice(slot, names)]),
      };
    }
    return {
      data: {
        ...free,
        instruction:
          'Under your reply the page shows Confirm and "Choose another time" buttons. Say the time is free and ask ' +
          'whether they would like to confirm it or pick another time. Do not call book unless they then ask you to.',
      },
      cards: [
        {
          type: 'booking_offer',
          typeCode: type.code,
          typeName: type.name,
          start: start.toISOString(),
          doctorId: doctor?.id ?? null,
          doctor: doctor?.displayName ?? null,
        },
      ],
    };
  }

  private async handoff(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    await this.prisma.$transaction(async (tx) => {
      const request = await tx.handoffRequest.create({
        data: { patientId: who.patientId, conversationId: who.conversationId, reason: args.reason!, createdAt: this.clock.now() },
      });
      // The reason may describe symptoms, so it stays out of the audit log.
      await this.audit.record(
        { actor: this.actor(who), action: 'HANDOFF_CREATED', entityType: 'HandoffRequest', entityId: request.id, after: handoffState(request) },
        tx,
      );
    });
    return { data: { status: 'PASSED_TO_STAFF', message: 'A member of staff will follow this up.' } };
  }

  /**
   * "Offer a person when the same task fails twice" is decided here, not by the model:
   * the second refusal with the same reason in one conversation (the guardrail log holds
   * them), or any rate-limit refusal, says suggest_callback.
   */
  private async failedTwice(name: ToolName, code: string, who: AgentIdentity): Promise<boolean> {
    if (code === 'TOO_MANY_CHANGES') return true;
    if (!who.conversationId || !['book', 'reschedule', 'cancel'].includes(name)) return false;
    const refusals = await this.prisma.guardrailEvent.count({
      where: { conversationId: who.conversationId, kind: 'BLOCKED', reasonCode: code },
    });
    return refusals >= 2;
  }

  // --- Tools that need a logged-in patient ----------------------------------

  /** A call back from staff (Handoffs page, kind CALLBACK). The same rules as the chat's button. */
  private async callback(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    const result = await requestCallback(this.prisma, this.audit, {
      patientId,
      conversationId: who.conversationId,
      reason: args.reason!,
      preferredTime: args.preferred_time,
      actor: this.actor(who),
      at: this.clock.now(),
    });
    const message =
      result.status === 'ALREADY_REQUESTED'
        ? `A call back is already on the list; staff will contact ${result.contact}.`
        : `Staff will contact ${result.contact}.`;
    return { data: { status: result.status, message } };
  }

  private async book(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    const start = await this.clinicTime(args.date!, args.weekday!, args.time!);
    const doctorId = args.doctor ? await this.doctorId(args.doctor) : undefined;
    const appointment = await this.booking.book(patientId, { typeCode: args.type!, start, doctorId }, this.clock.now(), this.actor(who));
    await flagIfUrgentConversation(this.prisma, this.audit, who.conversationId, appointment.id);
    return this.ticket(appointment.id, who, 'BOOKED');
  }

  private rememberAlreadyBooked(who: AgentIdentity) {
    const now = this.clock.now().getTime();
    for (const [turn, at] of this.alreadyBookedTurns) if (now - at > TURN_MEMORY_MS) this.alreadyBookedTurns.delete(turn);
    this.alreadyBookedTurns.set(who.turnId, now);
  }

  /**
   * "You already have an appointment that day" is a question for the patient, not a problem
   * for the model to solve. Qwen 3.5 9B once moved the existing appointment to make room
   * for the new one, unasked. So after that refusal nothing is moved or cancelled until the
   * patient has replied (the next message is a new turn).
   */
  private async refuseUnaskedChange(action: 'RESCHEDULE' | 'CANCEL', who: AgentIdentity) {
    if (!this.alreadyBookedTurns.has(who.turnId)) return;
    const message =
      'Nothing was changed. The patient has not agreed to change their existing appointment. Stop using tools now: tell ' +
      'them they already have an appointment that day, and ask whether to move it or to choose a different day for the new one.';
    await recordGuardrail(this.prisma, {
      kind: 'BLOCKED',
      patientId: who.patientId,
      conversationId: who.conversationId,
      action,
      reasonCode: 'ASK_PATIENT_FIRST',
      message: 'The assistant tried to change an existing appointment without asking the patient first.',
      at: this.clock.now(),
    });
    throw new ToolError('ASK_PATIENT_FIRST', message);
  }

  private async reschedule(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    await this.refuseUnaskedChange('RESCHEDULE', who);
    const id = await this.ownAppointment(patientId, args.reference!);
    const start = await this.clinicTime(args.date!, args.weekday!, args.time!);
    const doctorId = args.doctor ? await this.doctorId(args.doctor) : undefined;
    await this.booking.reschedule(patientId, id, { start, doctorId }, this.clock.now(), this.actor(who));
    return this.ticket(id, who, 'MOVED');
  }

  private async cancel(args: Record<string, string | undefined>, who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    await this.refuseUnaskedChange('CANCEL', who);
    const id = await this.ownAppointment(patientId, args.reference!);
    await this.booking.cancel(patientId, id, this.clock.now(), this.actor(who));
    return { data: { status: 'CANCELLED', reference: args.reference } };
  }

  private async myAppointments(who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    const { timezone } = await this.settings();
    const appointments = await this.prisma.appointment.findMany({
      where: { patientId },
      orderBy: { startsAt: 'asc' },
      include: { appointmentType: true, allocations: { include: { resource: true } } },
    });
    return {
      data: {
        appointments: appointments.map((a) => ({
          reference: a.reference,
          status: a.status,
          type: a.appointmentType.name,
          ...this.times(a.startsAt, timezone, who.viewerTimezone),
          doctor: doctorOf(a),
          upcoming: a.startsAt > this.clock.now() && CHANGEABLE.includes(a.status),
        })),
      },
    };
  }

  private async myOutcome(who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    if (!(await this.results.isUnlocked(who.sessionId))) return dobRequired();

    const result = await this.results.latest(patientId, this.actor(who));
    if (result.status === 'NOT_READY') return { data: { status: 'NOT_READY' } };

    return {
      // The model learns that there is a result, what kind, and that it was shown.
      // The note itself goes only to the page, so it reaches the patient word for word.
      data: {
        status: 'READY',
        outcome: result.outcome,
        recorded_on: result.recordedAt.slice(0, 10),
        doctor: result.doctorName,
        edited: result.edited,
        // Answers "are my glasses ready?". Only a new prescription has glasses.
        ...(result.outcome === 'NEW_PRESCRIPTION'
          ? { glasses_ready: result.glassesReadyAt !== null, glasses_ready_on: result.glassesReadyAt?.slice(0, 10) ?? null }
          : {}),
        note: "Shown to the patient in a card from the doctor. Don't repeat, summarise or interpret it.",
      },
      cards: [
        {
          type: 'doctor_note',
          note: result.doctorNote,
          doctorName: result.doctorName,
          recordedAt: result.recordedAt,
          edited: result.edited,
          editedAt: result.editedAt,
        },
      ],
    };
  }

  private async myOffers(who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    // An offer reveals what kind of result the patient had, so it needs the same check.
    if (!(await this.results.isUnlocked(who.sessionId))) return dobRequired();
    const offers = await this.offers.takeUnshown(patientId, this.actor(who));
    return { data: { offers: offers.map((o) => ({ title: o.title, description: o.description })) } };
  }

  /**
   * The care plan, like the doctor's note: the model learns only that there is one, when
   * the visit was and how many items it has. The items and directions go only to the page,
   * in a card, so the model can't repeat, explain or change them: it never has them.
   */
  private async myCarePlan(who: AgentIdentity): Promise<ToolResult> {
    const patientId = this.patient(who);
    if (!(await this.results.isUnlocked(who.sessionId))) return dobRequired();

    const plan = await this.carePlans.latestFor(patientId, this.actor(who), 'CHAT', this.clock.now());
    if (!plan) {
      return {
        data: {
          status: 'NONE',
          instruction: 'There is no care plan from the doctor. Recommend nothing yourself; offer a call back from staff (request_callback).',
        },
      };
    }
    const { timezone } = await this.settings();
    return {
      // Selected one by one, so nothing from the plan's items can slip in here.
      data: {
        status: 'READY',
        visit_date: DateTime.fromISO(plan.visit.date, { zone: timezone }).toISODate(),
        item_count: plan.items.length,
        note:
          "The plan is shown to the patient in a card. Point them to it; don't name, repeat, summarise or explain any item " +
          'or direction. For questions about it, or to use something different, offer a call back from staff.',
      },
      cards: [{ type: 'care_plan', plan }],
    };
  }

  // --- Helpers ---------------------------------------------------------------

  private patient(who: AgentIdentity): string {
    if (!who.patientId) {
      throw new ToolError('LOGIN_REQUIRED', 'The visitor needs to log in on the page first (or create an account).');
    }
    return who.patientId;
  }

  /** Everything done through these tools is logged with source AGENT, for whoever the token names. */
  private actor(who: AgentIdentity): Actor {
    return who.patientId
      ? { type: 'PATIENT', id: who.patientId, conversationId: who.conversationId, source: 'AGENT' }
      : { type: 'SYSTEM', source: 'AGENT' };
  }

  private settings() {
    return clinicSettings(this.prisma);
  }

  /** "2030-01-07" + "10:00" in clinic time → an exact moment. The backend converts, never the model. */
  /**
   * The moment a clinic date and time mean. The model also says which weekday it means, and a
   * date that falls on another day is refused: the patient asked for "Friday", and only code
   * can be trusted to know which date that is.
   */
  private async clinicTime(date: string, weekday: string, time: string): Promise<Date> {
    const { timezone } = await this.settings();
    const local = DateTime.fromISO(`${date}T${time}`, { zone: timezone });
    if (!local.isValid) throw new ToolError('INVALID_DATES', `${date} ${time} is not a valid clinic time.`);
    const actual = WEEKDAYS[local.weekday - 1];
    if (actual !== weekday) {
      const today = DateTime.fromJSDate(this.clock.now(), { zone: timezone }).startOf('day');
      const next = today.plus({ days: (WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number]) + 1 - today.weekday + 7) % 7 });
      throw new ToolError(
        'WRONG_WEEKDAY',
        `Nothing was changed. ${date} is a ${actual}, not a ${weekday}. The next ${weekday} is ${next.toISODate()}, then ` +
          `${next.plus({ days: 7 }).toISODate()}. Use the date the patient asked for; if it isn't clear which, ask them.`,
      );
    }
    return local.toJSDate();
  }

  private times(at: Date, clinicZone: string, viewerZone: string) {
    const clinic = DateTime.fromJSDate(at, { zone: clinicZone });
    const viewer = DateTime.fromJSDate(at, { zone: viewerZone });
    return {
      date: clinic.toISODate(),
      // 24-hour, for sending back to tools.
      clinic_time: clinic.toFormat('HH:mm'),
      // What the patient sees ("2:30 PM"), made here so the model never converts times itself.
      clinic_time_12h: clinic.toFormat('h:mm a'),
      // Only when it differs: "10:00 AM clinic time · Mon 7 Jan 5:00 AM your time".
      ...(viewer.offset !== clinic.offset ? { viewer_time: viewer.toFormat('ccc d LLL h:mm a') } : {}),
    };
  }

  /** "Dr Ayesha", "ayesha", "dr. ayesha" → that doctor's id. */
  private async doctorId(name: string): Promise<string> {
    const doctors = await this.prisma.resource.findMany({ where: { kind: 'OPTOMETRIST', active: true } });
    const simplify = (s: string) => s.toLowerCase().replace(/^dr\.?\s*/, '').trim();
    const found = doctors.find((d) => simplify(d.displayName) === simplify(name));
    if (!found) {
      throw new ToolError('UNKNOWN_DOCTOR', `No doctor called "${name}". Doctors: ${doctors.map((d) => d.displayName).join(', ')}.`);
    }
    return found.id;
  }

  /** A reference that belongs to this patient. Anyone else's looks exactly like a missing one. */
  private async ownAppointment(patientId: string, reference: string): Promise<string> {
    const appointment = await this.prisma.appointment.findFirst({ where: { reference, patientId } });
    if (!appointment) throw new ToolError('NOT_FOUND', `No appointment ${reference} for this patient.`);
    return appointment.id;
  }

  private async ticket(id: string, who: AgentIdentity, status: 'BOOKED' | 'MOVED'): Promise<ToolResult> {
    const { timezone } = await this.settings();
    const a = await this.prisma.appointment.findUniqueOrThrow({
      where: { id },
      include: { appointmentType: true, allocations: { include: { resource: true } } },
    });
    return {
      data: {
        status,
        reference: a.reference,
        type: a.appointmentType.name,
        ...this.times(a.startsAt, timezone, who.viewerTimezone),
        doctor: doctorOf(a),
        preparation: a.appointmentType.prepInstructions,
      },
      cards: [ticketCard(a)],
    };
  }
}

function dobRequired(): ToolResult {
  return {
    data: {
      status: 'DOB_REQUIRED',
      instruction:
        'Ask the patient to confirm their date of birth in the secure box shown on the page. ' +
        'Never ask them to type it in the chat.',
    },
    cards: [{ type: 'dob_prompt' }],
  };
}

type SlotChoice = Extract<Card, { type: 'slot_choices' }>['slots'][number];

function slotChoice(slot: Parameters<typeof examDoctor>[0], names: Parameters<typeof examDoctor>[1]): SlotChoice {
  const doctor = examDoctor(slot, names);
  return { start: slot.start.toISOString(), doctorId: doctor?.id ?? null, doctor: doctor?.displayName ?? null };
}

/** The buttons for these free times; no card when there are none. */
function slotChoices(type: { code: string; name: string }, slots: SlotChoice[]): Card[] {
  if (slots.length === 0) return [];
  return [{ type: 'slot_choices', typeCode: type.code, typeName: type.name, slots: slots.slice(0, MAX_SLOT_BUTTONS) }];
}

/** The doctor who does a free slot's exam step, if it has one. */
function examDoctor(slot: Slot, names: Map<string, { displayName: string; kind: string }>) {
  const exam = slot.assignments.find((a) => names.get(a.resourceId)?.kind === 'OPTOMETRIST');
  return exam ? { id: exam.resourceId, displayName: names.get(exam.resourceId)!.displayName } : null;
}

type AppointmentWithStaff = Parameters<typeof doctorOf>[0] & {
  reference: string;
  appointmentType: { prepInstructions: string };
};

/** The booking ticket the page shows, from the chat or the calendar. */
export function ticketCard(a: AppointmentWithStaff): Card {
  return {
    type: 'ticket',
    reference: a.reference,
    start: a.startsAt.toISOString(),
    doctor: doctorOf(a),
    prepInstructions: a.appointmentType.prepInstructions,
  };
}

type WithAllocations<R> = { startsAt: Date; endsAt: Date; allocations: { startsAt: Date; endsAt: Date; resource: R }[] };

/** The doctor resource for the appointment's current time (older holds remain from reschedules). */
export function examinerOf<R extends { kind: string }>(a: WithAllocations<R>): R | null {
  return a.allocations.find((x) => x.resource.kind === 'OPTOMETRIST' && x.startsAt >= a.startsAt && x.endsAt <= a.endsAt)?.resource ?? null;
}

/** The doctor's name for the appointment's current time. */
export function doctorOf(a: WithAllocations<{ kind: string; displayName: string }>): string | null {
  return examinerOf(a)?.displayName ?? null;
}
