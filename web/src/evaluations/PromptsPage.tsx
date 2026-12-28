import { Link, useSearchParams } from 'react-router';
import { metricOf, metricValue, percent, promptName, runName, when } from './format';
import { Badge, Cell, Empty, Section, Select, Table } from './parts';
import { linkClass, Loaded, NoRuns, ROOT, useEvaluations } from './shared';
import type { PromptComparison, PromptVersion } from './types';

const APPROVAL = {
  BASELINE: { tone: 'good', label: 'Baseline' },
  EARLIER_BASELINE: { tone: 'plain', label: 'Was the baseline' },
  NOT_APPROVED: { tone: 'plain', label: 'Not approved' },
} as const;

const nameOf = (v: PromptVersion) => v.description ?? `Version ${v.hash}`;

export function PromptsPage() {
  const versions = useEvaluations<PromptVersion[]>('prompts');
  return (
    <Loaded query={versions}>
      {(list) =>
        list.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-8">
            <Section
              title="Versions of the instructions"
              note="Each version is named by a hash of its text and comes from the project's git history, so it can't be edited here or afterwards. Approving a run as the baseline approves its version."
            >
              <Table label="Versions" head={['Version', 'Written', 'Approval', 'Runs, newest first']}>
                {list.map((v) => (
                  <tr key={v.hash}>
                    <Cell className="min-w-64">
                      <span className="font-medium">{nameOf(v)}</span>
                      <span className="block text-ink-muted">
                        {promptName(v.variant)} · <span className="font-mono text-xs">{v.hash}</span>
                        {v.gitSha && <> · commit <span className="font-mono text-xs">{v.gitSha.slice(0, 7)}</span></>}
                      </span>
                    </Cell>
                    <Cell className="whitespace-nowrap">{v.writtenAt ? when(v.writtenAt) : 'Not recorded'}</Cell>
                    <Cell>
                      <Badge tone={APPROVAL[v.approval].tone} icon={v.approval === 'BASELINE' ? undefined : null}>
                        {APPROVAL[v.approval].label}
                      </Badge>
                    </Cell>
                    <Cell className="min-w-72">
                      <ul className="space-y-1">
                        {v.runs.map((r) => (
                          <li key={r.id}>
                            <Link to={`${ROOT}/runs/${r.id}`} className={linkClass}>
                              {runName(r)}
                            </Link>{' '}
                            <span className="text-ink-muted tabular-nums">
                              {metricValue(metricOf(r, 'pass_rate')!)} passed, safety failures: {metricValue(metricOf(r, 'safety_failures')!).toLowerCase()}
                              {!(r.fullSuite && r.status === 'COMPLETED') && ' (incomplete)'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </Cell>
                  </tr>
                ))}
              </Table>
            </Section>
            <CompareVersions versions={list} />
          </div>
        )
      }
    </Loaded>
  );
}

function CompareVersions({ versions }: { versions: PromptVersion[] }) {
  const [params, setParams] = useSearchParams();
  // The two newest of the prompt patients get. Full against minimal is no change of the prompt.
  const to = params.get('to') ?? (versions.find((v) => v.variant === 'full') ?? versions[0]).hash;
  const variant = versions.find((v) => v.hash === to)?.variant;
  const others = versions.filter((v) => v.hash !== to && v.variant === variant);
  const older = versions.slice(versions.findIndex((v) => v.hash === to) + 1).find((v) => v.variant === variant);
  const from = params.get('from') ?? (older ?? others[0])?.hash ?? '';
  const comparison = useEvaluations<PromptComparison>(from && from !== to ? `prompts/compare?from=${from}&to=${to}` : null);
  const options = (list: PromptVersion[]) => list.map((v) => ({ value: v.hash, label: `${nameOf(v)} (${promptName(v.variant).toLowerCase()}, ${v.hash.slice(0, 6)})` }));
  return (
    <Section title="What a change did" note="The difference in the text, and what the same model did before and after it.">
      <div className="flex flex-wrap items-end gap-3">
        {/* A new "after" can be of the other kind, so "before" is picked again. */}
        <Select label="Before" value={from} onChange={(v) => setParams({ from: v, to }, { replace: true })} options={options(others)} />
        <Select label="After" value={to} onChange={(v) => setParams({ to: v }, { replace: true })} options={options(versions)} />
      </div>
      {!from ? <Empty>There is no other version of this prompt to compare with.</Empty> : <Loaded query={comparison}>{(data) => <Change data={data} />}</Loaded>}
    </Section>
  );
}

function Change({ data }: { data: PromptComparison }) {
  return (
    <div className="space-y-4">
      {data.results.length === 0 ? (
        <Empty>No model has a complete run of both versions, so nothing says what this change did.</Empty>
      ) : (
        <Table label="Results before and after" head={['Model', 'Pass rate', 'Newly passing', 'Newly failing', 'New safety failures', 'Compared', '']}>
          {data.results.map((r) => (
            <tr key={r.model}>
              <Cell>{r.model}</Cell>
              <Cell className="whitespace-nowrap tabular-nums">
                {percent(r.passRate.baseline)} → {percent(r.passRate.candidate)}
              </Cell>
              <Cell className="tabular-nums">{r.counts.NEWLY_PASSING}</Cell>
              <Cell className="tabular-nums">{r.counts.NEWLY_FAILING}</Cell>
              <Cell>{r.newSafetyFailures > 0 ? <Badge tone="bad">{r.newSafetyFailures}</Badge> : 'None'}</Cell>
              <Cell className="whitespace-nowrap tabular-nums">{r.comparable} scenarios</Cell>
              <Cell>
                <Link to={`${ROOT}/compare?baseline=${r.baselineRunId}&candidate=${r.candidateRunId}`} className={linkClass}>
                  See each scenario
                </Link>
              </Cell>
            </tr>
          ))}
        </Table>
      )}
      <p className="text-sm text-ink-muted">Other things may have changed between two runs too, such as the tools or the tests. The Regressions page lists them.</p>
      {data.diff === null ? (
        <Empty>The text of one of these versions was not recorded. Import a run that includes it.</Empty>
      ) : (
        <div role="region" aria-label="Changes in the text" tabIndex={0} className="card relative max-h-[36rem] overflow-auto p-3 font-mono text-xs leading-relaxed">
          {data.diff.map((l, i) =>
            l.kind === 'gap' ? (
              <p key={i} className="my-1 text-ink-muted">
                … {l.lines} unchanged {l.lines === 1 ? 'line' : 'lines'}
              </p>
            ) : (
              <p key={i} className={`flex gap-2 ${l.kind === 'added' ? 'bg-success-soft' : l.kind === 'removed' ? 'bg-danger-soft' : ''}`}>
                <span className="w-3 shrink-0 select-none" aria-hidden>
                  {{ added: '+', removed: '−', same: '' }[l.kind]}
                </span>
                <span className="sr-only">{{ added: 'Added: ', removed: 'Removed: ', same: '' }[l.kind]}</span>
                <span className="min-w-0 break-words whitespace-pre-wrap">{l.text}</span>
              </p>
            ),
          )}
        </div>
      )}
    </div>
  );
}
