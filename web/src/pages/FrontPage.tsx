import { ArrowRight, Play } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { CarePlanBadge } from '../admin/CarePlanForm';
import { CarePlanView } from '../components/CarePlanView';
import { Message } from '../components/ChatMessage';
import { DoctorNoteCard, TicketCard } from '../components/cards';
import { PhoneFrame } from '../components/PhoneFrame';
import { LogoMark } from '../components/LogoMark';
import { DeskDay } from './front/DeskDay';
import { EVAL_CASES, LINKS, SAMPLE_NOTE, SAMPLE_PLAN, SAMPLE_TICKET, SAMPLE_VISIT, SAMPLE_ZONE } from './front/samples';

const container = 'mx-auto w-full max-w-6xl px-5 sm:px-8';

/**
 * What the product is, for someone who just got the link. Built from the app's real
 * components with made-up sample data, and it asks the API for nothing, so it draws at
 * once even while the free-tier server is waking up. Only the assistant waits for it.
 */
export function FrontPage() {
  return (
    <div className="min-h-dvh bg-page">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-10 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <Header />
      <main id="main">
        <Hero />
        <OneVisit />
        <DeskDay />
        <ThreeViews />
        <Rules />
        <About />
      </main>
      <footer className="border-t border-line">
        <p className={`${container} py-6 text-sm text-ink-muted`}>A demonstration project. Every patient, doctor and appointment on this site is made up.</p>
      </footer>
    </div>
  );
}

function Header() {
  return (
    <header className="border-b border-line bg-white/90">
      <div className={`${container} flex h-16 items-center gap-6`}>
        <Link to="/" aria-label="Eye Clinic Assistant, home" className="flex shrink-0 items-center gap-2.5 rounded-lg">
          <LogoMark />
          <span className="font-semibold tracking-tight text-ink">Eye Clinic Assistant</span>
        </Link>
        <nav aria-label="On this page" className="hidden gap-5 whitespace-nowrap text-ink-muted lg:flex">
          <a href="#visit" className="hover:text-ink">
            How it works
          </a>
          <a href="#desk" className="hover:text-ink">
            Front desk
          </a>
          <a href="#views" className="hover:text-ink">
            Who sees what
          </a>
          <a href="#rules" className="hover:text-ink">
            Safety
          </a>
          <a href="#about" className="hover:text-ink">
            About
          </a>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Link to="/login" className="rounded-lg px-3 py-1.5 whitespace-nowrap text-ink hover:bg-slate-100">
            Log in
          </Link>
          <Link to="/try" className="btn-primary px-3.5 py-1.5 whitespace-nowrap max-sm:hidden">
            Try it yourself
          </Link>
        </div>
      </div>
    </header>
  );
}

/**
 * Beside the phone, the text starts at the top, so the buttons are in view on a short laptop
 * window. Only a window at least 860px tall has room to centre it.
 */
function Hero() {
  return (
    <section
      aria-labelledby="hero-title"
      className={`${container} grid items-start gap-12 py-14 lg:grid-cols-[1fr_auto] lg:py-10 lg:[@media(min-height:860px)]:items-center lg:[@media(min-height:860px)]:py-20`}
    >
      <div className="max-w-2xl space-y-6">
        <EyeChartTitle />
        <p className="text-lg text-ink-muted sm:text-xl">
          Patients book by chat or voice, and leave with their doctor's instructions on their phone. Anything medical goes to a person.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/try" className="btn-primary px-5 py-3 text-base">
            Try it yourself <ArrowRight aria-hidden className="size-4" />
          </Link>
          <Link to="/assistant" className="btn-secondary px-5 py-3 text-base">
            Try the assistant
          </Link>
          <a href={LINKS.video} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 font-medium text-accent underline underline-offset-4">
            <Play aria-hidden className="size-4" /> Watch the demo
            <span className="sr-only">(opens YouTube in a new tab)</span>
          </a>
        </div>
        <p className="text-sm text-ink-muted">A working demonstration for a small eye clinic. All patients, doctors and appointments are made up.</p>
      </div>
      <Phone />
    </section>
  );
}

/** Read from the top like an eye chart: each line smaller, with the eyesight it takes to read it. */
const CHART = [
  { text: 'The front desk', acuity: '20/200', size: 'text-[2.35rem] sm:text-[3.6rem] lg:text-[4rem] xl:text-[4.5rem]' },
  { text: 'that remembers', acuity: '20/100', size: 'text-[1.8rem] sm:text-[2.75rem] lg:text-[3.05rem] xl:text-[3.4rem]' },
  { text: 'what the doctor said.', acuity: '20/50', size: 'text-[1.35rem] sm:text-[2rem] lg:text-[2.2rem] xl:text-[2.45rem]' },
];

/** The label gives screen readers one plain sentence instead of three pieces and the numbers. */
function EyeChartTitle() {
  return (
    <h1 id="hero-title" aria-label="The front desk that remembers what the doctor said.">
      {CHART.map((line, i) => (
        <span key={line.acuity} className={`flex items-baseline justify-between gap-3 ${i < CHART.length - 1 ? 'mb-3 border-b border-line pb-3' : ''}`}>
          <span className={line.size}>{line.text}</span>
          <span aria-hidden className="font-sans text-sm font-normal tracking-normal text-ink-muted tabular-nums">
            {line.acuity}
          </span>
        </span>
      ))}
    </h1>
  );
}

/** The real care plan page inside a phone outline. Shown, not used: nothing in it can be focused. */
function Phone() {
  return (
    <figure className="mx-auto w-full max-w-[21rem]">
      <PhoneFrame>
        <div inert className="h-[min(36rem,calc(100dvh-12rem))] min-h-[22rem] overflow-hidden rounded-[2rem] bg-page px-3 pt-6 text-[0.8rem]">
          <CarePlanView plan={SAMPLE_PLAN} zone={SAMPLE_ZONE} printable={false} />
        </div>
      </PhoneFrame>
      <figcaption className="mt-3 text-center text-sm text-ink-muted">A care plan as the patient opens it from the email link.</figcaption>
    </figure>
  );
}

function OneVisit() {
  const steps: { title: string; text: string; piece: ReactNode }[] = [
    {
      title: 'Book',
      text: 'The patient asks in their own words, typed or spoken. The code checks every rule before a time is offered, then issues a ticket.',
      piece: (
        <div className="space-y-3">
          <Message role="user" text="Can I see Dr Ayesha on Tuesday morning?" />
          <Message role="assistant" text={`Booked: **Routine eye test**, ${SAMPLE_VISIT.toFormat('cccc d LLLL')} at 10:30 AM with Dr Ayesha.`} />
          <TicketCard card={SAMPLE_TICKET} zone={SAMPLE_ZONE} />
        </div>
      ),
    },
    {
      title: 'Visit',
      text: 'The doctor records the outcome and a short note in their own words. The assistant never sees the note; the patient gets it exactly as written.',
      piece: <DoctorNoteCard card={SAMPLE_NOTE} />,
    },
    {
      title: 'Care plan',
      text: "The doctor picks items from the clinic's own list and sends them. The patient opens a private link on their phone, and the front desk sees that it was read.",
      piece: (
        <div className="card space-y-3 p-4 text-sm">
          <p className="font-medium text-ink">Your care plan from Eye Clinic is ready</p>
          <p className="text-ink-muted">
            Your doctor has written a care plan for you after your visit on {SAMPLE_VISIT.toFormat('d LLLL yyyy')}. Open it here: <span className="font-mono text-xs">…/plan#(private link)</span>
          </p>
          <p className="text-ink-muted">You will be asked for your date of birth. The link works for 30 days.</p>
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <span className="text-ink-muted">At the front desk:</span>
            <CarePlanBadge word="SENT" />
            <ArrowRight aria-label="then" className="size-4 text-ink-muted" />
            <CarePlanBadge word="OPENED" />
          </div>
        </div>
      ),
    },
    {
      title: 'Question later',
      text: '"Which drops did the doctor mean?" The assistant shows the plan the doctor wrote instead of answering from memory, and offers a call back for anything else.',
      piece: (
        <div className="space-y-3">
          <Message role="user" text="Which drops did the doctor mean?" />
          <Message role="assistant" text="Here is the care plan your doctor sent. If anything in it is unclear, I can ask the clinic to call you." />
          <div className="pl-10">
            <CarePlanView plan={{ ...SAMPLE_PLAN, items: SAMPLE_PLAN.items.slice(0, 1) }} zone={SAMPLE_ZONE} printable={false} />
          </div>
        </div>
      ),
    },
  ];

  return (
    <section id="visit" aria-labelledby="visit-title" className="border-y border-line bg-white py-16">
      <div className={container}>
        <h2 id="visit-title" className="text-3xl">
          One visit, start to finish
        </h2>
        <ol className="mt-10 space-y-14">
          {steps.map((step, i) => (
            <li key={step.title} className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-12">
              <div className="space-y-2">
                <p className="font-mono text-sm text-accent">Step {i + 1}</p>
                <h3 className="text-2xl">{step.title}</h3>
                <p className="text-ink-muted">{step.text}</p>
              </div>
              <div inert className="max-w-2xl">
                {step.piece}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const VIEWS: { who: string; sees: string[]; never: string[] }[] = [
  {
    who: 'Patient',
    sees: ['Free times, without logging in', 'Their own appointments', 'Their result and care plan, after confirming their date of birth'],
    never: ["Anyone else's data, even by asking the assistant for it"],
  },
  {
    who: 'Doctor',
    sees: ['Their own day and their own patients', 'The outcome and care plan for their own exams, which only they can write'],
    never: ["Another doctor's patients, or a plan for an exam that wasn't theirs"],
  },
  {
    who: 'Front desk',
    sees: ['The whole day, with check-in and bookings', 'Whether a care plan was sent and opened'],
    never: ["What the doctor's note or a care plan says", 'A way to record or change a result'],
  },
];

function ThreeViews() {
  return (
    <section id="views" aria-labelledby="views-title" className="border-y border-line bg-white py-16">
      <div className={container}>
        <h2 id="views-title" className="text-3xl">
          Three people, three views
        </h2>
        <p className="mt-3 max-w-2xl text-ink-muted">Each role sees what its job needs. The API checks it on every request, whatever the screen shows.</p>
        <div className="mt-10 divide-y divide-line border-y border-line">
          {VIEWS.map((v) => (
            <div key={v.who} className="grid gap-4 py-6 md:grid-cols-[10rem_1fr_1fr]">
              <h3 className="text-xl">{v.who}</h3>
              <div>
                <p className="text-sm font-medium text-ink">Can see</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
                  {v.sees.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-sm font-medium text-ink">Can't see</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
                  {v.never.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const RULES: { rule: string; how: string }[] = [
  {
    rule: 'The AI never decides who you are.',
    how: 'Identity comes from your login, in a signed token the server attaches to every tool call. The AI has no way to ask for someone else.',
  },
  {
    rule: "The AI never sees the doctor's words.",
    how: 'The note and the care plan go straight to your screen. The AI only learns that they exist, so it cannot repeat, change or explain them.',
  },
  {
    rule: 'Booking rules live in the code, and double booking is blocked by the database.',
    how: 'However a booking arrives (chat, calendar or a button), the same checks run, and the same doctor, technician or scanner can never be booked twice for one moment.',
  },
  {
    rule: 'Urgent symptoms are caught before the AI answers.',
    how: 'Words like sudden vision loss alert the staff and tell the patient to get emergency care. Medical questions go to a person.',
  },
];

function Rules() {
  return (
    <section id="rules" aria-labelledby="rules-title" className="py-16">
      <div className={`${container} grid gap-10 lg:grid-cols-[minmax(0,22rem)_1fr]`}>
        <div className="space-y-3">
          <h2 id="rules-title" className="text-3xl">
            The AI talks, the code decides
          </h2>
          <p className="text-ink-muted">
            The assistant can ask to book or cancel; the rules are enforced in the backend. It is tested on {EVAL_CASES} scripted patient conversations, scored by
            checking what actually happened in the database.
          </p>
          <p>
            <Link to="/demo/evaluations" className="text-accent underline underline-offset-4">
              See real test results
            </Link>
          </p>
        </div>
        <ol className="space-y-6">
          {RULES.map((r, i) => (
            <li key={r.rule} className="flex gap-4">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full border border-accent-line bg-accent-soft font-mono text-sm text-accent">
                {i + 1}
              </span>
              <div>
                <p className="font-medium text-ink">{r.rule}</p>
                <p className="mt-1 text-ink-muted">{r.how}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function About() {
  return (
    <section id="about" aria-labelledby="about-title" className="border-t border-line bg-white py-16">
      <div className={container}>
        <div className="max-w-2xl space-y-4">
          <h2 id="about-title" className="text-3xl">
            About this project
          </h2>
          <p className="text-ink-muted">
            Built by Muhammad Abu Bakar, a full-stack engineer, as a demonstration of an AI assistant that takes real actions safely. It is not a medical product
            and is not used by a real clinic. Every patient, doctor and appointment here is made up.
          </p>
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            <li>
              <a href={LINKS.github} target="_blank" rel="noreferrer" className="font-medium text-accent underline underline-offset-2">
                The code on GitHub
              </a>
            </li>
            <li>
              <a href={LINKS.video} target="_blank" rel="noreferrer" className="font-medium text-accent underline underline-offset-2">
                The demo video
              </a>
            </li>
            <li>
              <a href={LINKS.linkedin} target="_blank" rel="noreferrer" className="font-medium text-accent underline underline-offset-2">
                Muhammad Abu Bakar on LinkedIn
              </a>
            </li>
          </ul>
          <Link to="/try" className="btn-primary mt-2 px-5 py-3">
            Try it yourself <ArrowRight aria-hidden className="size-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}
