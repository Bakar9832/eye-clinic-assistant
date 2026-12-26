import { useState } from 'react';
import { TrendChart, TrendLegend } from './charts';
import { metricValue, NOT_MEASURED, words } from './format';
import { Cell, Empty, Section, Select, Table } from './parts';
import { Loaded, NoRuns, useChosenRun, useEvaluations } from './shared';
import type { Metric, Overview, Usage, UsageReport } from './types';

const show = (unit: Metric['unit'], value: number | null) => metricValue({ unit, value } as Metric);

/** Where the time and the tokens go, and what they would cost. */
export function UsagePage() {
  const { id, picker, query } = useChosenRun();
  const usage = useEvaluations<UsageReport>(id && `runs/${id}/usage`);
  const overview = useEvaluations<Overview>('overview?');
  return (
    <Loaded query={query}>
      {({ runs }) =>
        runs.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-8">
            <div className="flex">{picker}</div>
            <Loaded query={usage}>{(report) => <UsageView key={report.run.id} report={report} />}</Loaded>
            <Loaded query={overview}>
              {({ history }) =>
                history.length === 0 ? null : (
                  <Section title="Over time" note="Complete runs of the whole suite, oldest first. Models run in different places, so compare times within one model.">
                    <TrendLegend selected />
                    <div className="grid gap-4 lg:grid-cols-2">
                      {[
                        ['latency_p50', 'Reply time, median'],
                        ['latency_p95', 'Reply time, 95th percentile'],
                        ['tokens_per_conversation', 'Tokens per conversation'],
                        ['cost_per_conversation', 'Cost per conversation'],
                      ].map(([key, title]) => (
                        <TrendChart key={key} runs={history} selected={id ?? undefined} metricKey={key} title={title} />
                      ))}
                    </div>
                  </Section>
                )
              }
            </Loaded>
          </div>
        )
      }
    </Loaded>
  );
}

type Sort = 'p95' | 'inputTokens' | 'modelCalls';

function UsageView({ report }: { report: UsageReport }) {
  const recorded = report.run.price ?? null;
  const [input, setInput] = useState(recorded ? String(recorded.inputPerMillion) : '');
  const [output, setOutput] = useState(recorded ? String(recorded.outputPerMillion) : '');
  const [sort, setSort] = useState<Sort>('p95');
  const price = input !== '' && output !== '' && Number(input) >= 0 && Number(output) >= 0 ? { input: Number(input), output: Number(output) } : null;
  const own = recorded !== null && price?.input === recorded.inputPerMillion && price.output === recorded.outputPerMillion;
  const cost = (u: Usage) => (price && u.inputTokens !== null && u.outputTokens !== null ? (u.inputTokens * price.input + u.outputTokens * price.output) / 1_000_000 : null);
  const slowest = [...report.scenarios].sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1)).slice(0, 10);
  const { total } = report;
  const head = ['Conversations', 'Reply, median', 'Reply, 95th percentile', 'Model calls', 'Tokens read', 'Tokens written', 'Cost'];
  const cells = (u: Usage) => (
    <>
      <Cell className="tabular-nums">{u.conversations}</Cell>
      {[show('ms', u.p50), show('ms', u.p95), u.modelCalls === null ? NOT_MEASURED : u.modelCalls.toFixed(1), show('tokens', u.inputTokens), show('tokens', u.outputTokens), price ? show('usd', cost(u)) : 'No price'].map((text, i) => (
        <Cell key={i} className="whitespace-nowrap tabular-nums">
          {text}
        </Cell>
      ))}
    </>
  );
  const field = 'w-32 rounded-lg border border-line px-3 py-1.5 text-ink';
  return (
    <div className="space-y-8">
      <form aria-label="Price" onSubmit={(e) => e.preventDefault()} className="card flex flex-wrap items-end gap-3 p-4">
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Dollars per million tokens read
          <input type="number" min={0} step="any" value={input} onChange={(e) => setInput(e.target.value)} className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Dollars per million tokens written
          <input type="number" min={0} step="any" value={output} onChange={(e) => setOutput(e.target.value)} className={field} />
        </label>
        <p className="max-w-md text-sm text-ink-muted">
          {own ? 'The price recorded with this run.' : recorded ? 'Your own price, only on this page.' : 'This run recorded no price. Type one to estimate; it is not saved.'} The grader model is not included.
        </p>
      </form>
      <Section title="By category" note={`Averages per conversation. Times are per reply, over ${total.replies.toLocaleString('en')} replies; tokens over the ${total.recorded} conversations that recorded them.`}>
        <Table label="Time and tokens by category" head={['Category', ...head]}>
          <tr className="font-semibold">
            <Cell>Everything</Cell>
            {cells(total)}
          </tr>
          {report.categories.map((c) => (
            <tr key={c.name}>
              <Cell className="min-w-40">{words(c.name)}</Cell>
              {cells(c)}
            </tr>
          ))}
        </Table>
      </Section>
      <Section
        title="The ten heaviest scenarios"
        action={
          <Select
            label="By"
            value={sort}
            onChange={(v) => setSort(v as Sort)}
            options={[
              { value: 'p95', label: 'Slowest replies' },
              { value: 'inputTokens', label: 'Most tokens read' },
              { value: 'modelCalls', label: 'Most model calls' },
            ]}
          />
        }
      >
        {slowest.length === 0 ? (
          <Empty>This run has no conversation.</Empty>
        ) : (
          <Table label="Heaviest scenarios" head={['Scenario', ...head]}>
            {slowest.map((s) => (
              <tr key={s.name}>
                <Cell className="font-medium">{s.name}</Cell>
                {cells(s)}
              </tr>
            ))}
          </Table>
        )}
      </Section>
    </div>
  );
}
