import { useState, type FormEvent } from 'react';
import { DateTime } from 'luxon';
import { Link } from 'react-router';
import { api, ApiError, errorText } from '../api/client';
import type { Card } from '../api/types';
import { useApp } from '../app-context';
import { FROM_CHAT } from '../local-path';
import { CarePlanView } from './CarePlanView';
import { TimeText } from './TimeText';

/**
 * The doctor's note, exactly as written: whitespace-pre-wrap keeps line breaks, and
 * nothing here (or in the AI) rewrites it. "Edited" tells the patient it was corrected.
 */
export function DoctorNoteCard({ card }: { card: Extract<Card, { type: 'doctor_note' }> }) {
  return (
    <section aria-label="Doctor's note" className="card border-l-4 border-l-accent p-4">
      <header className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-ink">Note from {card.doctorName}</h3>
        <span className="text-sm text-slate-500">
          {DateTime.fromISO(card.recordedAt).toFormat('d LLL yyyy')}
          {card.edited && card.editedAt && (
            <span className="ml-2 rounded bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-amber-800">
              Edited {DateTime.fromISO(card.editedAt).toFormat('d LLL yyyy')}
            </span>
          )}
        </span>
      </header>
      <p className="whitespace-pre-wrap" data-testid="doctor-note">
        {card.note}
      </p>
      <p className="mt-3 text-xs text-slate-500">
        Questions about your result? Ask to book a call with the doctor. The assistant can't interpret results.
      </p>
    </section>
  );
}

export function TicketCard({ card, zone }: { card: Extract<Card, { type: 'ticket' }>; zone?: string }) {
  return (
    <section aria-label="Booking ticket" className="card p-4">
      <p className="text-sm text-slate-500">Booking reference</p>
      <p className="font-mono text-xl font-semibold tracking-wider text-accent">{card.reference}</p>
      <p className="mt-2">
        <TimeText iso={card.start} zone={zone} />
        {card.doctor && <span> with {card.doctor}</span>}
      </p>
      <p className="mt-2 text-sm text-slate-600">{card.prepInstructions}</p>
    </section>
  );
}

/**
 * The secure date-of-birth box. It sends the date straight to the clinic API, never
 * into the chat, so it never reaches the AI model or its provider.
 */
export function DobCard({ onVerified }: { onVerified: () => void }) {
  const { refreshMe } = useApp();
  const [dob, setDob] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/me/verify-dob', { method: 'POST', body: { dateOfBirth: dob } });
      setDone(true);
      onVerified();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DOB_LOCKED') {
        setError('Too many wrong attempts, so you have been logged out. Please log in again.');
        await refreshMe();
      } else if (err instanceof ApiError && err.code === 'DOB_MISMATCH') {
        setError("That date of birth doesn't match our records.");
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  }

  if (done) return <p className="text-sm text-success">Date of birth confirmed.</p>;

  return (
    <form onSubmit={submit} aria-label="Confirm your date of birth" className="card p-4">
      <p className="mb-2 font-medium">Confirm your date of birth to see results</p>
      <p className="mb-3 text-xs text-slate-500">This goes straight to the clinic, not to the chat assistant.</p>
      <div className="flex flex-wrap gap-2">
        <input
          type="date"
          aria-label="Date of birth"
          required
          value={dob}
          onChange={(e) => setDob(e.target.value)}
          className="rounded-lg border border-line bg-white px-3 py-1.5 tabular-nums"
        />
        <button disabled={busy || !dob} className="btn-primary px-3.5 py-1.5">
          Confirm
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </form>
  );
}

/**
 * The doctor's care plan, in the patient's own view. The AI never had its contents: the
 * clinic API added this card. A saved chat keeps no copy, so an older message links to
 * Results, where the current version is (behind the date-of-birth check).
 */
function CarePlanCard({ card }: { card: Extract<Card, { type: 'care_plan' }> }) {
  const { clinic } = useApp();
  if (!card.plan) {
    return (
      <section aria-label="Care plan" className="card p-4">
        <p>
          Your care plan is under{' '}
          <Link to="/results" className="font-medium text-accent underline-offset-2 hover:underline">
            Results
          </Link>
          .
        </p>
      </section>
    );
  }
  return <CarePlanView plan={card.plan} zone={clinic?.timezone ?? 'UTC'} printable={false} />;
}

export type Offer = Extract<Card, { type: 'booking_offer' }>;

/**
 * A free time the patient asked about. The model wrote the question above it; these
 * buttons are the answer. Only the newest offer can be used, so an old one can't book
 * by accident.
 */
function BookingOfferCard({ card, actions }: { card: Offer; actions: OfferActions }) {
  return (
    <section aria-label="Booking offer" className="card p-4">
      <p className="font-medium text-ink">{card.typeName}</p>
      <p className="mt-1">
        <TimeText iso={card.start} />
        {card.doctor && <span> with {card.doctor}</span>}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          disabled={!actions.active}
          onClick={() => actions.onConfirm(card)}
          className="btn-primary px-3.5 py-1.5"
        >
          Confirm
        </button>
        <button
          disabled={!actions.active}
          onClick={actions.onOtherTime}
          className="btn-secondary px-3.5 py-1.5"
        >
          Choose another time
        </button>
      </div>
    </section>
  );
}

interface OfferActions {
  active: boolean;
  onConfirm: (card: Offer) => void;
  onOtherTime: () => void;
}

/** Renders whichever card a tool produced. */
/** A stalled chat: one click asks the clinic to call back (logged in), or explains how (guest). */
function CallbackOfferCard({ card, active, onRequest }: { card: Extract<Card, { type: 'callback_offer' }>; active: boolean; onRequest: () => void }) {
  return (
    <section aria-label="Call back offer" className="card space-y-2 p-4">
      <p className="font-medium text-ink">Would it be easier to talk to someone?</p>
      {card.loggedIn ? (
        <button onClick={onRequest} disabled={!active} className="btn-primary px-3.5 py-1.5">
          Request a call back
        </button>
      ) : (
        <p className="text-sm text-ink-muted">
          <Link to="/login" state={FROM_CHAT} className="font-medium text-accent underline-offset-2 hover:underline">
            Log in
          </Link>{' '}
          and the clinic's staff can call you back.
        </p>
      )}
    </section>
  );
}

/** A tool needed a login: both ways in, and back to the chat afterwards. */
function LoginPromptCard() {
  const back = `next=${encodeURIComponent('/assistant')}`;
  return (
    <section aria-label="Log in to continue" className="card flex flex-wrap items-center gap-3 p-4">
      <p className="w-full text-ink-muted">This part needs your account.</p>
      <Link to={`/login?${back}`} state={FROM_CHAT} className="btn-primary min-h-11">
        Log in
      </Link>
      <Link to={`/login?mode=signup&${back}`} state={FROM_CHAT} className="btn-secondary min-h-11">
        Sign up
      </Link>
    </section>
  );
}

const SLOT = 'rounded-xl border border-accent-line bg-accent-soft px-3.5 py-2 text-left font-medium text-accent hover:border-accent hover:bg-white disabled:opacity-50';

/** The booking page with this visit, doctor, day and time already chosen. */
function bookingPageFor(typeCode: string, slot: { start: string; doctorId: string | null }, zone: string) {
  const day = DateTime.fromISO(slot.start, { zone }).toISODate()!;
  const doctor: Record<string, string> = slot.doctorId ? { doctor: slot.doctorId, slotDoctor: slot.doctorId } : {};
  return `/calendar?${new URLSearchParams({ type: typeCode, day, start: slot.start, ...doctor })}`;
}

/**
 * The free times as buttons. A patient's tap books that time through the page (the tap is
 * their choice), the same way as Confirm on a booking offer. A guest's opens the booking
 * page with that time chosen, to log in and confirm there; nothing is booked for them.
 */
function SlotChoicesCard({
  card,
  active,
  onPick,
}: {
  card: Extract<Card, { type: 'slot_choices' }>;
  active: boolean;
  onPick: (offer: Offer) => void;
}) {
  const { me, clinic } = useApp();
  const guest = me === null && clinic;
  return (
    <section aria-label="Free times" className="card space-y-3 p-4">
      <p className="text-sm text-ink-muted">
        {card.typeName}: {guest ? 'tap a time, then log in to confirm it' : 'tap a time to book it'}
      </p>
      {/* An even grid: every time is the same width, whatever its text. */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] gap-2">
        {card.slots.map((s) => {
          const label = (
            <>
              <TimeText iso={s.start} />
              {s.doctor && <span className="block text-xs text-ink-muted">{s.doctor}</span>}
            </>
          );
          return guest ? (
            <Link key={s.start} to={bookingPageFor(card.typeCode, s, guest.timezone)} className={SLOT}>
              {label}
            </Link>
          ) : (
            <button
              key={s.start}
              onClick={() => onPick({ type: 'booking_offer', typeCode: card.typeCode, typeName: card.typeName, start: s.start, doctorId: s.doctorId, doctor: s.doctor })}
              disabled={!active}
              className={SLOT}
            >
              {label}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function CardView({
  card,
  onDobVerified,
  offer,
  callback,
  slots,
}: {
  card: Card;
  onDobVerified: () => void;
  offer?: OfferActions;
  callback?: { active: boolean; onRequest: () => void };
  slots?: { active: boolean; onPick: (offer: Offer) => void };
}) {
  switch (card.type) {
    case 'doctor_note':
      return <DoctorNoteCard card={card} />;
    case 'ticket':
      return <TicketCard card={card} />;
    case 'dob_prompt':
      return <DobCard onVerified={onDobVerified} />;
    case 'booking_offer':
      return <BookingOfferCard card={card} actions={offer ?? { active: false, onConfirm: () => {}, onOtherTime: () => {} }} />;
    case 'slot_choices':
      return <SlotChoicesCard card={card} active={slots?.active ?? false} onPick={slots?.onPick ?? (() => {})} />;
    case 'login_prompt':
      return <LoginPromptCard />;
    case 'care_plan':
      return <CarePlanCard card={card} />;
    case 'callback_offer':
      return <CallbackOfferCard card={card} active={callback?.active ?? false} onRequest={callback?.onRequest ?? (() => {})} />;
  }
}
