import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { api, errorText } from '../api/client';
import type { PatientCarePlan } from '../api/types';
import { useApp } from '../app-context';
import { CarePlanView } from '../components/CarePlanView';
import { CARE_PLAN_LABELS, clinicTime, type CarePlanWord, type ScheduleItem } from './staff-api';

/** The same limits as the API (api/src/care-plans/care-plans.service.ts). */
export const MAX_ITEMS = 8;
export const MAX_DIRECTIONS = 300;

interface CareItem {
  code: string;
  name: string;
  kind: string;
  defaultDirections: string;
  active: boolean;
}
interface Catalogue {
  items: CareItem[];
  quickStarts: { key: string; name: string; itemCodes: string[] }[];
}
interface DoctorPlan {
  status: 'DRAFT' | 'SENT';
  version: number;
  firstSentAt: string | null;
  sentAt: string | null;
  firstOpenedAt: string | null;
  locked: boolean;
  items: { position: number; itemCode: string; name: string; directions: string }[];
}
interface DoctorPlanRead {
  hasOutcome: boolean;
  plan: DoctorPlan | null;
  editableUntil: string | null;
  editable: boolean;
}
interface Line {
  itemCode: string;
  name: string;
  directions: string;
}

const BADGE: Record<CarePlanWord, string> = {
  NONE: 'bg-slate-100 text-ink-muted',
  DRAFT: 'bg-warning-soft text-amber-800',
  SENT: 'bg-slate-100 text-ink',
  OPENED: 'bg-success-soft text-success',
};

export function CarePlanBadge({ word, locked = false }: { word: CarePlanWord; locked?: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${BADGE[word]}`}>{CARE_PLAN_LABELS[word]}</span>
      {locked && <span className="rounded-md bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">Link locked</span>}
    </span>
  );
}

/**
 * The doctor's care plan for one exam, on their schedule once the outcome is recorded.
 * The doctor picks every item from the clinic's list and writes or keeps each direction;
 * nothing here suggests an item. The preview is the patient's own view, so what the
 * doctor checks is what the patient gets.
 */
export function CarePlanPanel({ a, day }: { a: ScheduleItem; day: string }) {
  const [open, setOpen] = useState(false);
  const label = a.carePlan === 'NONE' ? 'Add care plan' : a.carePlan === 'DRAFT' ? 'Continue care plan' : 'Care plan';
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setOpen(true)} className="btn-secondary px-3 py-1.5 text-sm">
          {label}
        </button>
        {a.carePlan !== 'NONE' && <CarePlanBadge word={a.carePlan} />}
      </div>
    );
  }
  return <OpenPanel a={a} day={day} onClose={() => setOpen(false)} />;
}

function OpenPanel({ a, day, onClose }: { a: ScheduleItem; day: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const read = useQuery({ queryKey: ['care-plan', a.id], queryFn: () => api<DoctorPlanRead>(`/staff/appointments/${a.id}/care-plan`) });
  const catalogue = useQuery({ queryKey: ['care-items'], queryFn: () => api<Catalogue>('/staff/care-items') });
  const [correcting, setCorrecting] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['care-plan', a.id] });
    void queryClient.invalidateQueries({ queryKey: ['schedule', day] });
  };

  let body;
  if (read.error || catalogue.error) body = <p role="alert" className="text-sm text-red-700">{errorText(read.error ?? catalogue.error)}</p>;
  else if (!read.data || !catalogue.data) body = <p className="text-sm text-ink-muted">Loading the care plan…</p>;
  else if (read.data.plan?.status === 'SENT' && !correcting)
    body = <SentPlan a={a} read={read.data} onCorrect={() => setCorrecting(true)} onChanged={refresh} />;
  else
    body = (
      <PlanEditor
        // A fresh editor for each plan state, so it starts from what was saved.
        key={`${read.data.plan?.status ?? 'NEW'}-${read.data.plan?.version ?? 0}-${correcting}`}
        a={a}
        catalogue={catalogue.data}
        plan={read.data.plan}
        correcting={correcting}
        onDone={() => {
          setCorrecting(false);
          refresh();
        }}
        onCancel={correcting ? () => setCorrecting(false) : undefined}
      />
    );

  return (
    <section aria-label="Care plan" className="space-y-3 rounded-lg border border-accent-line bg-accent-soft p-3 sm:p-4">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Care plan</h3>
        <button type="button" onClick={onClose} className="text-sm text-slate-500">
          Close
        </button>
      </header>
      {body}
    </section>
  );
}

/** A plan already sent: its status, what the patient sees, and what can still be done. */
function SentPlan({ a, read, onCorrect, onChanged }: { a: ScheduleItem; read: DoctorPlanRead; onCorrect: () => void; onChanged: () => void }) {
  const { clinic } = useApp();
  const plan = read.plan!;
  const zone = clinic!.timezone;
  const resend = useMutation({ mutationFn: () => api(`/staff/appointments/${a.id}/care-plan/send`, { method: 'POST', body: {} }), onSuccess: onChanged });
  const word: CarePlanWord = plan.firstOpenedAt ? 'OPENED' : 'SENT';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CarePlanBadge word={word} locked={plan.locked} />
        <span className="text-ink-muted">
          Version {plan.version}, sent {clinicTime(plan.sentAt!, zone, 'd LLL h:mm a')}
          {plan.firstOpenedAt && `, first opened ${clinicTime(plan.firstOpenedAt, zone, 'd LLL h:mm a')}`}
        </span>
      </div>
      {plan.locked && (
        <p className="text-sm text-danger">The link was locked after five wrong dates of birth. "Send again" emails a fresh link and unlocks it.</p>
      )}
      <CarePlanView plan={previewOf(plan.items, a, clinic!, plan.version, plan.sentAt!)} zone={zone} printable={false} />
      <div className="flex flex-wrap gap-2">
        {read.editable ? (
          <button onClick={onCorrect} className="btn-secondary px-3 py-1 text-sm">
            Correct plan
          </button>
        ) : (
          read.editableUntil && (
            <span className="text-sm text-slate-500">Can no longer be corrected: the edit window ended {clinicTime(read.editableUntil, zone, 'd LLL h:mm a')}.</span>
          )
        )}
        <button onClick={() => resend.mutate()} disabled={resend.isPending} className="btn-secondary px-3 py-1 text-sm">
          Send again
        </button>
        <CopyLinkButton appointmentId={a.id} disabled={plan.locked} />
      </div>
      {resend.isSuccess && <p role="status" className="text-sm text-success">Sent again. The patient gets a new email.</p>}
      {resend.error && <p role="alert" className="text-sm text-red-700">{errorText(resend.error)}</p>}
    </div>
  );
}

/** Writing a new plan, finishing a draft, or correcting a sent one. */
function PlanEditor({
  a,
  catalogue,
  plan,
  correcting,
  onDone,
  onCancel,
}: {
  a: ScheduleItem;
  catalogue: Catalogue;
  plan: DoctorPlan | null;
  correcting: boolean;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { clinic } = useApp();
  const [lines, setLines] = useState<Line[]>(() => plan?.items.map(({ itemCode, name, directions }) => ({ itemCode, name, directions })) ?? []);
  const [query, setQuery] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [saved, setSaved] = useState(false);
  /** Items a quick start had no room for. */
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const base = `/staff/appointments/${a.id}/care-plan`;
  const body = { items: lines.map((l) => ({ itemCode: l.itemCode, directions: l.directions.trim() })) };

  const saveDraft = useMutation({ mutationFn: () => api(base, { method: 'PUT', body }), onSuccess: () => setSaved(true) });
  const send = useMutation({
    mutationFn: async () => {
      if (correcting) return api(`${base}/correct`, { method: 'POST', body });
      await api(base, { method: 'PUT', body });
      return api(`${base}/send`, { method: 'POST', body: {} });
    },
    onSuccess: onDone,
  });

  const byCode = new Map(catalogue.items.map((i) => [i.code, i]));
  const chosen = new Set(lines.map((l) => l.itemCode));
  const full = lines.length >= MAX_ITEMS;
  const q = query.trim().toLowerCase();
  const matches = catalogue.items.filter((i) => i.active && (!q || i.name.toLowerCase().includes(q)));
  const ready = lines.length > 0 && lines.every((l) => l.directions.trim().length > 0);
  const busy = saveDraft.isPending || send.isPending;

  const change = (next: Line[]) => {
    setLines(next);
    setSaved(false);
    setLeftOut([]);
  };
  const add = (item: CareItem) => change([...lines, { itemCode: item.code, name: item.name, directions: item.defaultDirections }]);
  const move = (from: number, to: number) => {
    const next = [...lines];
    [next[from], next[to]] = [next[to], next[from]];
    change(next);
  };
  /** Adds only the items not in the plan yet, after what's there: edited directions are never touched. */
  const quickStart = (codes: string[]) => {
    const missing = codes.flatMap((c) => (byCode.has(c) && !chosen.has(c) ? [byCode.get(c)!] : []));
    const fits = missing.slice(0, MAX_ITEMS - lines.length);
    if (fits.length > 0) change([...lines, ...fits.map((i) => ({ itemCode: i.code, name: i.name, directions: i.defaultDirections }))]);
    setLeftOut(missing.slice(fits.length).map((i) => i.name));
  };

  if (previewing) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-ink-muted">This is exactly what the patient will see.</p>
        <CarePlanView plan={previewOf(lines, a, clinic!, (plan?.version ?? 1) + (correcting ? 1 : 0), new Date().toISOString())} zone={clinic!.timezone} printable={false} />
        <div className="flex flex-wrap gap-2">
          <button onClick={() => send.mutate()} disabled={!ready || busy} className="btn-primary px-3 py-1 text-sm">
            {correcting ? 'Send correction to patient' : 'Send to patient'}
          </button>
          <button onClick={() => setPreviewing(false)} className="btn-secondary px-3 py-1 text-sm">
            Back to editing
          </button>
        </div>
        {send.error && <p role="alert" className="text-sm text-red-700">{errorText(send.error)}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {correcting && <p className="text-sm text-ink-muted">A correction is sent as a new version. The old link stops working and the patient gets a new email.</p>}

      <div className="space-y-1">
        <p className="text-sm text-ink-muted">Quick start (adds items to your list, which you can still change)</p>
        <div role="group" aria-label="Quick starts" className="flex flex-wrap gap-1.5">
          {catalogue.quickStarts.map((s) => (
            <button key={s.key} type="button" onClick={() => quickStart(s.itemCodes)} className="btn-secondary px-2.5 py-1 text-sm">
              {s.name}
            </button>
          ))}
        </div>
        {leftOut.length > 0 && (
          <p role="status" className="text-sm text-ink-muted">
            Not added, the plan is full: {leftOut.join(', ')}.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <label className="block text-sm">
          Find an item on the clinic's list
          <input
            aria-label="Find an item"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. drops"
            className="mt-1 block w-full rounded-lg border border-line bg-white px-3 py-1.5"
          />
        </label>
        <ul aria-label="Clinic items" className="max-h-48 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-white text-sm">
          {matches.map((i) => (
            <li key={i.code} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span>{i.name}</span>
              <button type="button" onClick={() => add(i)} disabled={chosen.has(i.code) || full} aria-label={`Add ${i.name}`} className="btn-secondary px-2 py-0.5 text-xs">
                {chosen.has(i.code) ? 'Added' : 'Add'}
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="px-3 py-1.5 text-ink-muted">No item on the list matches.</li>}
        </ul>
        {full && <p className="text-xs text-slate-500">A plan holds at most {MAX_ITEMS} items.</p>}
      </div>

      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-sm text-ink-muted">No items yet. Pick from the list or use a quick start.</p>
      ) : (
        <ol aria-label="Plan items" className="space-y-2">
          {lines.map((l, i) => (
            <li key={l.itemCode} className="space-y-1 rounded-lg border border-line bg-white p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">
                  {i + 1}. {l.name}
                </span>
                <span className="ml-auto flex gap-1">
                  <button type="button" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${l.name} up`} className="btn-secondary px-2 py-0.5 text-xs">
                    ↑
                  </button>
                  <button type="button" onClick={() => move(i, i + 1)} disabled={i === lines.length - 1} aria-label={`Move ${l.name} down`} className="btn-secondary px-2 py-0.5 text-xs">
                    ↓
                  </button>
                  <button type="button" onClick={() => change(lines.filter((_, j) => j !== i))} aria-label={`Remove ${l.name}`} className="btn-secondary px-2 py-0.5 text-xs text-danger">
                    Remove
                  </button>
                </span>
              </div>
              <textarea
                aria-label={`Directions for ${l.name}`}
                maxLength={MAX_DIRECTIONS}
                rows={2}
                value={l.directions}
                onChange={(e) => change(lines.map((x, j) => (j === i ? { ...x, directions: e.target.value } : x)))}
                className="block w-full rounded-lg border border-line px-3 py-1.5 text-sm"
              />
              <span className="text-xs text-slate-500">
                {l.directions.length}/{MAX_DIRECTIONS}
              </span>
            </li>
          ))}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setPreviewing(true)} disabled={!ready} className="btn-primary px-3 py-1 text-sm">
          Preview and send
        </button>
        {!correcting && (
          <button onClick={() => saveDraft.mutate()} disabled={!ready || busy} className="btn-secondary px-3 py-1 text-sm">
            Save draft
          </button>
        )}
        {onCancel && (
          <button type="button" onClick={onCancel} className="text-sm text-slate-500">
            Cancel correction
          </button>
        )}
        {saved && <span role="status" className="text-sm text-success">Draft saved. The patient sees nothing until you send it.</span>}
      </div>
      {!ready && lines.length > 0 && <p className="text-xs text-slate-500">Every item needs directions.</p>}
      {saveDraft.error && <p role="alert" className="text-sm text-red-700">{errorText(saveDraft.error)}</p>}
    </div>
  );
}

/** What the patient will see, built from the lines on screen, in the patient's own view. */
function previewOf(
  lines: { name: string; directions: string }[],
  a: ScheduleItem,
  clinic: { name: string; phone: string; emergencyPhone: string },
  version: number,
  sentAt: string,
): PatientCarePlan {
  return {
    clinic: { name: clinic.name, phone: clinic.phone, emergencyPhone: clinic.emergencyPhone },
    visit: { date: a.start, type: a.type.name },
    doctorName: a.doctor ?? '',
    version,
    sentAt,
    edited: version > 1,
    items: lines.map((l, i) => ({ position: i + 1, name: l.name, directions: l.directions.trim() })),
  };
}

/**
 * The patient's private link, for one who has no email or lost it. Copied to the
 * clipboard; shown in a box to copy by hand if the browser won't allow that. Logged.
 */
export function CopyLinkButton({ appointmentId, disabled = false }: { appointmentId: string; disabled?: boolean }) {
  const { clinic } = useApp();
  const [shown, setShown] = useState<{ url: string; expiresAt: string; copied: boolean } | null>(null);
  const link = useMutation({
    mutationFn: () => api<{ url: string; expiresAt: string }>(`/staff/appointments/${appointmentId}/care-plan/link`, { method: 'POST', body: {} }),
    onSuccess: async ({ url, expiresAt }) => {
      let copied = false;
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        // No clipboard (an old browser, or no permission): the box below lets them copy it.
      }
      setShown({ url, expiresAt, copied });
    },
  });
  const until = shown && clinic ? DateTime.fromISO(shown.expiresAt, { zone: clinic.timezone }).toFormat('d LLL yyyy') : '';

  return (
    <span className="inline-flex flex-col gap-1">
      <button onClick={() => link.mutate()} disabled={disabled || link.isPending} className="btn-secondary w-fit px-3 py-1 text-sm">
        Copy link
      </button>
      {shown && (
        <span role="status" className="text-sm text-ink-muted">
          {shown.copied ? 'Link copied.' : 'Copy this link:'} It works until {until}; the patient is asked for their date of birth.
          {!shown.copied && <input readOnly aria-label="Care plan link" value={shown.url} onFocus={(e) => e.target.select()} className="mt-1 block w-full rounded border border-line bg-white px-2 py-1 font-mono text-xs" />}
        </span>
      )}
      {link.error && <span role="alert" className="text-sm text-red-700">{errorText(link.error)}</span>}
    </span>
  );
}
