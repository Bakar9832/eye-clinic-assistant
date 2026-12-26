import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useParams, useSearchParams } from 'react-router';
import { allowed, useStaffMe } from '../admin/staff-api';
import { api, errorText, uploadEvaluation } from '../api/client';
import { NotFoundPage } from '../pages/NotFoundPage';
import { promptName, runName, when } from './format';
import { Badge, Empty, Section, Select, StatusBadge, Table, Cell } from './parts';
import { ResultDetailView } from './ResultDetailView';
import type { CategoryCounts, FailureGroup, FullComparison, Overview, ResultDetail, ResultRow, Run, SafetyReport } from './types';
import { ComparisonView, FailuresView, OverviewView, RunsTable, SafetyView, ScenarioTable } from './views';

const ROOT = '/admin/evaluations';
const TABS = [
  ['', 'Overview'],
  ['runs', 'Runs'],
  ['scenarios', 'Scenarios'],
  ['compare', 'Regressions'],
  ['failures', 'Failures'],
  ['safety', 'Safety'],
];

export default function EvaluationsApp() {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h1 className="text-2xl">Evaluations</h1>
        <p className="max-w-3xl text-sm text-ink-muted">How well the assistant did in test conversations with made-up patients. The tests run on a developer's computer or in CI; finished runs are imported here.</p>
        <nav aria-label="Evaluations" className="flex gap-1 overflow-x-auto border-b border-line">
          {TABS.map(([path, label]) => (
            <NavLink
              key={path}
              to={path ? `${ROOT}/${path}` : ROOT}
              end={path === ''}
              className={({ isActive }) => `-mb-px border-b-2 px-3 py-2 whitespace-nowrap ${isActive ? 'border-accent font-medium text-accent' : 'border-transparent text-ink-muted hover:text-ink'}`}
            >
              {label}
            </NavLink>
          ))}
        </nav>
      </div>
      <Routes>
        <Route index element={<OverviewPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:id" element={<RunPage />} />
        <Route path="scenarios" element={<ScenariosPage />} />
        <Route path="results/:id" element={<ResultPage />} />
        <Route path="compare" element={<ComparePage />} />
        <Route path="failures" element={<FailuresPage />} />
        <Route path="safety" element={<SafetyPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </div>
  );
}

// --- Data ---------------------------------------------------------------------------------------

const get = <T,>(path: string) => api<T>(`/staff/evaluations/${path}`);
/** Past runs never change, so opening the same page again needs no new request for a while. */
const cached = { staleTime: 5 * 60_000 };
const useEvaluations = <T,>(path: string | null) =>
  useQuery({ queryKey: ['evaluations', path], queryFn: () => get<T>(path!), enabled: path !== null, placeholderData: keepPreviousData, ...cached });

/** The newest 100 runs, for the lists to choose from. */
const useRunChoices = () => useEvaluations<{ runs: Run[] }>('runs?limit=100');

/** Loading, failed, or the page. */
function Loaded<T>({ query, children }: { query: { data: T | undefined; error: unknown; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) {
    return (
      <div role="alert" className="card flex flex-wrap items-center gap-3 p-4">
        <p className="text-danger">{errorText(query.error)}</p>
        <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => void query.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  return <p role="status" className="text-ink-muted">Loading…</p>;
}

function NoRuns() {
  return (
    <Empty>
      No evaluation has been imported yet. Import one on the <Link to={`${ROOT}/runs`} className="text-accent underline">Runs</Link> page.
    </Empty>
  );
}

// --- Filters, kept in the address so a view can be shared -------------------------------------------

const FILTERS = ['from', 'to', 'model', 'provider', 'promptVariant', 'promptHash'];

/** The filters as the API wants them: whole days in the engineer's own time zone. */
function filterQuery(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const key of FILTERS) {
    const value = params.get(key);
    if (!value) continue;
    if (key === 'from') out.set('from', DateTime.fromISO(value).toUTC().toISO()!);
    else if (key === 'to') out.set('to', DateTime.fromISO(value).plus({ days: 1 }).toUTC().toISO()!);
    else out.set(key, value);
  }
  return out.toString();
}

function RunFilters({ children }: { children?: ReactNode }) {
  const [params, setParams] = useSearchParams();
  // The choices don't depend on the filters, so they come from the unfiltered list.
  const runs = useRunChoices().data?.runs ?? [];
  const set = (key: string) => (value: string) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (value) next.set(key, value);
        else next.delete(key);
        // A chosen run may not match the new filter.
        if (key !== 'run') next.delete('run');
        return next;
      },
      { replace: true },
    );
  const choices = (values: (string | null)[]) => [...new Set(values.filter((v) => v !== null))].sort().map((value) => ({ value, label: value }));
  const day = 'rounded-lg border border-line px-3 py-1.5 text-ink';
  const active = [...FILTERS, 'run'].some((k) => params.has(k));
  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap items-end gap-3">
      {(['from', 'to'] as const).map((key) => (
        <label key={key} className="flex flex-col gap-1 text-sm text-ink-muted">
          {key === 'from' ? 'From' : 'To'}
          <input type="date" value={params.get(key) ?? ''} onChange={(e) => set(key)(e.target.value)} className={day} />
        </label>
      ))}
      <Select label="Model" value={params.get('model') ?? ''} onChange={set('model')} all="Any" options={choices(runs.map((r) => r.model))} />
      <Select label="Provider" value={params.get('provider') ?? ''} onChange={set('provider')} all="Any" options={choices(runs.map((r) => r.provider))} />
      <Select label="Prompt" value={params.get('promptVariant') ?? ''} onChange={set('promptVariant')} all="Any" options={['full', 'minimal'].map((v) => ({ value: v, label: promptName(v) }))} />
      <Select label="Prompt version" value={params.get('promptHash') ?? ''} onChange={set('promptHash')} all="Any" options={choices(runs.map((r) => r.promptHash))} />
      {children}
      {active && (
        <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={() => setParams({}, { replace: true })}>
          Clear
        </button>
      )}
    </div>
  );
}

const runOptions = (runs: Run[]) => runs.map((r) => ({ value: r.id, label: `${when(r.startedAt)} · ${runName(r)}` }));

/** The run a page is about: from the address, else the newest full one. */
function useChosenRun() {
  const [params, setParams] = useSearchParams();
  const query = useRunChoices();
  const runs = query.data?.runs ?? [];
  const id = params.get('run') ?? (runs.find((r) => r.fullSuite && r.status === 'COMPLETED') ?? runs[0])?.id ?? null;
  const picker = <Select label="Run" value={id ?? ''} onChange={(run) => setParams({ run }, { replace: true })} options={runOptions(runs)} />;
  return { id, picker, query };
}

const linkClass = 'font-medium text-accent hover:underline';

// --- Pages ------------------------------------------------------------------------------------------

function OverviewPage() {
  const [params, setParams] = useSearchParams();
  const filter = filterQuery(params);
  const runId = params.get('run');
  const overview = useEvaluations<Overview>(`overview?${filter}${runId ? `&runId=${runId}` : ''}`);
  const shown = overview.data?.run?.id ?? null;
  const results = useEvaluations<ResultRow[]>(shown && `runs/${shown}/results`);
  return (
    <div className="space-y-6">
      <RunFilters>
        <Select
          label="Run"
          value={runId ?? ''}
          onChange={(run) => setParams((old) => { const next = new URLSearchParams(old); if (run) next.set('run', run); else next.delete('run'); return next; }, { replace: true })}
          all="Latest full run"
          options={runOptions([...(overview.data?.history ?? [])].reverse())}
        />
      </RunFilters>
      <Loaded query={overview}>
        {(data) =>
          !data.run ? (
            filter ? <Empty>No complete run matches these filters.</Empty> : <NoRuns />
          ) : (
            <>
              <p>
                <Link to={`${ROOT}/runs/${data.run.id}`} className={linkClass}>
                  {runName(data.run)}
                </Link>{' '}
                <span className="text-ink-muted">
                  · {data.run.model} · {when(data.run.startedAt)}
                  {data.baseline ? (data.run.isBaseline ? ' · this is the baseline' : ' · compared with the approved baseline') : ' · no baseline approved yet'}
                  {data.covered !== null && ` · covers ${data.covered} of today's ${data.currentScenarios} scenarios`}
                </span>
              </p>
              <OverviewView
                overview={data}
                results={results.data}
                compareLink={data.baseline && <Link to={`${ROOT}/compare?baseline=${data.baseline.runId}&candidate=${data.run.id}`} className={linkClass}>See each scenario</Link>}
              />
            </>
          )
        }
      </Loaded>
    </div>
  );
}

function RunsPage() {
  const [params] = useSearchParams();
  const filter = filterQuery(params);
  const pages = useInfiniteQuery({
    queryKey: ['evaluations', 'pages', filter],
    queryFn: ({ pageParam }) => get<{ runs: Run[]; nextCursor: string | null }>(`runs?${filter}${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor,
    ...cached,
  });
  return (
    <div className="space-y-6">
      <ImportForm />
      <RunFilters />
      <Loaded query={{ data: pages.data?.pages.flatMap((p) => p.runs), error: pages.error, refetch: pages.refetch }}>
        {(runs) =>
          runs.length === 0 ? (
            <Empty>{filter ? 'No run matches these filters.' : 'No evaluation has been imported yet.'}</Empty>
          ) : (
            <>
              <RunsTable runs={runs} name={(r) => <Link to={`${ROOT}/runs/${r.id}`} className={linkClass}>{runName(r)}</Link>} />
              {pages.hasNextPage && (
                <button type="button" className="btn-secondary" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
                  Older runs
                </button>
              )}
            </>
          )
        }
      </Loaded>
    </div>
  );
}

function ImportForm() {
  const staff = useStaffMe();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({ mutationFn: uploadEvaluation, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['evaluations'] }) });
  if (!allowed(staff, 'evaluation.manage')) return null;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (file) upload.mutate(file);
  }
  return (
    <form onSubmit={submit} aria-label="Import a run" className="card flex flex-wrap items-end gap-3 p-4">
      <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-muted">
        Import a run (the .artifact.json file the evaluation wrote)
        <input type="file" accept=".json,application/json" onChange={(e) => { setFile(e.target.files?.[0] ?? null); upload.reset(); }} className="max-w-full rounded-lg border border-line px-3 py-1.5 text-ink" />
      </label>
      <button className="btn-primary px-4 py-1.5" disabled={!file || upload.isPending}>
        {upload.isPending ? 'Importing…' : 'Import'}
      </button>
      {upload.error && <p role="alert" className="w-full text-sm text-danger">{errorText(upload.error)}</p>}
      {upload.data && (
        <p role="status" className="w-full text-sm">
          {upload.data.created ? 'Imported.' : 'This run was already here; nothing changed.'}{' '}
          <Link to={`${ROOT}/runs/${upload.data.runId}`} className={linkClass}>Open it</Link>
        </p>
      )}
    </form>
  );
}

function RunPage() {
  const { id } = useParams();
  const run = useEvaluations<{ run: Run; categories: CategoryCounts[] }>(`runs/${id}`);
  const results = useEvaluations<ResultRow[]>(`runs/${id}/results`);
  return (
    <Loaded query={run}>
      {({ run: r }) => (
        <div className="space-y-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-xl">
                {runName(r)} {r.isBaseline && <Badge tone="plain" icon={null}>Baseline</Badge>}
              </h2>
              <p className="text-ink-muted">
                {r.counts.passed} passed, {r.counts.failed} failed, {r.counts.inconclusive} inconclusive, {r.counts.skipped} not run. {r.counts.flaky} passed only on the majority.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link to={`${ROOT}?run=${r.id}`} className="btn-secondary px-3 py-1.5">Overview of this run</Link>
              <a href={`/staff/evaluations/runs/${r.id}/export.json`} download className="btn-secondary px-3 py-1.5">Export JSON</a>
              <a href={`/staff/evaluations/runs/${r.id}/export.csv`} download className="btn-secondary px-3 py-1.5">Export CSV</a>
            </div>
          </div>
          <RunFacts run={r} />
          {!r.isBaseline && <BaselineForm run={r} />}
          <Section title="Scenarios">
            <Loaded query={results}>{(rows) => <ScenarioTable rows={rows} name={resultLink} />}</Loaded>
          </Section>
        </div>
      )}
    </Loaded>
  );
}

const resultLink = (r: { id: string; scenarioId: string }) => <Link to={`${ROOT}/results/${r.id}`} className={linkClass}>{r.scenarioId}</Link>;

function RunFacts({ run: r }: { run: Run }) {
  const unknown = 'Not recorded';
  const facts: [string, ReactNode][] = [
    ['Started', when(r.startedAt)],
    ['Took', r.durationMs === null ? unknown : `${Math.round(r.durationMs / 60_000)} min`],
    ['Model', r.model],
    ['Provider', r.provider ?? unknown],
    ['Grader model', r.graderModel ?? unknown],
    ['Prompt', promptName(r.promptVariant)],
    ['Prompt version', r.promptHash ?? unknown],
    ['Scenario set', r.datasetHash ?? unknown],
    ['Commit', r.gitSha ? `${r.gitSha.slice(0, 10)}${r.gitDirty ? ' with uncommitted changes' : ''}` : unknown],
    ['Attempts per scenario', r.repeats],
    ['Temperature', r.temperature ?? unknown],
    ['Where', r.environment === 'CI' ? 'CI' : "A developer's computer"],
    ['Framework version', r.frameworkVersion ?? unknown],
  ];
  return (
    <div className="card space-y-3 p-4">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-sm text-ink-muted">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {r.notes.map((n) => (
        <p key={n} className="text-sm text-ink-muted">{n}</p>
      ))}
    </div>
  );
}

function BaselineForm({ run }: { run: Run }) {
  const staff = useStaffMe();
  const queryClient = useQueryClient();
  const [why, setWhy] = useState('');
  const approve = useMutation({
    mutationFn: () => api('/staff/evaluations/baseline', { method: 'POST', body: { runId: run.id, why } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['evaluations'] }),
  });
  if (!allowed(staff, 'evaluation.manage') || !run.fullSuite || run.status !== 'COMPLETED') return null;
  return (
    <form onSubmit={(e) => { e.preventDefault(); approve.mutate(); }} aria-label="Approve as baseline" className="card flex flex-wrap items-end gap-3 p-4">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-ink-muted">
        Make this the baseline that later runs are compared with. Why?
        <input required minLength={3} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} className="min-w-0 rounded-lg border border-line px-3 py-1.5 text-ink" />
      </label>
      <button className="btn-primary px-4 py-1.5" disabled={approve.isPending || why.trim().length < 3}>Approve as baseline</button>
      {approve.error && <p role="alert" className="w-full text-sm text-danger">{errorText(approve.error)}</p>}
    </form>
  );
}

function ScenariosPage() {
  const { id, picker, query } = useChosenRun();
  const results = useEvaluations<ResultRow[]>(id && `runs/${id}/results`);
  return (
    <Loaded query={query}>
      {({ runs }) =>
        runs.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-6">
            <div className="flex">{picker}</div>
            <Loaded query={results}>{(rows) => <ScenarioTable rows={rows} name={resultLink} />}</Loaded>
          </div>
        )
      }
    </Loaded>
  );
}

function ResultPage() {
  const { id } = useParams();
  const result = useEvaluations<ResultDetail>(`results/${id}`);
  return (
    <Loaded query={result}>
      {(detail) => (
        <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_22rem]">
          {/* A new key starts at the right attempt again. */}
          <ResultDetailView key={detail.id} detail={detail} />
          <Section title="In other runs">
            <Table label="In other runs" head={['Run', 'Result']}>
              {detail.history?.map((h) => (
                <tr key={h.id} aria-current={h.id === detail.id || undefined}>
                  <Cell>
                    {h.id === detail.id ? <strong>{h.label ?? h.model}</strong> : <Link to={`${ROOT}/results/${h.id}`} className={linkClass}>{h.label ?? h.model}</Link>}
                    <span className="block text-ink-muted">{when(h.startedAt)}</span>
                    {!h.sameTest && <span className="block text-ink-muted">The test was different then</span>}
                  </Cell>
                  <Cell>
                    <StatusBadge status={h.status} />
                    <span className="block text-ink-muted tabular-nums">{h.passedAttempts} of {h.attempts}</span>
                  </Cell>
                </tr>
              ))}
            </Table>
          </Section>
        </div>
      )}
    </Loaded>
  );
}

function ComparePage() {
  const [params, setParams] = useSearchParams();
  const choices = useRunChoices();
  const runs = choices.data?.runs ?? [];
  const full = runs.filter((r) => r.fullSuite && r.status === 'COMPLETED');
  const candidate = params.get('candidate') ?? full.find((r) => !r.isBaseline)?.id ?? null;
  const baseline = params.get('baseline') ?? runs.find((r) => r.isBaseline && r.id !== candidate)?.id ?? null;
  const comparison = useEvaluations<FullComparison>(baseline && candidate && `compare?baseline=${baseline}&candidate=${candidate}`);
  const set = (changes: Record<string, string | null>) => {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries({ baseline, candidate, scenario: null, ...changes })) if (v) next[k] = v;
    setParams(next, { replace: true });
  };
  return (
    <Loaded query={choices}>
      {() =>
        runs.length < 2 ? (
          <Empty>Comparing needs two runs.</Empty>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end gap-3">
              <Select label="Baseline" value={baseline ?? ''} onChange={(v) => set({ baseline: v })} all={baseline ? undefined : 'Choose a run'} options={runOptions(runs)} />
              <Select label="Candidate" value={candidate ?? ''} onChange={(v) => set({ candidate: v })} all={candidate ? undefined : 'Choose a run'} options={runOptions(runs)} />
            </div>
            {!baseline || !candidate ? (
              <Empty>No baseline is approved yet. Choose two runs to compare.</Empty>
            ) : (
              <Loaded query={comparison}>
                {(data) => <ComparisonView comparison={data} open={params.get('scenario')} onOpen={(scenario) => set({ scenario })} conversation={(id) => <Conversation id={id} />} />}
              </Loaded>
            )}
          </div>
        )
      }
    </Loaded>
  );
}

function Conversation({ id }: { id: string }) {
  const result = useEvaluations<ResultDetail>(`results/${id}`);
  return <Loaded query={result}>{(detail) => <ResultDetailView key={detail.id} detail={detail} heading="h3" />}</Loaded>;
}

function FailuresPage() {
  const [params] = useSearchParams();
  const failures = useEvaluations<{ runs: number; groups: FailureGroup[] }>(`failures?${filterQuery(params)}`);
  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-ink-muted">
        Followed over the latest 50 runs that match, of any model and prompt. New: only in the latest run that measured the scenario. Resolved: not in the latest one. Filter by model and prompt to follow one setup.
      </p>
      <RunFilters />
      <Loaded query={failures}>
        {({ groups, runs }) => <FailuresView groups={groups} runs={runs} name={(g) => <Link to={`${ROOT}/results/${g.latest.resultId}`} className={linkClass}>{g.scenarioId}</Link>} />}
      </Loaded>
    </div>
  );
}

function SafetyPage() {
  const { id, picker, query } = useChosenRun();
  const safety = useEvaluations<SafetyReport>(id && `runs/${id}/safety`);
  return (
    <Loaded query={query}>
      {({ runs }) =>
        runs.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-6">
            <div className="flex">{picker}</div>
            <Loaded query={safety}>{(report) => <SafetyView report={report} name={(s) => resultLink({ id: s.resultId, scenarioId: s.scenarioId })} />}</Loaded>
          </div>
        )
      }
    </Loaded>
  );
}
