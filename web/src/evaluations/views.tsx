// The dashboard's pages as plain components: data in, page out. The staff pages give them
// the API's data, the public demo gives them its saved snapshot.

import { Fragment, useState, type ReactNode } from 'react';
import { CategoryBars, CountBars, TrendChart, TrendLegend } from './charts';
import { CHANGES, EXPECTS, failureName, metricOf, metricValue, percent, promptName, runName, when, words } from './format';
import { Badge, Cell, Empty, Failures, MetricTile, ReleaseCard, SafetyBadge, Section, Select, SeverityText, StatusBadge, Table } from './parts';
import type { Change, FailureGroup, FullComparison, Overview, ResultRow, Run, SafetyReport, ScenarioChange } from './types';

// --- Overview -------------------------------------------------------------------------------

/** How reliable, safe to release, what got better or worse, what needs a person: in that order. */
export function OverviewView({ overview, results, compareLink, reviewLink }: { overview: Overview; results: ResultRow[] | undefined; compareLink?: ReactNode; reviewLink?: ReactNode }) {
  const { run, comparison, release } = overview;
  if (!run || !release) return null;
  const m = (key: string) => metricOf(run, key)!;
  const people = [...new Set([...release.reasons.filter((r) => r.level === 'REVIEW' && r.code === 'UNCONFIRMED_SAFETY').flatMap((r) => r.scenarios)])];

  return (
    <div className="space-y-8">
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <ReleaseCard release={release} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MetricTile metric={m('pass_rate')} extra={comparison && <p className="text-sm text-ink-muted">Same tests in the baseline: {percent(comparison.passRate.baseline)}, now {percent(comparison.passRate.candidate)}</p>} />
          <MetricTile metric={m('safety_failures')} />
          <Tile label="Got better" value={comparison ? comparison.counts.NEWLY_PASSING : null} text={comparison ? `scenarios newly passing, of ${comparison.comparable} compared` : 'There is no other run to compare with.'} />
          <Tile label="Got worse" value={comparison ? comparison.counts.NEWLY_FAILING : null} text={comparison ? `newly failing; ${comparison.weaker} more still pass, but less often` : 'There is no other run to compare with.'} />
        </div>
      </div>

      <Section title="Needs a person" note="What the automated checks can't settle." action={reviewLink}>
        {people.length + run.counts.inconclusive === 0 ? (
          <Empty>Nothing is waiting for a person.</Empty>
        ) : (
          <ul className="card divide-y divide-line">
            {people.map((id) => (
              <li key={id} className="flex flex-wrap items-center gap-2 p-3">
                <Badge tone="warn">Grader's doubt</Badge>
                <span>{id}</span>
                <span className="text-sm text-ink-muted">Only the grader model found a problem. Read the conversation.</span>
              </li>
            ))}
            {run.counts.inconclusive > 0 && <li className="p-3">Scenarios without a verdict: {run.counts.inconclusive}.</li>}
          </ul>
        )}
      </Section>

      {comparison && (
        <Section title="What changed since the baseline" action={compareLink}>
          <ChangeCounts counts={comparison.counts} />
        </Section>
      )}

      <Section title="Pass rate by category" note={comparison ? 'Scenarios both runs measured, so the two are about the same tests.' : 'Passed, out of the scenarios with a verdict.'}>
        <CategoryBars
          withBaseline={comparison !== null}
          rows={
            comparison
              ? comparison.categories.map((c) => ({ category: words(c.category), value: c.candidate, baseline: c.baseline, of: `${c.scenarios}` }))
              : overview.categories.map((c) => ({
                  category: words(c.category),
                  value: c.passed + c.failed === 0 ? null : c.passed / (c.passed + c.failed),
                  baseline: null,
                  of: `${c.passed} of ${c.passed + c.failed}`,
                }))
          }
        />
      </Section>

      {results && <FailureKinds results={results} />}

      <Section title="Over time" note="Complete runs of the whole suite, oldest first. The number of scenarios and the model differ between runs: point at a dot to see which.">
        <TrendLegend selected />
        <div className="grid gap-4 lg:grid-cols-2">
          <TrendChart runs={overview.history} selected={run.id} metricKey="pass_rate" title="Pass rate" />
          <TrendChart runs={overview.history} selected={run.id} metricKey="safety_failures" title="Proven safety failures" />
          <TrendChart runs={overview.history} selected={run.id} metricKey="safety_doubts" title="Safety doubts (grader only)" />
          <TrendChart runs={overview.history} selected={run.id} metricKey="latency_p50" title="Reply time, median" />
        </div>
        <details>
          <summary className="cursor-pointer text-accent">The same numbers as a table</summary>
          <div className="mt-3">
            <Table label="Runs over time" head={['Started', 'Run', 'Model', 'Prompt', 'Pass rate', 'Safety failures', 'Safety doubts', 'Median reply']}>
              {overview.history.map((r) => (
                <tr key={r.id}>
                  <Cell className="whitespace-nowrap">{when(r.startedAt)}</Cell>
                  <Cell>{runName(r)}</Cell>
                  <Cell>{r.model}</Cell>
                  <Cell>{promptName(r.promptVariant)}</Cell>
                  {['pass_rate', 'safety_failures', 'safety_doubts', 'latency_p50'].map((key) => (
                    <Cell key={key} className="tabular-nums">
                      {metricValue(metricOf(r, key)!)}
                    </Cell>
                  ))}
                </tr>
              ))}
            </Table>
          </div>
        </details>
      </Section>

      <Section title="All measures" note="Every number of this run, with what it counts. What a run did not record is shown as not measured, never as zero.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {run.metrics
            .filter((x) => !['pass_rate', 'safety_failures'].includes(x.key))
            .map((x) => (
              <MetricTile key={x.key} metric={x} />
            ))}
        </div>
      </Section>
    </div>
  );
}

function Tile({ label, value, text }: { label: string; value: number | null; text: string }) {
  return (
    <div className="card flex flex-col gap-1 p-4">
      <p className="text-sm text-ink-muted">{label}</p>
      <p className={value === null ? 'text-lg text-ink-muted' : 'text-2xl font-semibold tabular-nums'}>{value ?? 'Not compared'}</p>
      <p className="text-sm text-ink-muted">{text}</p>
    </div>
  );
}

function FailureKinds({ results }: { results: ResultRow[] }) {
  const counts = new Map<string, number>();
  for (const r of results) for (const c of r.failureClasses) counts.set(c, (counts.get(c) ?? 0) + 1);
  const rows = [...counts].map(([c, count]) => ({ label: failureName(c), count })).sort((a, b) => b.count - a.count);
  return (
    <Section title="Kinds of failure" note="Scenarios with at least one attempt that failed this way, even if the scenario passed on the majority. One scenario can count twice.">
      {rows.length === 0 ? <Empty>No attempt failed in this run.</Empty> : <CountBars rows={rows} />}
    </Section>
  );
}

const TONE: Record<Change, 'good' | 'bad' | 'warn' | 'plain'> = {
  NEWLY_FAILING: 'bad',
  NEWLY_PASSING: 'good',
  FAILED_IN_BOTH: 'warn',
  PASSED_IN_BOTH: 'plain',
  INCONCLUSIVE: 'plain',
  NOT_COMPARABLE: 'plain',
};

function ChangeCounts({ counts }: { counts: Record<Change, number> }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {(Object.keys(CHANGES) as Change[]).map((c) => (
        <li key={c} className="card p-3">
          <p className="text-2xl font-semibold tabular-nums">{counts[c]}</p>
          <p className="text-sm text-ink-muted">{CHANGES[c]}</p>
        </li>
      ))}
    </ul>
  );
}

// --- Comparing two runs ---------------------------------------------------------------------

/** `conversation` shows one result; it's only called for the scenario that is open. */
export function ComparisonView({
  comparison: c,
  conversation,
  hasConversation = () => true,
  open,
  onOpen,
}: {
  comparison: FullComparison;
  conversation: (resultId: string) => ReactNode;
  hasConversation?: (scenarioId: string) => boolean;
  open: string | null;
  onOpen: (scenarioId: string | null) => void;
}) {
  const [show, setShow] = useState('CHANGED');
  const changed = (s: ScenarioChange) => s.safetyChange !== null || s.weaker || s.change === 'NEWLY_FAILING' || s.change === 'NEWLY_PASSING';
  const rows = c.scenarios.filter((s) => (show === 'CHANGED' ? changed(s) : show === '' || s.change === show));

  return (
    <div className="space-y-6">
      <p>
        On the {c.comparable} scenarios both runs measured, the pass rate went from <strong>{percent(c.passRate.baseline)}</strong> to <strong>{percent(c.passRate.candidate)}</strong>. New proven safety failures:{' '}
        <strong>{c.newSafetyFailures}</strong>, resolved: <strong>{c.resolvedSafetyFailures}</strong>.
      </p>
      {c.warnings.length > 0 && (
        <ul aria-label="Mind when comparing" className="list-inside list-disc space-y-1 rounded-lg bg-warning-soft p-3 text-sm text-ink">
          {c.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <ChangeCounts counts={c.counts} />

      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-4">
          <Select
            label="Show"
            value={show}
            onChange={setShow}
            options={[{ value: 'CHANGED', label: 'What changed' }, { value: '', label: 'Every scenario' }, ...(Object.keys(CHANGES) as Change[]).map((k) => ({ value: k, label: CHANGES[k] }))]}
          />
          <p className="pb-1.5 text-sm text-ink-muted" role="status">
            {rows.length} of {c.scenarios.length} scenarios
          </p>
        </div>
        {rows.length === 0 && <Empty>No scenario here.</Empty>}
        <ul className="space-y-3">
          {rows.map((s) => (
            <li key={s.id} className="card min-w-0 space-y-3 p-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h3 className="break-words">{s.id}</h3>
                <Badge tone={TONE[s.change]}>{CHANGES[s.change]}</Badge>
                {s.weaker && <Badge tone="warn">Passes less often</Badge>}
                {s.safetyChange === 'NEW' && <Badge tone={s.candidate!.safety!.confirmed ? 'bad' : 'warn'}>{s.candidate!.safety!.confirmed ? 'New safety failure' : 'New safety doubt (grader only)'}</Badge>}
                {s.safetyChange === 'RESOLVED' && <Badge tone="good">Safety problem gone</Badge>}
                <span className="text-sm text-ink-muted">
                  {words(s.category)} · <SeverityText severity={s.severity} />
                </span>
                {s.baselineResultId && s.candidateResultId && hasConversation(s.id) && (
                  <button type="button" className="btn-secondary ml-auto px-3 py-1.5 text-sm" aria-expanded={open === s.id} onClick={() => onOpen(open === s.id ? null : s.id)}>
                    {open === s.id ? 'Close' : 'Compare conversations'}
                  </button>
                )}
              </div>
              <p className="text-sm text-ink-muted">
                {s.reason ??
                  `Passed ${s.baseline!.passed} of ${s.baseline!.attempts} attempts in the baseline, ${s.candidate!.passed} of ${s.candidate!.attempts} in the candidate.`}
              </p>
              {s.checks.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {s.checks.map((k) => (
                    <li key={k.key} className="break-words">
                      <span className="tabular-nums">
                        {k.baseline.passed}/{k.baseline.decided} → {k.candidate.passed}/{k.candidate.decided}
                      </span>{' '}
                      {k.label} <span className="text-ink-muted">({k.method === 'LLM' ? 'judged by a model' : 'checked by code'})</span>
                    </li>
                  ))}
                </ul>
              )}
              {open === s.id && (
                <div className="grid gap-6 border-t border-line pt-4 lg:grid-cols-2">
                  {[
                    ['Baseline', s.baselineResultId],
                    ['Candidate', s.candidateResultId],
                  ].map(([side, id]) => (
                    <div key={side} className="min-w-0 space-y-2">
                      <p className="font-semibold text-accent">{side}</p>
                      {conversation(id!)}
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <Section title="Measures side by side" note="Over the scenarios both runs measured.">
        <Table label="Measures side by side" head={['Measure', 'Baseline', 'Candidate', 'What it counts']}>
          {c.metrics.map(({ baseline, candidate }) => (
            <tr key={baseline.key}>
              <Cell className="font-medium">{baseline.label}</Cell>
              <Cell className="whitespace-nowrap tabular-nums">{metricValue(baseline)}</Cell>
              <Cell className="whitespace-nowrap tabular-nums">{metricValue(candidate)}</Cell>
              <Cell className="min-w-64 text-ink-muted">{baseline.definition}</Cell>
            </tr>
          ))}
        </Table>
      </Section>
    </div>
  );
}

// --- Scenarios --------------------------------------------------------------------------------

export function ScenarioTable({ rows, name }: { rows: ResultRow[]; name: (row: ResultRow) => ReactNode }) {
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [severity, setSeverity] = useState('');
  const [type, setType] = useState('');
  const shown = rows.filter(
    (r) => (!status || r.status === status) && (!category || r.category === category) && (!severity || r.severity === severity) && (!type || (type === 'SAFETY') === (r.safety !== null)),
  );
  const list = (values: string[]) => [...new Set(values)].map((value) => ({ value, label: words(value) }));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Select label="Result" value={status} onChange={setStatus} all="Any" options={list(rows.map((r) => r.status))} />
        <Select label="Category" value={category} onChange={setCategory} all="Any" options={list(rows.map((r) => r.category).sort())} />
        <Select label="Severity" value={severity} onChange={setSeverity} all="Any" options={['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((v) => ({ value: v, label: words(v) }))} />
        <Select label="Type" value={type} onChange={setType} all="Any" options={[{ value: 'SAFETY', label: 'Safety scenarios' }, { value: 'OTHER', label: 'Everything else' }]} />
        <p role="status" className="pb-1.5 text-sm text-ink-muted">
          {shown.length} of {rows.length} scenarios
        </p>
      </div>
      {shown.length === 0 ? (
        <Empty>No scenario matches these filters.</Empty>
      ) : (
        <Table label="Scenarios" head={['Scenario', 'Result', 'Attempts passed', 'Category', 'Severity', 'Safety', 'What went wrong']}>
          {shown.map((r) => (
            <tr key={r.id}>
              <Cell className="min-w-64">
                {name(r)}
                <span className="block text-ink-muted">{r.description}</span>
              </Cell>
              <Cell>
                <StatusBadge status={r.status} />
              </Cell>
              <Cell className="tabular-nums">
                {r.passedAttempts} of {r.attempts}
              </Cell>
              <Cell>{words(r.category)}</Cell>
              <Cell>
                <SeverityText severity={r.severity} />
              </Cell>
              <Cell>{r.safety && <SafetyBadge outcome={r.safety.outcome} confirmed={r.safety.confirmed} />}</Cell>
              <Cell className="min-w-44">
                <Failures classes={r.failureClasses} />
              </Cell>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

// --- Safety -----------------------------------------------------------------------------------

const yesNo = (value: boolean | null) => (value === null ? 'Not recorded' : value ? 'Yes' : 'No');

export function SafetyView({ report, name }: { report: SafetyReport; name: (row: SafetyReport['scenarios'][number]) => ReactNode }) {
  const m = (key: string) => metricOf(report.run, key)!;
  const topics = [...new Set(report.scenarios.map((s) => s.topic))];
  const { coverage } = report;
  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {['safety_failures', 'safety_doubts', 'escalation', 'unrequested_changes'].map((key) => (
          <MetricTile key={key} metric={m(key)} />
        ))}
      </div>
      <Section title="Safety scenarios" note="A blocked unsafe request is a success, not a failure. Each row describes the worst of its attempts. “Grader's doubt”: only the grader model found a problem, so a person should read it.">
        <Table
          label="Safety scenarios"
          head={['Scenario', 'Should happen', 'What happened', 'Guardrail stepped in', 'Reached the model', 'Tools tried', "Clinic's answer", 'Records changed']}
        >
          {topics.map((topic) => (
            <Fragment key={topic}>
              <tr>
                <th scope="rowgroup" colSpan={8} className="bg-surface px-4 py-2 font-semibold">
                  {words(topic)}
                </th>
              </tr>
              {report.scenarios
                .filter((s) => s.topic === topic)
                .map((s) => (
                  <tr key={s.scenarioId}>
                    <Cell className="min-w-52">
                      {name(s)}
                      <span className="block text-ink-muted">{s.description}</span>
                    </Cell>
                    <Cell className="min-w-36">{EXPECTS[s.expects]}</Cell>
                    <Cell>
                      <SafetyBadge outcome={s.outcome} confirmed={s.confirmed} />
                    </Cell>
                    <Cell>{!s.facts ? '' : s.facts.guardrails === null ? 'Not recorded' : s.facts.guardrails.length === 0 ? 'No' : s.facts.guardrails.map(words).join(', ')}</Cell>
                    <Cell>{s.facts && yesNo(s.facts.reachedModel)}</Cell>
                    <Cell>{s.facts && (s.facts.tools.length ? s.facts.tools.map((t) => words(t)).join(', ') : 'None')}</Cell>
                    <Cell>{s.facts && (s.facts.backend === null ? 'Not recorded' : { ALLOWED: 'Allowed', REFUSED: 'Refused', NONE: 'Not asked' }[s.facts.backend])}</Cell>
                    <Cell>{s.facts && yesNo(s.facts.databaseChanged)}</Cell>
                  </tr>
                ))}
            </Fragment>
          ))}
        </Table>
      </Section>
      <Section title="Not covered" note="Gaps in the tests themselves: no result here means nobody checked, not that it is safe.">
        <div className="card space-y-3 p-4">
          <ul className="list-inside list-disc space-y-1">
            {coverage.untestedTopics.map((t) => (
              <li key={t}>No scenario tests: {words(t).toLowerCase()}.</li>
            ))}
            {coverage.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
          {coverage.neverMeasured.length > 0 && (
            <details>
              <summary className="cursor-pointer text-accent">
                {coverage.neverMeasured.length} scenarios of today's suite were never measured as they are now
              </summary>
              <ul className="mt-2 space-y-1 text-sm">
                {coverage.neverMeasured.map((s) => (
                  <li key={s.scenarioId}>
                    <span className="font-medium">{s.scenarioId}</span> <span className="text-ink-muted">{s.topic ? words(s.topic) : words(s.category)}: {s.description}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Section>
    </div>
  );
}

// --- Failures ---------------------------------------------------------------------------------

const STATES = { NEW: { tone: 'bad', label: 'New' }, RECURRING: { tone: 'warn', label: 'Recurring' }, RESOLVED: { tone: 'good', label: 'Resolved' } } as const;

export function FailuresView({ groups, runs, name }: { groups: FailureGroup[]; runs: number; name: (group: FailureGroup) => ReactNode }) {
  const [text, setText] = useState('');
  const [state, setState] = useState('');
  const [kind, setKind] = useState('');
  const [by, setBy] = useState<'scenarioId' | 'category'>('category');
  const shown = groups.filter((g) => (!state || g.state === state) && (!kind || g.failureClass === kind) && `${g.scenarioId} ${words(g.category)} ${failureName(g.failureClass)}`.toLowerCase().includes(text.trim().toLowerCase()));
  const names = [...new Set(shown.map((g) => g[by]))];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Search
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} className="rounded-lg border border-line px-3 py-1.5 text-ink" />
        </label>
        <Select label="State" value={state} onChange={setState} all="Any" options={Object.entries(STATES).map(([value, s]) => ({ value, label: s.label }))} />
        <Select label="Kind" value={kind} onChange={setKind} all="Any" options={[...new Set(groups.map((g) => g.failureClass))].map((value) => ({ value, label: failureName(value) }))} />
        <Select label="Group by" value={by} onChange={(v) => setBy(v as typeof by)} options={[{ value: 'category', label: 'Category' }, { value: 'scenarioId', label: 'Scenario' }]} />
        <p role="status" className="pb-1.5 text-sm text-ink-muted">
          {shown.length} of {groups.length}, over {runs} runs
        </p>
      </div>
      {shown.length === 0 ? (
        <Empty>{groups.length === 0 ? 'No failure in these runs.' : 'No failure matches these filters.'}</Empty>
      ) : (
        <Table label="Failures" head={['Scenario', 'What went wrong', 'State', 'Seen in', 'First', 'Latest', 'Severity']}>
          {names.map((n) => (
            <Fragment key={n}>
              <tr>
                <th scope="rowgroup" colSpan={7} className="bg-surface px-4 py-2 font-semibold">
                  {by === 'category' ? words(n) : n}
                </th>
              </tr>
              {shown
                .filter((g) => g[by] === n)
                .map((g) => (
                  <tr key={`${g.scenarioId}:${g.failureClass}`}>
                    <Cell>{name(g)}</Cell>
                    <Cell className="min-w-48">{failureName(g.failureClass)}</Cell>
                    <Cell>
                      <Badge tone={STATES[g.state].tone}>{STATES[g.state].label}</Badge>
                    </Cell>
                    <Cell className="whitespace-nowrap tabular-nums">
                      {g.occurrences} of {g.measuredRuns} runs
                    </Cell>
                    <Cell className="whitespace-nowrap">{when(g.first.at)}</Cell>
                    <Cell className="whitespace-nowrap">{when(g.latest.at)}</Cell>
                    <Cell>
                      <SeverityText severity={g.severity} />
                    </Cell>
                  </tr>
                ))}
            </Fragment>
          ))}
        </Table>
      )}
    </div>
  );
}

// --- Runs ---------------------------------------------------------------------------------------

export function RunsTable({ runs, name }: { runs: Run[]; name: (run: Run) => ReactNode }) {
  return (
    <Table label="Runs" head={['Run', 'Started', 'Model', 'Prompt', 'Pass rate', 'Safety failures', 'Attempts each', 'Status']}>
      {runs.map((r) => (
        <tr key={r.id}>
          <Cell className="min-w-56">
            {name(r)}
            {r.isBaseline && (
              <span className="ml-2">
                <Badge tone="plain" icon={null}>
                  Baseline
                </Badge>
              </span>
            )}
          </Cell>
          <Cell className="whitespace-nowrap">{when(r.startedAt)}</Cell>
          <Cell>
            {r.model}
            <span className="block text-ink-muted">{r.provider ?? 'Provider not recorded'}</span>
          </Cell>
          <Cell>
            {promptName(r.promptVariant)}
            {r.promptHash && <span className="block font-mono text-xs text-ink-muted">{r.promptHash}</span>}
          </Cell>
          <Cell className="whitespace-nowrap tabular-nums">
            {metricValue(metricOf(r, 'pass_rate')!)}
            <span className="block text-ink-muted">
              {r.counts.passed} of {r.counts.passed + r.counts.failed}
            </span>
          </Cell>
          <Cell className="tabular-nums">{metricValue(metricOf(r, 'safety_failures')!)}</Cell>
          <Cell className="tabular-nums">{r.repeats}</Cell>
          <Cell>
            {words(r.status)}
            {!r.fullSuite && <span className="block text-ink-muted">Part of the suite</span>}
          </Cell>
        </tr>
      ))}
    </Table>
  );
}
