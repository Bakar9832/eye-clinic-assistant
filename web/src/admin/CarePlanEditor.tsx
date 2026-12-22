import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { api, errorText } from '../api/client';
import type { PatientCarePlan } from '../api/types';
import { useApp } from '../app-context';
import { CarePlanView } from '../components/CarePlanView';
import { CarePlanBadge, CarePlanForm, type Catalogue, type PlanLine } from './CarePlanForm';
import { clinicTime, type CarePlanWord, type ScheduleItem } from './staff-api';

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

/** Writing a new plan, finishing a draft, or correcting a sent one: the form, saved through the API. */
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
  const base = `/staff/appointments/${a.id}/care-plan`;
  const bodyOf = (lines: PlanLine[]) => ({ items: lines.map(({ itemCode, directions }) => ({ itemCode, directions })) });
  const saveDraft = (lines: PlanLine[]) => api(base, { method: 'PUT', body: bodyOf(lines) });

  return (
    <CarePlanForm
      catalogue={catalogue}
      startWith={plan?.items.map(({ itemCode, name, directions }) => ({ itemCode, name, directions }))}
      correcting={correcting}
      preview={(lines) => previewOf(lines, a, clinic!, (plan?.version ?? 1) + (correcting ? 1 : 0), new Date().toISOString())}
      zone={clinic!.timezone}
      onSaveDraft={correcting ? undefined : saveDraft}
      onSend={async (lines) => {
        if (correcting) await api(`${base}/correct`, { method: 'POST', body: bodyOf(lines) });
        else {
          await saveDraft(lines);
          await api(`${base}/send`, { method: 'POST', body: {} });
        }
        onDone();
      }}
      onCancel={onCancel}
    />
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
