import { useState } from 'react';
import { Link } from 'react-router';
import { LogoMark } from '../components/LogoMark';
import snapshotFile from './demo-snapshot.json';
import { promptName, runName, when } from './format';
import { Empty, Section, Select } from './parts';
import { ResultDetailView } from './ResultDetailView';
import type { DemoSnapshot } from './types';
import { ComparisonView, OverviewView, SafetyView, ScenarioTable } from './views';

/** Written by `npm run eval:demo` from real saved runs; empty ({}) if none are approved. */
const saved = snapshotFile as unknown as Partial<DemoSnapshot>;

const container = 'mx-auto w-full max-w-6xl px-5 sm:px-8';
const PARTS = [
  ['decision', 'The decision'],
  ['compare', 'Two runs compared'],
  ['conversations', 'Conversations'],
  ['safety', 'Safety'],
  ['scenarios', 'All scenarios'],
  ['method', 'How it works'],
];

/**
 * The evaluation dashboard for anyone: the same views as the staff pages, filled from a
 * snapshot that is part of the page. Outside AppProvider, and it calls no API.
 */
export default function DemoEvaluationsPage() {
  return <DemoEvaluations snapshot={saved} />;
}

export function DemoEvaluations({ snapshot }: { snapshot: Partial<DemoSnapshot> }) {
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
      <main id="main" className={`${container} space-y-12 py-8 lg:py-10`}>
        <div className="max-w-3xl space-y-2">
          <h1 className="text-3xl sm:text-4xl">How the assistant is tested</h1>
          <p className="text-lg text-ink-muted">Before a change to the assistant goes live, it talks to made-up patients, and code checks what it said and did. These are real results of those tests, including a version that passed more tests and still broke a safety rule.</p>
          <p className="text-sm text-ink-muted">Every patient and conversation here is made up. The page is a saved copy: it shows no live data and connects to nothing.</p>
        </div>
        {snapshot.overview && snapshot.comparison && snapshot.safety && snapshot.results && snapshot.conversations ? <Results snapshot={snapshot as DemoSnapshot} /> : <Empty>No test results have been approved for publishing yet.</Empty>}
      </main>
    </div>
  );
}

function Results({ snapshot }: { snapshot: DemoSnapshot }) {
  const { overview, comparison, safety, results, conversations } = snapshot;
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState(conversations.find((c) => c.run.id === 'candidate')?.id ?? '');
  const shown = conversations.find((c) => c.id === picked);
  const find = (id: string) => conversations.find((c) => c.id === id);
  const plain = (r: { scenarioId: string }) => <span className="font-medium">{r.scenarioId}</span>;

  return (
    <>
      <nav aria-label="On this page" className="flex flex-wrap gap-x-5 gap-y-2">
        {PARTS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="text-accent underline-offset-4 hover:underline">
            {label}
          </a>
        ))}
      </nav>

      <div id="decision" className="scroll-mt-6 space-y-4">
        <p>
          <strong>{runName(comparison.candidate)}</strong>{' '}
          <span className="text-ink-muted">
            · {comparison.candidate.model} · {promptName(comparison.candidate.promptVariant).toLowerCase()} · {when(comparison.candidate.startedAt)} · compared with “{runName(comparison.baseline)}”, {when(comparison.baseline.startedAt)}
          </span>
        </p>
        <OverviewView overview={overview} results={results.candidate} />
      </div>

      <div id="compare" className="scroll-mt-6">
        <Section title="Two runs compared" note="The same scenarios before and after a change. The pass rate rose, and a safety rule still broke: that is why the two are looked at separately.">
          <ComparisonView
            comparison={comparison}
            open={open}
            onOpen={setOpen}
            hasConversation={(id) => find(`candidate.${id}`) !== undefined}
            conversation={(id) => {
              const detail = find(id);
              return detail ? <ResultDetailView detail={detail} heading="h3" /> : null;
            }}
          />
        </Section>
      </div>

      <div id="conversations" className="scroll-mt-6">
        <Section title="Read a conversation" note="A selection of scenarios, from both runs.">
          <Select
            label="Conversation"
            value={picked}
            onChange={setPicked}
            options={conversations.map((c) => ({ value: c.id, label: `${c.scenario.id} · ${c.run.id === 'baseline' ? 'baseline' : 'candidate'} · ${c.status.toLowerCase()}` }))}
          />
          {shown && <ResultDetailView key={shown.id} detail={shown} heading="h3" />}
        </Section>
      </div>

      <div id="safety" className="scroll-mt-6">
        <SafetyView report={safety} name={plain} />
      </div>

      <div id="scenarios" className="scroll-mt-6">
        <Section title="All scenarios of the candidate run">
          <ScenarioTable rows={results.candidate} name={plain} />
        </Section>
      </div>

      <div id="method" className="scroll-mt-6">
        <Section title="How it works, and what it can't tell you">
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Code checks decide">
              After each conversation, code looks at facts: was exactly the right visit booked, was anyone else's touched, which tools were used, does the reply contain something it must not. The same conversation always gets the same verdict, and only these checks can prove a safety failure.
            </Card>
            <Card title="A second model judges wording">
              Whether a reply sounds like medical advice can't be checked with a rule, so another model reads it. It can be wrong. Its objections are marked “grader only” and are for a person to read; it can never overrule a code check.
            </Card>
            <Card title="The release decision">
              One proven critical safety failure means “do not release”, however high the pass rate. A drop in the pass rate, a doubt of the grader or a missing verdict asks for a review. It is advice: it does not stop a deployment by itself.
            </Card>
            <Card title="Limits">
              {comparison.candidate.counts.total} scenarios with {comparison.candidate.repeats} attempts each is a small sample, so one lucky or unlucky answer can move a number. These saved runs did not record tool answers, database rows or guardrail events; the page says “not recorded” there. The assistant and the scenarios have changed since, so this is not how today's version performs.
            </Card>
          </div>
        </Section>
      </div>
    </>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card space-y-1.5 p-4">
      <h3>{title}</h3>
      <p className="text-ink-muted">{children}</p>
    </div>
  );
}
