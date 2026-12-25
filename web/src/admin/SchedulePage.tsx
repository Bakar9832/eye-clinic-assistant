import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, errorText } from '../api/client';
import type { AppointmentStatus, Availability } from '../api/types';
import { useApp } from '../app-context';
import { CarePlanPanel } from './CarePlanEditor';
import { CarePlanBadge } from './CarePlanForm';
import { todayIn } from '../time/zones';
import { allowed, clinicTime, isOpen, MIN_REASON, OUTCOME_CODES, OUTCOME_LABELS, useStaffMe, type OutcomeCode, type OutcomeView, type ScheduleItem } from './staff-api';

const NOTE_LIMIT = 500;

/** How each status is shown. */
export const STATUS_STYLE: Record<AppointmentStatus, string> = {
  BOOKED: 'bg-accent-soft text-accent',
  CONFIRMED: 'bg-emerald-50 text-emerald-700',
  CHECKED_IN: 'bg-amber-50 text-amber-800',
  COMPLETED: 'bg-slate-100 text-ink',
  CANCELLED: 'bg-slate-100 text-ink-muted',
  NO_SHOW: 'bg-slate-100 text-ink-muted',
};
/**
 * From 1400px, where the columns fit beside the sidebar: every visit is one line in the same columns, its buttons at the right end,
 * and anything opened takes the full width below. Smaller screens stack, as before.
 */
const ROW = 'min-[1400px]:grid min-[1400px]:grid-cols-[minmax(0,1fr)_22rem] min-[1400px]:items-center min-[1400px]:gap-x-4 min-[1400px]:gap-y-2 min-[1400px]:space-y-0';
const CELLS = 'min-[1400px]:grid min-[1400px]:grid-cols-[5.25rem_minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,1fr)_6rem_7.5rem_6rem] min-[1400px]:gap-x-3';
const BUTTONS = 'min-[1400px]:col-start-2 min-[1400px]:justify-end';
const BELOW = 'min-[1400px]:order-1 min-[1400px]:col-span-full';

export const statusWord = (s: AppointmentStatus) => s.toLowerCase().replace('_', ' ');

/**
 * The clinic's day, in clinic time, with the front desk's quick actions on each visit.
 * A button shows only when the staff member's permissions (from the API's map) and the
 * visit's status allow it; the API checks both again. Doctors record outcomes from here.
 */
export function SchedulePage() {
  const { clinic } = useApp();
  const staff = useStaffMe();
  const [day, setDay] = useState(() => (clinic ? todayIn(clinic.timezone) : DateTime.now().toISODate()!));
  const schedule = useQuery({
    queryKey: ['schedule', day],
    queryFn: () => api<{ appointments: ScheduleItem[] }>(`/staff/schedule?day=${day}`),
  });

  if (!clinic) return null;
  const today = todayIn(clinic.timezone);
  const appointments = schedule.data?.appointments ?? [];
  const shift = (days: number) => setDay(DateTime.fromISO(day).plus({ days }).toISODate()!);
  const counts = (['BOOKED', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW', 'CANCELLED'] as AppointmentStatus[])
    .map((s) => [s, appointments.filter((a) => a.status === s).length] as const)
    .filter(([, n]) => n > 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-2xl">Schedule</h1>
        {/* One group that never splits, so the arrows stay on either side of the date. */}
        <div className="flex items-center gap-2">
          <button onClick={() => shift(-1)} aria-label="Previous day" className="btn-secondary px-2.5 py-1">‹</button>
          <input type="date" aria-label="Day" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="min-w-0 rounded-lg border border-line bg-white px-3 py-1.5" />
          <button onClick={() => shift(1)} aria-label="Next day" className="btn-secondary px-2.5 py-1">›</button>
        </div>
        {day !== today && (
          <button onClick={() => setDay(today)} className="text-sm text-accent underline">
            Back to today
          </button>
        )}
        <span className="w-full text-sm text-slate-500 sm:ml-auto sm:w-auto">Times in clinic time ({clinic.timezone})</span>
      </div>

      {counts.length > 0 && (
        <p aria-label="Day summary" className="flex flex-wrap gap-2 text-sm">
          {counts.map(([s, n]) => (
            <span key={s} className={`rounded-md px-2 py-0.5 ${STATUS_STYLE[s]}`}>
              {n} {statusWord(s)}
            </span>
          ))}
        </p>
      )}

      {schedule.data && appointments.length === 0 && (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-ink-muted">No appointments on this day.</p>
      )}
      {appointments.length > 0 && (
        <div className="card">
          <div aria-hidden className={`hidden border-b border-line px-4 py-2 text-xs font-medium text-ink-muted ${ROW}`}>
            <div className={CELLS}>
              {['Time', 'Patient', 'Visit', 'Doctor', 'Status', 'Care plan', 'Reference'].map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
          </div>
          <ul className="divide-y divide-line">
            {appointments.map((a) => {
              const canRecord = allowed(staff, 'outcome.record') && a.examinedByMe && a.status === 'CHECKED_IN';
              const canCorrect = allowed(staff, 'outcome.record') && a.examinedByMe && a.hasOutcome;
              // Only the doctor who did the exam, and only after its outcome is recorded.
              const canPlan = allowed(staff, 'careplan.write') && a.examinedByMe && a.hasOutcome;
              const name = a.patient.fullName ?? '(no name yet)';
              return (
                <li key={a.id} className={`space-y-2 px-4 py-3 ${ROW}`} aria-label={`${clinicTime(a.start, clinic.timezone)} ${a.patient.fullName ?? ''}`}>
                  <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 ${CELLS}`}>
                    <span className="w-20 min-[1400px]:w-auto font-medium tabular-nums">{clinicTime(a.start, clinic.timezone)}</span>
                    {allowed(staff, 'patient.view_profile') ? (
                      <Link to={`/admin/patients/${a.patient.id}`} className="font-medium hover:underline">
                        {name}
                      </Link>
                    ) : (
                      <span className="font-medium">{name}</span>
                    )}
                    <span className="text-sm text-slate-600">{a.type.name}</span>
                    <span className="text-sm text-slate-600 max-[1400px]:empty:hidden">{a.doctor}</span>
                    {/* On wide screens the notes about a visit stay in its status column. */}
                    <div className="contents min-[1400px]:flex min-[1400px]:flex-wrap min-[1400px]:gap-1">
                      <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[a.status]}`}>{statusWord(a.status)}</span>
                      {a.mergedIntoId && <span className="text-xs text-ink-muted">merged into another visit</span>}
                      {a.attentionReason && (
                        <span title={a.attentionReason} className="rounded-md border border-red-200 bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">
                          Attention needed
                        </span>
                      )}
                    </div>
                    <span className="max-[1400px]:empty:hidden">
                      {/* A draft is the doctor's own business; everyone else sees it once it is sent. */}
                      {(a.carePlan === 'SENT' || a.carePlan === 'OPENED' || (canPlan && a.carePlan === 'DRAFT')) && <CarePlanBadge word={a.carePlan} />}
                    </span>
                    <span className="font-mono text-xs text-ink-muted">{a.reference}</span>
                  </div>
                  {a.attentionReason && <p className={`text-sm text-danger ${BELOW}`}>{a.attentionReason}</p>}
                  <QuickActions a={a} day={day} isToday={day === today} siblings={appointments} />
                  {(canRecord || canCorrect || canPlan) && (
                    // The doctor's buttons share one row; an opened form takes the whole width.
                    <div
                      className={`flex flex-wrap items-center gap-2 [&>form]:basis-full [&>p]:basis-full [&>section]:basis-full ${BUTTONS} min-[1400px]:has-[>form,>p,>section]:order-1 min-[1400px]:has-[>form,>p,>section]:col-span-full`}
                    >
                      {canRecord && <OutcomeEditor appointmentId={a.id} day={day} />}
                      {canCorrect && <OutcomeEditor appointmentId={a.id} day={day} existing />}
                      {canPlan && <CarePlanPanel a={a} day={day} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

type Panel = 'cancel' | 'move' | 'doctor' | 'merge';

/** The visit's buttons. One-click status steps; the rest open a panel that asks why. */
function QuickActions({ a, day, isToday, siblings }: { a: ScheduleItem; day: string; isToday: boolean; siblings: ScheduleItem[] }) {
  const staff = useStaffMe();
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<Panel | null>(null);
  const step = useMutation({
    mutationFn: (action: string) => api(`/staff/appointments/${a.id}/${action}`, { method: 'POST', body: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['schedule', day] }),
  });

  const now = Date.now();
  const started = Date.parse(a.start) <= now;
  const open = isOpen(a.status);
  // Another visit of the same patient and type that day, still changeable: a merge candidate.
  const twins = siblings.filter((b) => b.id !== a.id && b.patient.id === a.patient.id && b.type.code === a.type.code && isOpen(b.status) && Date.parse(b.start) > now);

  const steps: [string, string, boolean][] = [
    ['confirm', 'Confirm', allowed(staff, 'appointment.confirm') && a.status === 'BOOKED' && !started],
    ['check-in', 'Check in', allowed(staff, 'appointment.checkin') && open && isToday],
    ['check-out', 'Check out', allowed(staff, 'appointment.checkout') && a.status === 'CHECKED_IN' && !a.hasExam],
    ['no-show', 'No-show', allowed(staff, 'appointment.no_show') && open && started],
  ];
  const changeable = open && !started;
  const panels: [Panel, string, boolean][] = [
    ['move', 'Move', allowed(staff, 'appointment.change_any') && changeable],
    ['doctor', 'Change doctor', allowed(staff, 'appointment.assign_doctor') && changeable && a.hasExam],
    ['merge', 'Merge', allowed(staff, 'appointment.merge') && changeable && twins.length > 0],
    ['cancel', 'Cancel', allowed(staff, 'appointment.change_any') && changeable],
  ];
  if (!steps.some(([, , show]) => show) && !panels.some(([, , show]) => show)) return null;

  const done = () => {
    setPanel(null);
    void queryClient.invalidateQueries({ queryKey: ['schedule', day] });
  };

  return (
    <div className="space-y-2 min-[1400px]:contents">
      <div role="group" aria-label="Actions" className={`flex flex-wrap gap-1.5 ${BUTTONS}`}>
        {steps.filter(([, , show]) => show).map(([action, label]) => (
          <button key={action} onClick={() => step.mutate(action)} disabled={step.isPending} className="btn-secondary px-2.5 py-1 text-sm">
            {label}
          </button>
        ))}
        {panels.filter(([, , show]) => show).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setPanel(panel === key ? null : key)}
            aria-expanded={panel === key}
            className={`btn-secondary px-2.5 py-1 text-sm ${key === 'cancel' ? 'text-danger' : ''}`}
          >
            {label}
          </button>
        ))}
      </div>
      {step.error && <p role="alert" className={`text-sm text-red-700 ${BELOW}`}>{errorText(step.error)}</p>}
      {panel === 'cancel' && <ReasonPanel title="Cancel this visit" action="Cancel visit" path={`/staff/appointments/${a.id}/cancel`} onDone={done} onClose={() => setPanel(null)} />}
      {panel === 'move' && <MovePanel a={a} onDone={done} onClose={() => setPanel(null)} />}
      {panel === 'doctor' && <DoctorPanel a={a} onDone={done} onClose={() => setPanel(null)} />}
      {panel === 'merge' && <MergePanel a={a} twins={twins} onDone={done} onClose={() => setPanel(null)} />}
    </div>
  );
}

/** A panel that sends `extra` plus a reason. Children add the choices before the reason. */
function ReasonPanel({
  title,
  action,
  path,
  extra = {},
  ready = true,
  onDone,
  onClose,
  children,
}: {
  title: string;
  action: string;
  path: string;
  extra?: Record<string, unknown>;
  ready?: boolean;
  onDone: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const send = useMutation({ mutationFn: () => api(path, { method: 'POST', body: { ...extra, reason } }), onSuccess: onDone });
  function submit(e: FormEvent) {
    e.preventDefault();
    send.mutate();
  }
  return (
    <form onSubmit={submit} aria-label={title} className={`space-y-3 rounded-lg border border-line bg-slate-50 p-3 sm:p-4 ${BELOW}`}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
      <label className="block text-sm">
        Reason (kept in the audit log)
        <input
          aria-label="Reason"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Patient phoned to rearrange"
          className="mt-1 block w-full rounded-lg border border-line bg-white px-3 py-1.5"
        />
      </label>
      <div className="flex gap-2">
        <button disabled={!ready || reason.trim().length < MIN_REASON || send.isPending} className="btn-primary px-3 py-1 text-sm">
          {action}
        </button>
        <button type="button" onClick={onClose} className="text-sm text-slate-500">
          Close
        </button>
      </div>
      {send.error && <p role="alert" className="text-sm text-red-700">{errorText(send.error)}</p>}
    </form>
  );
}

/** A new time from the real free slots (same doctor), on any day. */
function MovePanel({ a, onDone, onClose }: { a: ScheduleItem; onDone: () => void; onClose: () => void }) {
  const { clinic } = useApp();
  const zone = clinic!.timezone;
  const [day, setDay] = useState(() => DateTime.fromISO(a.start, { zone }).toISODate()!);
  const [start, setStart] = useState<string | null>(null);
  const slots = useQuery({
    queryKey: ['availability', a.type.code, day, a.doctorId],
    queryFn: () => api<Availability>(`/availability?${new URLSearchParams({ type: a.type.code, day, ...(a.doctorId ? { doctorId: a.doctorId } : {}) })}`),
  });
  return (
    <ReasonPanel title="Move this visit" action="Move visit" path={`/staff/appointments/${a.id}/move`} extra={{ start }} ready={start !== null} onDone={onDone} onClose={onClose}>
      <label className="block text-sm">
        Day
        <input type="date" aria-label="New day" value={day} onChange={(e) => (e.target.value && setDay(e.target.value), setStart(null))} className="ml-2 rounded-lg border border-line bg-white px-2 py-1" />
      </label>
      <div role="group" aria-label="Free times" className="flex flex-wrap gap-1.5">
        {slots.data?.slots.map((s) => (
          <button
            key={s.start}
            type="button"
            aria-pressed={start === s.start}
            onClick={() => setStart(s.start)}
            className={`rounded-md border px-2 py-0.5 text-sm tabular-nums ${start === s.start ? 'border-accent bg-accent text-white' : 'border-line bg-white'}`}
          >
            {clinicTime(s.start, zone)}
          </button>
        ))}
        {slots.data?.slots.length === 0 && <span className="text-sm text-ink-muted">No free times that day{a.doctor ? ` with ${a.doctor}` : ''}.</span>}
      </div>
    </ReasonPanel>
  );
}

/** Another doctor at the same time: the API checks they're free and working then. */
function DoctorPanel({ a, onDone, onClose }: { a: ScheduleItem; onDone: () => void; onClose: () => void }) {
  const { clinic } = useApp();
  const [doctorId, setDoctorId] = useState('');
  return (
    <ReasonPanel title="Change the doctor" action="Change doctor" path={`/staff/appointments/${a.id}/doctor`} extra={{ doctorId }} ready={doctorId !== ''} onDone={onDone} onClose={onClose}>
      <label className="block text-sm">
        New doctor
        <select aria-label="New doctor" value={doctorId} onChange={(e) => setDoctorId(e.target.value)} className="ml-2 rounded-lg border border-line bg-white px-2 py-1">
          <option value="">Choose…</option>
          {clinic?.doctors
            .filter((d) => d.id !== a.doctorId)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.displayName}
              </option>
            ))}
        </select>
      </label>
    </ReasonPanel>
  );
}

/** Keep this visit; the other is cancelled, "merged into" it. Optionally at the other's time. */
function MergePanel({ a, twins, onDone, onClose }: { a: ScheduleItem; twins: ScheduleItem[]; onDone: () => void; onClose: () => void }) {
  const { clinic } = useApp();
  const zone = clinic!.timezone;
  const [otherId, setOtherId] = useState(twins[0].id);
  const [useOtherTime, setUseOtherTime] = useState(false);
  const other = twins.find((t) => t.id === otherId) ?? twins[0];
  const extra = { otherId: other.id, ...(useOtherTime ? { start: other.start, ...(other.doctorId ? { doctorId: other.doctorId } : {}) } : {}) };
  return (
    <ReasonPanel title="Merge two visits into one" action="Merge visits" path={`/staff/appointments/${a.id}/merge`} extra={extra} onDone={onDone} onClose={onClose}>
      <fieldset className="space-y-1 text-sm">
        <legend className="text-ink-muted">The other visit (it will be cancelled)</legend>
        {twins.map((t) => (
          <label key={t.id} className="flex items-center gap-2">
            <input type="radio" name={`other-${a.id}`} checked={otherId === t.id} onChange={() => setOtherId(t.id)} />
            {clinicTime(t.start, zone)} · {t.reference}
            {t.doctor ? ` · ${t.doctor}` : ''}
          </label>
        ))}
      </fieldset>
      <fieldset className="space-y-1 text-sm">
        <legend className="text-ink-muted">Time of the visit kept</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name={`time-${a.id}`} checked={!useOtherTime} onChange={() => setUseOtherTime(false)} />
          This visit&apos;s time ({clinicTime(a.start, zone)})
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name={`time-${a.id}`} checked={useOtherTime} onChange={() => setUseOtherTime(true)} />
          The other visit&apos;s time ({clinicTime(other.start, zone)})
        </label>
      </fieldset>
    </ReasonPanel>
  );
}

/** Record (POST) or correct (PUT) an outcome. The note is sent exactly as typed. */
function OutcomeEditor({ appointmentId, day, existing = false }: { appointmentId: string; day: string; existing?: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const current = useQuery({
    queryKey: ['outcome', appointmentId],
    queryFn: () => api<OutcomeView>(`/staff/appointments/${appointmentId}/outcome`),
    enabled: existing && open,
  });
  const [code, setCode] = useState<OutcomeCode | ''>('');
  const [note, setNote] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<OutcomeView>(`/staff/appointments/${appointmentId}/outcome`, {
        method: existing ? 'PUT' : 'POST',
        body: { code: code || current.data?.code, patientNote: note ?? current.data?.patientNote ?? '' },
      }),
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['schedule', day] });
      void queryClient.invalidateQueries({ queryKey: ['outcome', appointmentId] });
    },
  });

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn-secondary px-3 py-1.5 text-sm">
        {existing ? 'Correct outcome' : 'Record outcome'}
      </button>
    );
  }
  if (existing && current.data?.editable === false) {
    return (
      <p className="text-sm text-slate-500">
        This outcome can no longer be corrected: the edit window ended {DateTime.fromISO(current.data.editableUntil!).toFormat('d LLL h:mm a')}.
      </p>
    );
  }

  const shownCode = code || current.data?.code || '';
  const shownNote = note ?? current.data?.patientNote ?? '';

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <form onSubmit={submit} aria-label={existing ? 'Correct outcome' : 'Record outcome'} className="space-y-3 rounded-lg border border-accent-line bg-accent-soft p-4">
      <label className="block text-sm">
        Outcome
        <select aria-label="Outcome" required value={shownCode} onChange={(e) => setCode(e.target.value as OutcomeCode)} className="ml-2 rounded-lg border border-line bg-white px-3 py-1.5">
          <option value="" disabled>
            Choose…
          </option>
          {OUTCOME_CODES.map((c) => (
            <option key={c} value={c}>
              {OUTCOME_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        Note for the patient (shown to them word for word)
        <textarea
          aria-label="Note for the patient"
          required
          maxLength={NOTE_LIMIT}
          rows={3}
          value={shownNote}
          onChange={(e) => setNote(e.target.value)}
          className="mt-1 block w-full rounded-lg border border-line bg-white px-3 py-1.5"
        />
        <span className="text-xs text-slate-500">
          {shownNote.length}/{NOTE_LIMIT}
        </span>
      </label>
      <div className="flex gap-2">
        <button disabled={save.isPending || !shownCode || !shownNote} className="px-3 py-1 text-sm rounded-lg bg-accent font-medium text-white hover:bg-accent-hover disabled:bg-slate-200 disabled:text-slate-400">
          {existing ? 'Save correction' : 'Save outcome'}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="text-sm text-slate-500">
          Close
        </button>
      </div>
      {save.error && <p role="alert" className="text-sm text-red-700">{errorText(save.error)}</p>}
    </form>
  );
}
