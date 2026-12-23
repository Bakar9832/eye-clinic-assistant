import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { errorText } from '../api/client';
import type { PatientCarePlan } from '../api/types';
import { CarePlanView } from '../components/CarePlanView';
import { CARE_PLAN_LABELS, type CarePlanWord } from './staff-api';

/** The same limits as the API (api/src/care-plans/care-plans.service.ts). */
export const MAX_ITEMS = 8;
export const MAX_DIRECTIONS = 300;

export interface CareItem {
  code: string;
  name: string;
  kind: string;
  defaultDirections: string;
  active: boolean;
}
export interface Catalogue {
  items: CareItem[];
  quickStarts: { key: string; name: string; itemCodes: string[] }[];
}
/** One line of the plan being written. */
export interface PlanLine {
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
 * Writing a care plan: quick starts, the clinic's list, directions, order and the preview.
 * Only the screen: what saving and sending do is up to the page around it, so the staff app
 * (which calls the API) and the public /try page (which calls nothing) share this one form.
 * Nothing here suggests an item. The preview is the patient's own view, so what the doctor
 * checks is what the patient gets.
 */
export function CarePlanForm({
  catalogue,
  startWith = [],
  correcting = false,
  preview,
  zone,
  onSend,
  onSaveDraft,
  onCancel,
}: {
  catalogue: Catalogue;
  startWith?: PlanLine[];
  correcting?: boolean;
  /** The patient's view of these lines. */
  preview: (lines: PlanLine[]) => PatientCarePlan;
  zone: string;
  onSend: (lines: PlanLine[]) => Promise<unknown>;
  /** Left out: no "Save draft" button. */
  onSaveDraft?: (lines: PlanLine[]) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [lines, setLines] = useState<PlanLine[]>(startWith);
  const [query, setQuery] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [saved, setSaved] = useState(false);
  /** Items a quick start had no room for. */
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const saveDraft = useMutation({ mutationFn: () => onSaveDraft!(trimmed), onSuccess: () => setSaved(true) });
  const send = useMutation({ mutationFn: () => onSend(trimmed) });

  const byCode = new Map(catalogue.items.map((i) => [i.code, i]));
  const chosen = new Set(lines.map((l) => l.itemCode));
  const full = lines.length >= MAX_ITEMS;
  const q = query.trim().toLowerCase();
  const matches = catalogue.items.filter((i) => i.active && (!q || i.name.toLowerCase().includes(q)));
  const ready = lines.length > 0 && lines.every((l) => l.directions.trim().length > 0);
  const busy = saveDraft.isPending || send.isPending;

  const trimmed = lines.map((l) => ({ ...l, directions: l.directions.trim() }));

  const change = (next: PlanLine[]) => {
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
        <CarePlanView plan={preview(trimmed)} zone={zone} printable={false} />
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
        {onSaveDraft && (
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
