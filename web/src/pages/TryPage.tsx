import { ArrowRight, Mail, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { CarePlanBadge, CarePlanForm, type PlanLine } from '../admin/CarePlanForm';
import type { PatientCarePlan } from '../api/types';
import { CarePlanDobForm, DOB_MISMATCH } from '../components/CarePlanDobForm';
import { CarePlanView } from '../components/CarePlanView';
import { LogoMark } from '../components/LogoMark';
import { PhoneFrame } from '../components/PhoneFrame';
import { SAMPLE_ZONE } from './front/samples';
import { TRY_CATALOGUE, TRY_PATIENT, TRY_VISIT, tryPlan, visitToday } from './try/samples';

/** Where the visit is: being written, in the patient's inbox, asking for the date of birth, read. */
type Stage = 'writing' | 'emailed' | 'checking' | 'opened';

const container = 'mx-auto w-full max-w-6xl px-5 sm:px-8';

/**
 * One finished visit the visitor plays through: they write the plan as the doctor, open it
 * as the patient and see what the front desk sees. The form, the date-of-birth check and
 * the plan are the app's own components; everything lives in this page's state. It sits
 * outside AppProvider and calls no API, so it works while the server is asleep.
 */
export function TryPage() {
  const [round, setRound] = useState(0);
  const again = useRef<HTMLHeadingElement>(null);
  return (
    <div className="min-h-dvh bg-page">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-10 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="border-b border-line bg-white">
        <div className={`${container} flex h-16 items-center`}>
          <Link to="/" aria-label="Eye Clinic Assistant, home" className="flex shrink-0 items-center gap-2.5 rounded-lg">
            <LogoMark />
            <span className="font-semibold tracking-tight text-ink">Eye Clinic Assistant</span>
          </Link>
        </div>
      </header>
      <main id="main" className={`${container} space-y-8 py-8 lg:py-10`}>
        <div className="max-w-3xl space-y-2">
          <h1 ref={again} tabIndex={-1} className="text-3xl outline-none sm:text-4xl">
            Try it yourself: one visit, both sides
          </h1>
          <p className="text-lg text-ink-muted">You are the doctor first, then the patient. Write a care plan, send it, and open it on the phone.</p>
          <p className="text-sm text-ink-muted">Everything here is made up and stays in this page: no login, nothing saved, nothing sent to anyone.</p>
        </div>
        {/* A new key forgets everything from the last round. */}
        <Visit
          key={round}
          onAgain={() => {
            setRound((n) => n + 1);
            again.current?.focus({ preventScroll: true });
            again.current?.scrollIntoView({ block: 'center', behavior: scrollBehaviour() });
          }}
        />
      </main>
    </div>
  );
}

function Visit({ onAgain }: { onAgain: () => void }) {
  const [visit] = useState(visitToday);
  const [stage, setStage] = useState<Stage>('writing');
  const [plan, setPlan] = useState<PatientCarePlan | null>(null);
  const [wrongDate, setWrongDate] = useState(false);
  const phone = useRef<HTMLHeadingElement>(null);
  const screen = useRef<HTMLDivElement>(null);

  // The button just pressed is gone after each step, so move on to what comes next: to the
  // phone after sending (on a small screen it is below), then to the top of its new screen.
  useEffect(() => {
    if (stage === 'emailed') {
      phone.current?.focus({ preventScroll: true });
      phone.current?.scrollIntoView({ block: window.matchMedia('(min-width: 64rem)').matches ? 'nearest' : 'start', behavior: scrollBehaviour() });
    } else if (stage === 'checking' || stage === 'opened') {
      screen.current?.scrollTo({ top: 0 });
      screen.current?.focus({ preventScroll: true });
    }
  }, [stage]);

  const sent = stage !== 'writing';
  const word = !sent ? 'NONE' : stage === 'opened' ? 'OPENED' : 'SENT';

  return (
    <>
      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <Part title="The doctor" note={sent ? undefined : 'Pick a quick start or items from the list, change any direction, then preview and send.'}>
          <div className="card space-y-4 p-4">
            <VisitLine time={visit.toFormat('h:mm a')} word={null} />
            {plan ? (
              <>
                <p className="text-ink-muted">
                  Sent to {TRY_PATIENT.name}: {plan.items.length === 1 ? '1 item' : `${plan.items.length} items`}, exactly as in the preview.
                </p>
                {/* Beside the phone, to compare word for word. One column has no "beside". */}
                <ol aria-label="What you sent" className="space-y-3 max-lg:hidden">
                  {plan.items.map((item) => (
                    <li key={item.position} className="rounded-lg border border-line p-3">
                      <p className="font-medium">
                        {item.position}. {item.name}
                      </p>
                      <p className="whitespace-pre-wrap">{item.directions}</p>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <section aria-label="Care plan" className="rounded-lg border border-accent-line bg-accent-soft p-3 sm:p-4">
                <CarePlanForm
                  catalogue={TRY_CATALOGUE}
                  preview={(lines: PlanLine[]) => tryPlan(lines, visit)}
                  zone={SAMPLE_ZONE}
                  onSend={async (lines) => {
                    setPlan(tryPlan(lines, visit));
                    setStage('emailed');
                  }}
                />
              </section>
            )}
          </div>
        </Part>

        <Part title="The patient's phone" headingRef={phone}>
          <p role="status" className="min-h-12 text-sm text-ink-muted">
            {stage === 'writing' && 'Nothing yet. The care plan arrives when the doctor sends it.'}
            {stage === 'emailed' && 'An email just arrived. Open the link in it.'}
            {stage === 'checking' && (
              <>
                {TRY_PATIENT.name}'s date of birth is <strong className="font-semibold text-ink">{TRY_PATIENT.dateOfBirthText}</strong>.
              </>
            )}
            {stage === 'opened' && 'Open. These are the words the doctor sent.'}
          </p>
          <PhoneFrame>
            <div
              ref={screen}
              role="region"
              aria-label="Phone screen"
              tabIndex={0}
              className="h-[34rem] overflow-y-auto rounded-[2rem] bg-page px-3 py-6"
              // The numbers are made up: don't let a visitor's own phone dial them.
              onClickCapture={(e) => (e.target as Element).closest('a[href^="tel:"]') && e.preventDefault()}
            >
              {stage === 'writing' && <p className="pt-52 text-center text-sm text-ink-muted">No new messages</p>}
              {stage === 'emailed' && <Email visitDate={visit.toFormat('d LLLL yyyy')} onOpen={() => setStage('checking')} />}
              {stage === 'checking' && (
                <CarePlanDobForm
                  onSubmit={(date) => {
                    const right = date === TRY_PATIENT.dateOfBirth;
                    setWrongDate(!right);
                    if (right) setStage('opened');
                  }}
                  error={wrongDate ? DOB_MISMATCH : null}
                />
              )}
              {stage === 'opened' && plan && <CarePlanView plan={plan} zone={SAMPLE_ZONE} printable={false} />}
            </div>
          </PhoneFrame>
        </Part>
      </div>

      <Part title="The front desk" note="The front desk sees that a plan was sent and opened. It can't read the plan.">
        <div className="card p-4">
          <VisitLine time={visit.toFormat('h:mm a')} word={word} />
        </div>
      </Part>

      {stage === 'opened' && (
        <section aria-label="What just happened" className="space-y-4 rounded-xl border border-accent-line bg-accent-soft p-5">
          <p className="text-lg">The doctor chose every item, the patient got it word for word, and the AI saw none of it.</p>
          <div className="flex flex-wrap gap-3">
            <Link to="/assistant" className="btn-primary min-h-11 px-5">
              Try the assistant <ArrowRight aria-hidden className="size-4" />
            </Link>
            <button type="button" onClick={onAgain} className="btn-secondary min-h-11 px-5">
              <RotateCcw aria-hidden className="size-4" /> Start again
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function Part({ title, note, headingRef, children }: { title: string; note?: string; headingRef?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-3">
      <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="scroll-mt-4 text-xl outline-none">
        {title}
      </h2>
      {note && <p className="text-sm text-ink-muted">{note}</p>}
      {children}
    </section>
  );
}

/** The visit as a line of the staff schedule. */
function VisitLine({ time, word }: { time: string; word: 'NONE' | 'SENT' | 'OPENED' | null }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="font-medium tabular-nums">{time}</span>
      <span className="font-medium">{TRY_PATIENT.name}</span>
      <span className="text-sm text-slate-600">{TRY_VISIT.type}</span>
      <span className="text-sm text-slate-600">{TRY_VISIT.doctor}</span>
      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-ink">completed</span>
      {word && (
        <span role="status">
          <CarePlanBadge word={word} />
        </span>
      )}
    </div>
  );
}

/** The email the clinic sends (api/src/notifications): that a plan is ready, never what is in it. */
function Email({ visitDate, onOpen }: { visitDate: string; onOpen: () => void }) {
  return (
    <article aria-label="Email" className="card space-y-3 p-4">
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Mail aria-hidden className="size-4" /> Eye Clinic
      </p>
      <h3 className="text-lg">Your care plan from Eye Clinic is ready</h3>
      <p>Hello {TRY_PATIENT.name},</p>
      <p>Your doctor has written a care plan for you after your visit on {visitDate}.</p>
      <button type="button" onClick={onOpen} className="min-h-11 font-semibold text-accent underline underline-offset-4">
        Open your care plan
      </button>
      <p className="text-sm text-ink-muted">You will be asked for your date of birth. The link works for 30 days.</p>
    </article>
  );
}

const scrollBehaviour = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
