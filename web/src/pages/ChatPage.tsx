import { useQuery } from '@tanstack/react-query';
import { ArrowUp, CalendarCheck, CalendarClock, CalendarPlus, ClipboardList, Clock, FileText, ListChecks, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { api, ApiError, errorText, isConnectionProblem } from '../api/client';
import type { Card, ChatReply, Ticket } from '../api/types';
import { isChangeable } from '../api/types';
import { useApp } from '../app-context';
import { CardView, type Offer } from '../components/cards';
import { Skeleton } from '../components/Skeleton';
import { LogoMark } from '../components/LogoMark';
import { TimeText } from '../components/TimeText';
import { isFromChat } from '../local-path';
import { Message } from '../components/ChatMessage';
import { MicButton, useVoiceInput, VoiceStatus } from '../voice/VoiceInput';

interface Bubble {
  role: 'user' | 'assistant' | 'error';
  text: string;
  cards?: Card[];
  /** On an error the patient can retry: sends the same request again. */
  retry?: () => void;
}

/** Sent after the secure box confirms the date of birth. The date itself never enters the chat. */
export const DOB_CONFIRMED_MESSAGE = "I've confirmed my date of birth.";
/** What "Choose another time" says for the patient. */
export const OTHER_TIME_MESSAGE = "I'd like a different time, please.";

/** One click sends the message, as if typed. Some only make sense once logged in. */
const QUICK_ACTIONS: { label: string; message: string; icon: LucideIcon; loggedIn?: boolean }[] = [
  { label: 'Book an eye test', message: "I'd like to book a routine eye test.", icon: CalendarPlus },
  { label: 'When are doctors free?', message: 'When are the doctors free this week?', icon: Clock },
  { label: 'What visits do you offer?', message: 'What kinds of appointments can I book?', icon: ListChecks },
  { label: 'Show my appointments', message: 'Show me my appointments.', icon: CalendarCheck, loggedIn: true },
  { label: 'Move or cancel a visit', message: "I'd like to move or cancel an appointment.", icon: CalendarClock, loggedIn: true },
  { label: 'Are my results in?', message: 'Are my results in?', icon: FileText, loggedIn: true },
  { label: 'Show my care plan', message: 'Show me my care plan.', icon: ClipboardList, loggedIn: true },
];

const SLOW_REPLY_MS = 8_000;
/** How long to wait for a sleeping agent before sending anyway (the API then waits and retries too). */
const AGENT_WAKE_WAIT_MS = 75_000;
export const WAKING_TEXT = 'Waking up the assistant, this can take up to a minute';

const GREETING =
  "Hi! I can check free times, book, move or cancel appointments, and tell you when your results are in. What can I do for you?";
const PATIENT_GREETING =
  "Hi! I can check free times, book, move or cancel appointments, tell you when your results are in, and show the care plan your doctor sent. What can I do for you?";

const GUEST_KEY = 'conversation:anonymous';

/** A guest's saved cards once they have logged in: no login box, and the call back is one click. */
const forPatient = (cards: Card[]) =>
  cards.filter((c) => c.type !== 'login_prompt').map((c) => (c.type === 'callback_offer' ? { ...c, loggedIn: true } : c));

export function ChatPage() {
  const { me, viewerZone, agent, waitForAgent } = useApp();
  // Each visitor (or patient) has their own conversation in this browser tab.
  const storageKey = me ? `conversation:${me.email}` : GUEST_KEY;
  const { state } = useLocation();
  const [conversationId, setConversationId] = useState<string | null>(() => sessionStorage.getItem(storageKey));
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const messageBox = useRef<HTMLInputElement>(null);
  // Spoken text goes into the box (after anything already typed) for the patient to check
  // and send; it is never sent by itself. Focus moves to the box, ready to edit.
  const voice = useVoiceInput({
    loggedIn: Boolean(me),
    onText: (spoken) => {
      setInput((typed) => (typed.trim() ? `${typed.trimEnd()} ${spoken}` : spoken).slice(0, 1000));
      requestAnimationFrame(() => messageBox.current?.focus());
    },
  });
  // Until we know who is chatting, the conversation key isn't final: a message sent then
  // was wiped when the login check answered (seen on a cold start). So wait for it.
  const [claiming, setClaiming] = useState(false);
  const connecting = me === undefined || claiming;

  useEffect(() => {
    setConversationId(sessionStorage.getItem(storageKey));
    setBubbles([]);

    // Just logged in from the chat: carry on in it. Taken out of storage first, so it is
    // asked for once. If the API says no (too old, say), the patient starts a new chat.
    const guestChat = sessionStorage.getItem(GUEST_KEY);
    if (!me || !isFromChat(state) || !guestChat) return;
    sessionStorage.removeItem(GUEST_KEY);
    setClaiming(true);
    api<Bubble[]>(`/chat/${guestChat}/claim`, { method: 'POST' })
      .then((messages) => {
        sessionStorage.setItem(storageKey, guestChat);
        setConversationId(guestChat);
        setBubbles(messages.map(({ role, text, cards }) => ({ role, text, cards: forPatient(cards ?? []) })));
      })
      .catch(() => {})
      .finally(() => setClaiming(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per person, not per profile change
  }, [storageKey]);

  // Keep the newest message in view by scrolling the message list itself. Not
  // scrollIntoView: that also scrolls every box around the list, so on a short screen it
  // pushed the whole page down when a reply arrived. (scroll-smooth on the list animates it.)
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [bubbles, busy]);

  /**
   * Shows the patient's side at once, then the reply (or what went wrong) when it arrives.
   * If the agent is asleep, first waits (up to 75 s) for it to wake, on short status checks,
   * so the chat request itself isn't the one left waiting.
   */
  async function exchange(text: string, request: () => Promise<ChatReply>, showText = true) {
    if (showText) setBubbles((b) => [...b, { role: 'user', text }]);
    setBusy(true);
    // A reply this slow is usually the service waking up: say so, so it isn't taken for a failure.
    const slowTimer = setTimeout(() => setSlow(true), SLOW_REPLY_MS);
    try {
      if (agent !== 'online') {
        setSlow(true);
        await waitForAgent(AGENT_WAKE_WAIT_MS);
      }
      const reply = await request();
      setBubbles((b) => [...b, { role: 'assistant', text: reply.reply, cards: reply.cards }]);
    } catch (err) {
      // The API already waited and retried once; offer another try and a way round the chat.
      const canRetry = isConnectionProblem(err) || (err instanceof ApiError && err.code === 'AGENT_UNAVAILABLE');
      const bubble: Bubble = { role: 'error', text: errorText(err) };
      if (canRetry) {
        bubble.retry = () => {
          setBubbles((b) => b.filter((x) => x !== bubble));
          void exchange(text, request, false);
        };
      }
      setBubbles((b) => [...b, bubble]);
    } finally {
      clearTimeout(slowTimer);
      setSlow(false);
      setBusy(false);
    }
  }

  async function send(text: string) {
    if (!text.trim() || busy || connecting) return;
    const ask = (id: string | null) =>
      api<ChatReply>('/chat', { method: 'POST', body: { message: text, viewerTimezone: viewerZone, ...(id ? { conversationId: id } : {}) } });
    await exchange(text, async () => {
      let reply: ChatReply;
      try {
        reply = await ask(conversationId);
      } catch (err) {
        // The conversation belonged to someone else (e.g. before logging in): start a new one.
        if (err instanceof ApiError && err.status === 404 && conversationId) reply = await ask(null);
        else throw err;
      }
      setConversationId(reply.conversationId);
      sessionStorage.setItem(storageKey, reply.conversationId);
      return reply;
    });
  }

  /** Confirm on an offer books it directly: the click is the patient's consent, not the model's guess. */
  async function confirmBooking(offer: Offer) {
    if (busy || !conversationId) return;
    await exchange('Yes, please book it.', () =>
      api<ChatReply>(`/chat/${conversationId}/book`, {
        method: 'POST',
        body: { typeCode: offer.typeCode, start: offer.start, ...(offer.doctorId ? { doctorId: offer.doctorId } : {}) },
      }),
    );
  }

  /** "Request a call back" on a stalled chat: the click is the request, like Confirm. */
  async function requestCallback() {
    if (busy || !conversationId) return;
    await exchange('Please ask the clinic to call me back.', () =>
      api<ChatReply>(`/chat/${conversationId}/callback`, { method: 'POST' }),
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // Keep what was typed if it can't be sent yet (a reply is pending, or still connecting).
    if (!input.trim() || busy || connecting) return;
    const text = input;
    setInput('');
    void send(text);
  }

  const actions = QUICK_ACTIONS.filter((a) => !a.loggedIn || me);
  const started = bubbles.length > 0;

  return (
    // Fills the page area exactly (the layout is one screen tall); only the messages scroll.
    <div className="flex h-full min-h-[24rem] gap-8">
      <div className="mx-auto flex min-h-0 w-full max-w-[45rem] flex-1 flex-col">
        <div ref={list} className="flex-1 scroll-smooth space-y-5 overflow-y-auto pb-4" aria-live="polite">
          {!started && (
            <div className="space-y-2 pt-2">
              <h1 className="text-2xl sm:text-3xl">How can we help?</h1>
              {me === null && (
                <p className="text-ink-muted">
                  <strong className="font-medium text-ink">Chatting as a guest:</strong> ask about appointments and when doctors are free.{' '}
                  <Link to="/login" className="font-medium text-accent underline-offset-2 hover:underline">
                    Log in
                  </Link>{' '}
                  to book or see your results.
                </p>
              )}
            </div>
          )}
          <Message role="assistant" text={me ? PATIENT_GREETING : GREETING} />
          {!started && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {actions.map((a) => (
                <button
                  key={a.label}
                  onClick={() => void send(a.message)}
                  disabled={busy || connecting}
                  className="flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-3.5 text-left font-medium text-ink shadow-sm hover:border-accent-line hover:shadow-md disabled:opacity-50"
                >
                  <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                    <a.icon className="size-4" />
                  </span>
                  {a.label}
                </button>
              ))}
            </div>
          )}
          {bubbles.map((bubble, i) => (
            <div key={i} className="space-y-3">
              <Message role={bubble.role} text={bubble.text} />
              {bubble.retry && i === bubbles.length - 1 && !busy && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={bubble.retry}
                    className="btn-primary min-h-11"
                  >
                    Try again
                  </button>
                  <Link
                    to="/calendar"
                    className="btn-secondary min-h-11"
                  >
                    Book without the assistant
                  </Link>
                </div>
              )}
              {bubble.cards?.map((card, j) => (
                <div key={j} className="max-w-xl pl-10">
                  <CardView
                    card={card}
                    onDobVerified={() => void send(DOB_CONFIRMED_MESSAGE)}
                    offer={{
                      active: i === bubbles.length - 1 && !busy,
                      onConfirm: (offer) => void confirmBooking(offer),
                      onOtherTime: () => void send(OTHER_TIME_MESSAGE),
                    }}
                    callback={{ active: i === bubbles.length - 1 && !busy, onRequest: () => void requestCallback() }}
                    slots={{ active: i === bubbles.length - 1 && !busy, onPick: (offer) => void confirmBooking(offer) }}
                  />
                </div>
              ))}
            </div>
          ))}
          {busy && <Typing slow={slow} />}
        </div>

        <form onSubmit={submit} className="flex shrink-0 items-center gap-2 rounded-2xl border border-line bg-white p-2 pl-4 shadow-md focus-within:border-accent focus-within:ring-4 focus-within:ring-accent/10">
          <input
            ref={messageBox}
            aria-label="Message"
            value={input}
            maxLength={1000}
            onChange={(e) => setInput(e.target.value)}
            disabled={connecting}
            placeholder={connecting ? 'Connecting…' : 'e.g. Book an eye test with Dr Ayesha next Tuesday morning'}
            className="min-w-0 flex-1 bg-transparent py-2 focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed"
          />
          <MicButton voice={voice} disabled={connecting} />
          <button
            aria-label="Send"
            disabled={busy || connecting || !input.trim()}
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-white hover:bg-accent-hover disabled:bg-slate-100 disabled:text-slate-400"
          >
            <ArrowUp aria-hidden className="size-4" />
          </button>
        </form>
        <VoiceStatus voice={voice} />
      </div>

      <aside aria-label="Your visit and the clinic" className="hidden w-80 shrink-0 overflow-y-auto xl:block">
        <SidePanel />
      </aside>
    </div>
  );
}

/** Three dots while the assistant answers; while it wakes (or after 8 s) it says so. */
function Typing({ slow }: { slow: boolean }) {
  return (
    <div className="flex items-center gap-3 text-sm text-ink-muted">
      <LogoMark size="sm" />
      <span aria-hidden className="flex gap-1 rounded-2xl rounded-tl-md border border-line bg-white px-3.5 py-3 shadow-sm">
        {[0, 150, 300].map((delay) => (
          <span key={delay} className="size-1.5 animate-bounce rounded-full bg-slate-400" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </span>
      <span className={slow ? '' : 'sr-only'}>{slow ? `${WAKING_TEXT}…` : 'The assistant is typing'}</span>
    </div>
  );
}

/** One quiet panel: the patient's next visit, the clinic, and what the assistant can do. */
function SidePanel() {
  const { me, clinic } = useApp();
  return (
    <div className="space-y-4 text-sm">
      {me && <NextAppointment />}
      {clinic && (
        <section className="card space-y-1.5 p-5">
          <h2 className="text-sm text-ink">{clinic.name}</h2>
          <p className="text-ink-muted">Times are in clinic time ({clinic.timezone.split('/').at(-1)?.replace(/_/g, ' ')}).</p>
          {clinic.doctors.length > 0 && <p className="text-ink-muted">{clinic.doctors.map((d) => d.displayName).join(', ')}</p>}
        </section>
      )}
      <section className="space-y-1.5 rounded-xl border border-accent-line bg-accent-soft p-5">
        <h2 className="text-sm text-ink">Good to know</h2>
        <p className="text-ink-muted">The assistant books; your doctor decides. It can't give medical advice, but it can pass your question to the clinic.</p>
      </section>
    </div>
  );
}

/** The patient's next booked visit, from the same list as "My appointments". */
function NextAppointment() {
  const appointments = useQuery({ queryKey: ['my-appointments'], queryFn: () => api<Ticket[]>('/me/appointments') });
  const now = Date.now();
  const next = appointments.data
    ?.filter((a) => isChangeable(a.status) && Date.parse(a.start) > now)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  return (
    <section className="card space-y-2 p-5">
      <h2 className="text-sm text-ink">Your next visit</h2>
      {!appointments.data ? (
        <Skeleton lines={3} />
      ) : next ? (
        <div className="space-y-0.5">
          <p className="font-medium text-ink">{next.type.name}</p>
          <p className="text-ink-muted">
            <TimeText iso={next.start} />
          </p>
          {next.doctor && <p className="text-ink-muted">with {next.doctor.displayName}</p>}
          <p className="font-mono text-xs text-ink-muted">{next.reference}</p>
        </div>
      ) : (
        <p className="text-ink-muted">Nothing booked yet.</p>
      )}
      <Link to="/my" className="inline-block font-medium text-accent underline-offset-2 hover:underline">
        All appointments →
      </Link>
    </section>
  );
}
