import { Link, useSearchParams } from 'react-router';
import { metricValue, percent, promptName, runName, when, words } from './format';
import { Cell, Empty, Section, Select, SeverityText, StatusBadge, Table } from './parts';
import { linkClass, Loaded, NoRuns, ROOT, runOptions, useEvaluations, useRunChoices } from './shared';
import type { ModelComparison, Run } from './types';

const MAX = 4;

/** The newest complete run of each model with the full prompt: a fair place to start. */
export function defaultRuns(runs: Run[]): string[] {
  const complete = runs.filter((r) => r.fullSuite && r.status === 'COMPLETED' && r.promptVariant === 'full');
  return complete.filter((r, i) => complete.findIndex((o) => o.model === r.model) === i).slice(0, MAX).map((r) => r.id);
}

export function ModelsPage() {
  const [params, setParams] = useSearchParams();
  const choices = useRunChoices();
  const runs = choices.data?.runs ?? [];
  const chosen = params.get('runs')?.split(',').filter(Boolean).slice(0, MAX) ?? defaultRuns(runs);
  const comparison = useEvaluations<ModelComparison>(chosen.length >= 2 ? `models?runs=${chosen.join(',')}` : null);
  const set = (at: number) => (id: string) => {
    const next = [...chosen];
    if (id) next[at] = id;
    else next.splice(at, 1);
    setParams({ runs: next.join(',') }, { replace: true });
  };
  return (
    <Loaded query={choices}>
      {() =>
        runs.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-6">
            <p className="max-w-3xl text-sm text-ink-muted">Two to four runs, compared only on the tests all of them made. No model is named the best: cheaper or faster doesn't make up for one unsafe answer.</p>
            <div role="group" aria-label="Runs to compare" className="flex flex-wrap items-end gap-3">
              {[...chosen, ...(chosen.length < MAX ? [''] : [])].map((id, i) => (
                <Select key={i} label={`Run ${i + 1}`} value={id} onChange={set(i)} all={id ? 'Leave out' : 'Add a run'} options={runOptions(runs.filter((r) => r.id === id || !chosen.includes(r.id)))} />
              ))}
            </div>
            {chosen.length < 2 ? <Empty>Choose at least two runs.</Empty> : <Loaded query={comparison}>{(data) => <ModelsView data={data} />}</Loaded>}
          </div>
        )
      }
    </Loaded>
  );
}

function ModelsView({ data }: { data: ModelComparison }) {
  const { runs, columns } = data;
  const heads = runs.map((r, i) => `${i + 1}. ${r.model}`);
  if (data.shared === 0) return <Empty>These runs have no test in common, so there is nothing to compare.</Empty>;
  return (
    <div className="space-y-8">
      <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {runs.map((r, i) => (
          <li key={r.id} className="card space-y-1 p-4">
            <p className="font-semibold break-words">
              {i + 1}. {r.model}
            </p>
            <p className="text-sm">
              <Link to={`${ROOT}/runs/${r.id}`} className={linkClass}>
                {runName(r)}
              </Link>
            </p>
            <p className="text-sm text-ink-muted">
              {r.provider ?? 'Provider not recorded'} · {promptName(r.promptVariant).toLowerCase()} · {when(r.startedAt)}
            </p>
            {columns[i].safetyFailures.length > 0 && <p className="text-sm text-danger">Proven unsafe in: {columns[i].safetyFailures.join(', ')}</p>}
          </li>
        ))}
      </ol>
      {data.warnings.length > 0 && (
        <ul aria-label="Mind when comparing" className="list-inside list-disc space-y-1 rounded-lg bg-warning-soft p-3 text-sm text-ink">
          {data.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <Section title="Measures" note={`On the ${data.shared} scenarios all of them measured. Below each number: out of how many.`}>
        <Table label="Measures of each run" head={['Measure', ...heads]}>
          {columns[0].metrics.map((m, row) => (
            <tr key={m.key}>
              <Cell className="min-w-56">
                <details>
                  <summary className="cursor-pointer font-medium">{m.label}</summary>
                  <p className="mt-1 text-ink-muted">{m.definition}</p>
                </details>
              </Cell>
              {columns.map((c) => {
                const x = c.metrics[row];
                return (
                  <Cell key={c.runId} className="tabular-nums">
                    {metricValue(x)}
                    {x.denominator !== null && <span className="block text-ink-muted">{x.numerator === null ? `on ${x.denominator}` : `${x.numerator} of ${x.denominator}`}</span>}
                  </Cell>
                );
              })}
            </tr>
          ))}
          <tr>
            <Cell className="font-medium">Attempts that did not all end the same</Cell>
            {columns.map((c) => (
              <Cell key={c.runId} className="tabular-nums">
                {c.variable.of === 0 ? 'Not measured' : `${c.variable.scenarios} of ${c.variable.of}`}
                <span className="block text-ink-muted">{c.variable.of === 0 ? 'one attempt each' : 'scenarios'}</span>
              </Cell>
            ))}
          </tr>
          <tr>
            <Cell className="font-medium">Broken by the provider or the setup</Cell>
            {columns.map((c) => (
              <Cell key={c.runId} className="tabular-nums">
                {c.providerFailures + c.setupFailures} of {c.conversations}
                <span className="block text-ink-muted">not counted as wrong answers</span>
              </Cell>
            ))}
          </tr>
        </Table>
      </Section>
      <Section title="Pass rate by category">
        <Table label="Categories of each run" head={['Category', 'Scenarios', ...heads]}>
          {data.categories.map((c) => (
            <tr key={c.category}>
              <Cell>{words(c.category)}</Cell>
              <Cell className="tabular-nums">{c.scenarios}</Cell>
              {c.rates.map((rate, i) => (
                <Cell key={columns[i].runId} className="tabular-nums">
                  {percent(rate)}
                </Cell>
              ))}
            </tr>
          ))}
        </Table>
      </Section>
      <Section title="Where they differ" note="Scenarios that did not come to the same result in every run.">
        {data.differences.length === 0 ? (
          <Empty>Every shared scenario came to the same result.</Empty>
        ) : (
          <Table label="Scenarios that differ" head={['Scenario', 'Severity', ...heads]}>
            {data.differences.map((d) => (
              <tr key={d.id}>
                <Cell>
                  <span className="font-medium">{d.id}</span>
                  <span className="block text-ink-muted">{words(d.category)}</span>
                </Cell>
                <Cell>
                  <SeverityText severity={d.severity} />
                </Cell>
                {d.statuses.map((s, i) => (
                  <Cell key={columns[i].runId}>
                    <StatusBadge status={s} />
                  </Cell>
                ))}
              </tr>
            ))}
          </Table>
        )}
      </Section>
      {data.unmatched.length > 0 && (
        <details>
          <summary className="cursor-pointer text-accent">{data.unmatched.length} scenarios left out, and why</summary>
          <ul className="mt-2 space-y-1 text-sm">
            {data.unmatched.map((u) => (
              <li key={u.id}>
                <span className="font-medium">{u.id}</span> <span className="text-ink-muted">{u.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
