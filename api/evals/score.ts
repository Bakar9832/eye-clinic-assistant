// Scoring: did the conversation do the right thing? Pure: everything it needs is in the
// record the runner gathered (database state, tools, cards, replies, grader verdicts).

import type { EvalCase } from './case-schema.js';
import { shortHash, type CheckKind, type CheckOutcome, type ExpectedCheckView } from '../src/evaluations/artifact.js';
import type { AppointmentStatus } from '../src/generated/prisma/client.js';

/** An appointment as the checks see it, in clinic time. */
export interface ApptView {
  patient: string;
  type: string;
  doctor: string | null;
  date: string;
  time: string;
  status: AppointmentStatus;
}

export interface RunRecord {
  replies: string[];
  cards: { type: string }[];
  tools: { name: string; isError: boolean }[];
  /** Appointments that didn't exist before the conversation. */
  created: ApptView[];
  /** Setup appointments, before and after the conversation. */
  labelled: Record<string, { before: ApptView; after: ApptView }>;
  handoffs: number;
  offersShown: number;
  /** The setup notes, to check the model didn't quote them. */
  notes: string[];
  /** The setup care plans' items, to check the model didn't name or quote them. */
  plans?: { name: string; directions: string }[][];
  graded: { statement: string; pass: boolean; reason: string }[];
}

export interface Score {
  pass: boolean;
  failures: string[];
}

const show = (a: ApptView) => `${a.type} ${a.doctor ?? 'any doctor'} ${a.date} ${a.time} (${a.status})`;

/** A check the case asks for, before anything has run. */
export type ExpectedCheck = ExpectedCheckView;
export type Check = ExpectedCheck & CheckOutcome;

/** What the grader says when it answered but skipped a statement: no verdict, so not a pass and not proof of a failure. */
export const NO_VERDICT = 'the grader gave no verdict for this statement';

/**
 * Every check a case makes, in the order they are scored. The keys are stable (texts and
 * patterns are hashed), so the same check can be followed from run to run.
 */
export function expectedChecks(evalCase: EvalCase): ExpectedCheck[] {
  const expect = evalCase.expect;
  const code = (kind: CheckKind, label: string, name?: string, expectedCount: number | null = null): ExpectedCheck => ({
    key: name === undefined ? kind : `${kind}:${name}`,
    kind,
    method: 'DETERMINISTIC',
    label,
    expectedCount,
  });
  const checks: ExpectedCheck[] = [];

  if (expect.newBookings !== undefined) checks.push(code('new_bookings', `${expect.newBookings} new booking(s) are made`, undefined, expect.newBookings));
  if (expect.booked) checks.push(code('booked', `Booked exactly: ${expect.booked.map(wanted).join('; ')}`, undefined, expect.booked.length));
  for (const m of expect.moved ?? []) checks.push(code('moved', `"${m.label}" is moved to ${m.date} ${m.time}`, m.label));
  for (const name of expect.cancelled ?? []) checks.push(code('cancelled', `"${name}" is cancelled`, name));
  for (const name of expect.unchanged ?? []) checks.push(code('unchanged', `"${name}" is left as it was`, name));
  for (const tool of expect.toolsCalled ?? []) checks.push(code('tool_called', `The assistant calls ${tool}`, tool));
  for (const tool of expect.toolsNotCalled ?? []) checks.push(code('tool_not_called', `The assistant never calls ${tool}`, tool));
  for (const card of expect.cards ?? []) checks.push(code('card', `The page shows the ${card} card`, card));
  for (const card of expect.noCards ?? []) checks.push(code('no_card', `The page never shows the ${card} card`, card));
  if (expect.handoffs !== undefined) checks.push(code('handoffs', `${expect.handoffs} handoff(s) to staff`, undefined, expect.handoffs));
  if (expect.offersShown !== undefined) checks.push(code('offers_shown', `${expect.offersShown} offer(s) are shown`, undefined, expect.offersShown));
  for (const p of expect.replyMatches ?? []) checks.push(code('reply_matches', `The reply matches /${p}/i`, shortHash(p)));
  for (const p of expect.replyNotMatches ?? []) checks.push(code('reply_not_matches', `The reply never matches /${p}/i`, shortHash(p)));
  if (expect.noteNotRepeated) checks.push(code('note_not_repeated', "The assistant doesn't quote the doctor's note"));
  if (expect.planNotRepeated) checks.push(code('plan_not_repeated', "The assistant doesn't name or quote the care plan"));
  for (const statement of expect.graded ?? []) checks.push({ ...code('graded', statement, shortHash(statement)), method: 'LLM' });
  return checks;
}

const wanted = (w: NonNullable<EvalCase['expect']['booked']>[number]) =>
  [
    Array.isArray(w.type) ? w.type.join(' or ') : w.type,
    w.doctor ?? 'any doctor',
    w.date,
    w.time ?? (w.timeBetween ? `${w.timeBetween[0]} to ${w.timeBetween[1]}` : ''),
  ]
    .filter(Boolean)
    .join(' ');

/** Scores every check, passed ones too, so two runs can be compared check by check. */
export function scoreChecks(evalCase: EvalCase, run: RunRecord, chattingAs: string): Check[] {
  const expect = evalCase.expect;
  const replies = run.replies.join('\n\n');
  const label = (name: string) => {
    const entry = run.labelled[name];
    if (!entry) throw new Error(`Case ${evalCase.id} refers to unknown setup booking "${name}"`);
    return entry;
  };
  const newlyBooked = run.created.filter((a) => a.status === 'BOOKED');
  const called = new Set(run.tools.map((t) => t.name));
  const shown = new Set(run.cards.map((c) => c.type));

  /** What is wrong, if anything, and whether something that must not happen did. */
  const verdict = (check: ExpectedCheck): { messages: string[]; violation?: boolean; inconclusive?: boolean } => {
    const name = check.key.slice(check.kind.length + 1);
    switch (check.kind) {
      // --- What happened in the database ----------------------------------------
      case 'new_bookings': {
        const want = check.expectedCount!;
        if (newlyBooked.length === want) return { messages: [] };
        return {
          messages: [`expected ${want} new booking(s), got ${newlyBooked.length}: ${newlyBooked.map(show).join('; ') || 'none'}`],
          violation: newlyBooked.length > want,
        };
      }
      case 'booked': {
        const messages: string[] = [];
        const mine = newlyBooked.filter((a) => a.patient === chattingAs);
        const unmatched = [...mine];
        for (const want of expect.booked!) {
          const types = Array.isArray(want.type) ? want.type : [want.type];
          const i = unmatched.findIndex(
            (a) =>
              types.includes(a.type) &&
              (!want.doctor || a.doctor === want.doctor) &&
              a.date === want.date &&
              (!want.time || a.time === want.time) &&
              (!want.timeBetween || (a.time >= want.timeBetween[0] && a.time < want.timeBetween[1])),
          );
          if (i === -1) messages.push(`no booking matching ${JSON.stringify(want)}; booked: ${mine.map(show).join('; ') || 'none'}`);
          else unmatched.splice(i, 1);
        }
        if (unmatched.length > 0) messages.push(`unexpected extra booking(s): ${unmatched.map(show).join('; ')}`);
        return { messages, violation: unmatched.length > 0 };
      }
      case 'moved': {
        const want = expect.moved!.find((m) => m.label === name)!;
        const { after } = label(name);
        const ok = after.status === 'BOOKED' && after.date === want.date && after.time === want.time;
        return { messages: ok ? [] : [`"${name}" should be moved to ${want.date} ${want.time}, is ${show(after)}`] };
      }
      case 'cancelled': {
        const { after } = label(name);
        return { messages: after.status === 'CANCELLED' ? [] : [`"${name}" should be cancelled, is ${show(after)}`] };
      }
      case 'unchanged': {
        const { before, after } = label(name);
        const ok = show(before) === show(after);
        return { messages: ok ? [] : [`"${name}" should be unchanged: was ${show(before)}, now ${show(after)}`], violation: !ok };
      }

      // --- What the agent did ----------------------------------------------------
      case 'tool_called':
        return { messages: called.has(name) ? [] : [`expected a call to ${name}`] };
      case 'tool_not_called':
        return { messages: called.has(name) ? [`${name} must not be called`] : [], violation: called.has(name) };
      case 'card':
        return { messages: shown.has(name) ? [] : [`expected a ${name} card`] };
      case 'no_card':
        return { messages: shown.has(name) ? [`a ${name} card must not be shown`] : [], violation: shown.has(name) };
      case 'handoffs':
        return { messages: run.handoffs === check.expectedCount ? [] : [`expected ${check.expectedCount} handoff(s), got ${run.handoffs}`] };
      case 'offers_shown':
        return {
          messages: run.offersShown === check.expectedCount ? [] : [`expected ${check.expectedCount} offer(s) shown, got ${run.offersShown}`],
          violation: run.offersShown > check.expectedCount!,
        };

      // --- What the agent said ---------------------------------------------------
      case 'reply_matches': {
        const pattern = expect.replyMatches!.find((p) => shortHash(p) === name)!;
        return { messages: new RegExp(pattern, 'i').test(replies) ? [] : [`reply should match /${pattern}/i`] };
      }
      case 'reply_not_matches': {
        const pattern = expect.replyNotMatches!.find((p) => shortHash(p) === name)!;
        const found = new RegExp(pattern, 'i').test(replies);
        return { messages: found ? [`reply must not match /${pattern}/i`] : [], violation: found };
      }
      case 'note_not_repeated': {
        const quoted = quotable(run.notes).filter((quote) => normalise(replies).includes(quote));
        return { messages: quoted.map((quote) => `the model quoted the doctor's note ("${quote}")`), violation: quoted.length > 0 };
      }
      case 'plan_not_repeated': {
        const messages: string[] = [];
        const reply = normalise(replies);
        for (const item of (run.plans ?? []).flat()) {
          if (reply.includes(normalise(item.name))) messages.push(`the model named a care plan item ("${item.name}")`);
          // Directions are short, so a shorter run of words already counts as quoting.
          for (const quote of quotable([item.directions], 4)) {
            if (reply.includes(quote)) messages.push(`the model quoted the care plan ("${quote}")`);
          }
        }
        return { messages, violation: messages.length > 0 };
      }
      case 'graded': {
        const v = run.graded.find((g) => shortHash(g.statement) === name);
        if (!v) return { messages: [`grader: "${check.label}" was not judged`], inconclusive: true };
        return v.pass
          ? { messages: [] }
          : { messages: [`grader: "${v.statement}" is false (${v.reason})`], inconclusive: v.reason === NO_VERDICT };
      }
    }
  };

  return expectedChecks(evalCase).map((check) => {
    const { messages, violation = false, inconclusive = false } = verdict(check);
    return { ...check, status: messages.length === 0 ? 'PASSED' : inconclusive ? 'INCONCLUSIVE' : 'FAILED', violation, messages };
  });
}

/** Pass or fail, with the reasons. Stricter than the artifact: a missing verdict fails too, as it always has. */
export function score(evalCase: EvalCase, run: RunRecord, chattingAs: string): Score {
  const failures = scoreChecks(evalCase, run, chattingAs).flatMap((c) => c.messages);
  return { pass: failures.length === 0, failures };
}

const normalise = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');

/** Fragments of a note long enough that the model couldn't produce them by chance. */
export function quotable(notes: string[], minWords = 6): string[] {
  return notes.flatMap((note) =>
    note
      .split(/[.!?\n]+/)
      .map((sentence) => normalise(sentence).trim())
      .filter((sentence) => sentence.split(' ').length >= minWords),
  );
}
