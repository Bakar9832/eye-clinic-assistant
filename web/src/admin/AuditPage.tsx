import { useInfiniteQuery } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorText } from '../api/client';
import { useApp } from '../app-context';
import { clinicTime } from './staff-api';

export interface AuditEntry {
  id: string;
  at: string;
  actor: { type: string; id: string | null; role: string | null; name: string | null };
  /** Null on entries written before sources were recorded (the log is never back-filled). */
  source: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  details: unknown;
  ip: string | null;
}

/** The filters, as the URL holds them, so a filtered view can be linked (from a patient's page). */
const FILTERS = ['action', 'actorRole', 'source', 'from', 'to', 'patientId', 'entityId'] as const;
type Filters = Partial<Record<(typeof FILTERS)[number], string>>;

/** Suggestions for the action filter; any action name can be typed. */
const ACTIONS = [
  'APPOINTMENT_BOOKED', 'APPOINTMENT_RESCHEDULED', 'APPOINTMENT_CANCELLED', 'APPOINTMENT_MERGED', 'DOCTOR_CHANGED',
  'APPOINTMENT_CONFIRMED', 'APPOINTMENT_CHECKED_IN', 'APPOINTMENT_CHECKED_OUT', 'APPOINTMENT_NO_SHOW',
  'OUTCOME_RECORDED', 'OUTCOME_CORRECTED', 'OUTCOME_VIEWED', 'RESULTS_VIEWED', 'PATIENT_CREATED', 'PATIENT_VIEWED',
  'PATIENTS_SEARCHED', 'HANDOFF_CREATED', 'HANDOFF_CLOSED', 'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'SETTINGS_UPDATED',
  'STAFF_USER_CREATED', 'STAFF_USER_UPDATED', 'STAFF_SETUP_CODE_SENT', 'STAFF_PASSWORD_SET', 'AUDIT_LOG_VIEWED',
];

/**
 * Who did what, when, from where and why. Read-only: the log can't be changed, here or in
 * the database. Reading it is itself logged.
 */
export function AuditPage() {
  const { clinic } = useApp();
  const [params, setParams] = useSearchParams();
  const filters: Filters = Object.fromEntries(FILTERS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])));
  const [draft, setDraft] = useState<Filters>(filters);
  const zone = clinic?.timezone ?? 'UTC';

  const log = useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams(Object.entries(toQuery(filters, zone)));
      if (pageParam) q.set('cursor', pageParam);
      return api<{ entries: AuditEntry[]; nextCursor: string | null }>(`/staff/audit?${q}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });

  function apply(e: FormEvent) {
    e.preventDefault();
    setParams(Object.fromEntries(Object.entries(draft).filter(([, v]) => v?.trim())) as Record<string, string>);
  }
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  const field = 'rounded-lg border border-line bg-white px-2 py-1';
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl">Audit log</h1>
      <form onSubmit={apply} aria-label="Filters" className="card flex flex-wrap items-end gap-2 p-4 text-sm">
        <label className="flex flex-col">
          Action
          <input aria-label="Action" list="audit-actions" value={draft.action ?? ''} onChange={set('action')} className={`${field} w-56 font-mono text-xs`} />
          <datalist id="audit-actions">
            {ACTIONS.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </label>
        <label className="flex flex-col">
          Role
          <select aria-label="Role" value={draft.actorRole ?? ''} onChange={set('actorRole')} className={field}>
            <option value="">Any</option>
            {['PATIENT', 'STAFF', 'DOCTOR', 'ADMIN', 'ENGINEER'].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          Source
          <select aria-label="Source" value={draft.source ?? ''} onChange={set('source')} className={field}>
            <option value="">Any</option>
            {['WEB', 'AGENT', 'STAFF', 'SYSTEM'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          From (clinic day)
          <input type="date" aria-label="From" value={draft.from ?? ''} onChange={set('from')} className={field} />
        </label>
        <label className="flex flex-col">
          To (clinic day)
          <input type="date" aria-label="To" value={draft.to ?? ''} onChange={set('to')} className={field} />
        </label>
        <label className="flex flex-col">
          Patient ID
          <input aria-label="Patient ID" value={draft.patientId ?? ''} onChange={set('patientId')} className={`${field} w-72 font-mono text-xs`} />
        </label>
        <label className="flex flex-col">
          Record ID
          <input aria-label="Record ID" value={draft.entityId ?? ''} onChange={set('entityId')} className={`${field} w-72 font-mono text-xs`} />
        </label>
        <button className="btn-primary px-3 py-1">Apply</button>
        <button type="button" onClick={() => (setDraft({}), setParams({}))} className="text-slate-500">
          Clear
        </button>
      </form>

      {log.error && <p role="alert" className="text-sm text-red-700">{errorText(log.error)}</p>}
      {log.data && entries.length === 0 && <p className="text-ink-muted">No entries match.</p>}
      {entries.length > 0 && (
        <table className="card w-full text-left text-sm">
          <thead className="text-ink-muted">
            <tr>
              <th className="p-2 font-normal">When (clinic time)</th>
              <th className="p-2 font-normal">Who</th>
              <th className="p-2 font-normal">Source</th>
              <th className="p-2 font-normal">Action</th>
              <th className="p-2 font-normal">Record</th>
              <th className="p-2 font-normal">Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {entries.map((e) => (
              <AuditRow key={e.id} e={e} zone={zone} />
            ))}
          </tbody>
        </table>
      )}
      {log.hasNextPage && (
        <button onClick={() => log.fetchNextPage()} disabled={log.isFetchingNextPage} className="btn-secondary px-3 py-1 text-sm">
          Load more
        </button>
      )}
    </div>
  );
}

function AuditRow({ e, zone }: { e: AuditEntry; zone: string }) {
  const [open, setOpen] = useState(false);
  const hasChange = e.before != null || e.after != null || e.details != null;
  return (
    <>
      <tr>
        <td className="p-2 tabular-nums whitespace-nowrap">{clinicTime(e.at, zone, 'd LLL yyyy, HH:mm:ss')}</td>
        <td className="p-2">
          {e.actor.name ?? (e.actor.type === 'SYSTEM' ? 'System' : e.actor.type === 'ANONYMOUS' ? 'Guest' : '—')}
          {e.actor.role && <span className="text-ink-muted"> · {e.actor.role.toLowerCase()}</span>}
        </td>
        <td className="p-2">{e.source?.toLowerCase() ?? '—'}</td>
        <td className="p-2 font-mono text-xs">{e.action}</td>
        <td className="p-2 text-xs">
          {e.entityType}
          {e.entityId && <span className="block font-mono text-ink-muted">{e.entityId.slice(0, 8)}</span>}
        </td>
        <td className="p-2">
          {e.reason ?? ''}
          {hasChange && (
            <button onClick={() => setOpen(!open)} aria-expanded={open} className="ml-2 text-xs text-accent underline">
              {open ? 'Hide' : 'Details'}
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="bg-slate-50 p-2">
            <div className="grid gap-2 text-xs sm:grid-cols-3">
              {(['before', 'after', 'details'] as const).map((k) =>
                e[k] == null ? null : (
                  <div key={k}>
                    <p className="font-medium">{k}</p>
                    <pre className="overflow-x-auto whitespace-pre-wrap">{JSON.stringify(e[k], null, 2)}</pre>
                  </div>
                ),
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** Days are clinic days: "to" includes the whole day, so it's the next midnight, exclusive. */
function toQuery(f: Filters, zone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) {
    if (!v) continue;
    if (k === 'from') out.from = clinicMidnight(v, zone, 0);
    else if (k === 'to') out.to = clinicMidnight(v, zone, 1);
    else out[k] = v;
  }
  return out;
}

const clinicMidnight = (day: string, zone: string, plusDays: number) => DateTime.fromISO(day, { zone }).plus({ days: plusDays }).toUTC().toISO()!;
