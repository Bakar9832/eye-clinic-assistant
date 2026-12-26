// What the staff pages share: loading, the run a page is about, links between pages.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorText } from '../api/client';
import { runName, when } from './format';
import { Empty, Select } from './parts';
import type { Run } from './types';

export const ROOT = '/admin/evaluations';

export const get = <T,>(path: string) => api<T>(`/staff/evaluations/${path}`);
/** Past runs never change, so opening the same page again needs no new request for a while. */
export const cached = { staleTime: 5 * 60_000 };
export const useEvaluations = <T,>(path: string | null) =>
  useQuery({ queryKey: ['evaluations', path], queryFn: () => get<T>(path!), enabled: path !== null, placeholderData: keepPreviousData, ...cached });

/** The newest 100 runs, for the lists to choose from. */
export const useRunChoices = () => useEvaluations<{ runs: Run[] }>('runs?limit=100');

/** Loading, failed, or the page. */
export function Loaded<T>({ query, children }: { query: { data: T | undefined; error: unknown; refetch: () => unknown }; children: (data: T) => ReactNode }) {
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

export function NoRuns() {
  return (
    <Empty>
      No evaluation has been imported yet. Import one on the <Link to={`${ROOT}/runs`} className="text-accent underline">Runs</Link> page.
    </Empty>
  );
}

export const runOptions = (runs: Run[]) => runs.map((r) => ({ value: r.id, label: `${when(r.startedAt)} · ${runName(r)}` }));

/** The run a page is about: from the address, else the newest full one. */
export function useChosenRun() {
  const [params, setParams] = useSearchParams();
  const query = useRunChoices();
  const runs = query.data?.runs ?? [];
  const id = params.get('run') ?? (runs.find((r) => r.fullSuite && r.status === 'COMPLETED') ?? runs[0])?.id ?? null;
  const picker = <Select label="Run" value={id ?? ''} onChange={(run) => setParams({ run }, { replace: true })} options={runOptions(runs)} />;
  return { id, picker, query };
}

export const linkClass = 'font-medium text-accent hover:underline';

export const resultLink = (r: { id: string; scenarioId: string }) => <Link to={`${ROOT}/results/${r.id}`} className={linkClass}>{r.scenarioId}</Link>;
