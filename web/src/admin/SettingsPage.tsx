import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState, type FormEvent } from 'react';
import { api, ApiError, errorText } from '../api/client';
import { useApp } from '../app-context';
import type { AppointmentTypeWithSteps } from '../pages/CalendarPage';
import { clinicTime, useStaffMe } from './staff-api';

/** A booking an admin change affects. Bookings never move by themselves: staff contact the patient. */
interface Affected {
  reference: string;
  start: string;
  patient: string | null;
  resource: string;
}

export function SettingsPage() {
  return (
    <div className="space-y-8">
      <h1 className="text-2xl">Settings</h1>
      <ClinicSettings />
      <AppointmentTypes />
      <WorkingHours />
      <Leave />
      <StaffAccounts />
    </div>
  );
}

function AffectedList({ bookings, title }: { bookings: Affected[]; title: string }) {
  const { clinic } = useApp();
  if (bookings.length === 0) return null;
  return (
    <div role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-medium">{title}</p>
      <ul className="list-disc pl-5">
        {bookings.map((b) => (
          <li key={b.reference + b.resource}>
            {b.reference} · {clinic ? clinicTime(b.start, clinic.timezone, 'ccc d LLL h:mm a') : b.start} · {b.patient ?? '(no name)'} · {b.resource}
          </li>
        ))}
      </ul>
    </div>
  );
}

const ZONES: string[] = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

function ClinicSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () =>
      api<{
        name: string;
        clinicPhone: string;
        emergencyPhone: string;
        timezone: string;
        slotGridMin: number;
        offerRecheckAfterNewPrescription: boolean;
        outcomeEditWindowHours: number;
        maxAppointmentsPerDay: number;
        bookingActionLimit: number;
        bookingActionWindowMin: number;
        dailyChatMessageCap: number;
        stallMessageThreshold: number;
      }>('/staff/settings'),
  });
  const [changes, setChanges] = useState<Record<string, unknown>>({});
  const save = useMutation({
    mutationFn: () => api<{ bookingsOutsideHours: Affected[] }>('/staff/settings', { method: 'PATCH', body: changes }),
    onSuccess: () => {
      setChanges({});
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['clinic'] });
    },
  });
  if (!settings.data) return null;
  const value = <K extends keyof typeof settings.data>(key: K) => (key in changes ? changes[key] : settings.data![key]) as (typeof settings.data)[K];
  const set = (key: string, v: unknown) => setChanges((c) => ({ ...c, [key]: v }));

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <section aria-label="Clinic settings" className="card space-y-3 p-5 sm:p-6">
      <h2 className="text-lg">Clinic</h2>
      <form onSubmit={submit} className="grid max-w-lg gap-2 text-sm">
        <label>
          Name <input aria-label="Clinic name" value={value('name')} onChange={(e) => set('name', e.target.value)} className="ml-2 rounded-lg border border-line px-3 py-1.5 bg-white" />
        </label>
        <label>
          Phone for patients&apos; questions{' '}
          <input aria-label="Clinic phone" type="tel" value={value('clinicPhone')} onChange={(e) => set('clinicPhone', e.target.value)} className="ml-2 rounded-lg border border-line px-3 py-1.5 bg-white" />
        </label>
        <label>
          Emergency line{' '}
          <input aria-label="Emergency phone" type="tel" value={value('emergencyPhone')} onChange={(e) => set('emergencyPhone', e.target.value)} className="ml-2 rounded-lg border border-line px-3 py-1.5 bg-white" />
        </label>
        <p className="text-xs text-slate-500">Both appear on every care plan the patient reads.</p>
        <label>
          Clinic time zone
          <select aria-label="Clinic time zone" value={value('timezone')} onChange={(e) => set('timezone', e.target.value)} className="ml-2 max-w-60 rounded-lg border border-line bg-white px-3 py-1.5">
            {[...new Set([value('timezone'), ...ZONES])].map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <label>
          Slot grid
          <select aria-label="Slot grid" value={value('slotGridMin')} onChange={(e) => set('slotGridMin', Number(e.target.value))} className="ml-2 rounded-lg border border-line bg-white px-3 py-1.5">
            {[5, 10, 15, 20, 30, 60].map((m) => (
              <option key={m} value={m}>
                every {m} min
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={value('offerRecheckAfterNewPrescription')} onChange={(e) => set('offerRecheckAfterNewPrescription', e.target.checked)} /> Offer a follow-up after a new prescription
        </label>
        <label>
          Outcome edit window (hours)
          <input
            type="number"
            aria-label="Outcome edit window"
            min={1}
            max={720}
            value={value('outcomeEditWindowHours')}
            onChange={(e) => set('outcomeEditWindowHours', Number(e.target.value))}
            className="ml-2 w-20 rounded-lg border border-line px-3 py-1.5 bg-white"
          />
        </label>
        <h3 className="mt-2 font-medium">Guardrails</h3>
        {GUARDRAIL_FIELDS.map(({ key, label, min, max }) => (
          <label key={key}>
            {label}
            <input
              type="number"
              aria-label={label}
              min={min}
              max={max}
              value={value(key)}
              onChange={(e) => set(key, Number(e.target.value))}
              className="ml-2 w-24 rounded-lg border border-line px-3 py-1.5 bg-white"
            />
          </label>
        ))}
        <button disabled={Object.keys(changes).length === 0 || save.isPending} className="w-fit px-3 py-1 rounded-lg bg-accent font-medium text-white hover:bg-accent-hover disabled:bg-slate-200 disabled:text-slate-400">
          Save clinic settings
        </button>
      </form>
      {save.error && <p role="alert" className="text-sm text-red-700">{errorText(save.error)}</p>}
      {save.data && <AffectedList bookings={save.data.bookingsOutsideHours} title="These upcoming bookings are now outside working hours. Please contact the patients:" />}
    </section>
  );
}

/** Limits on patients and the chat (0 turns the per-day limit, the chat cap and stall detection off). */
const GUARDRAIL_FIELDS = [
  { key: 'maxAppointmentsPerDay', label: 'Appointments per patient per day (0 = no limit)', min: 0, max: 10 },
  { key: 'bookingActionLimit', label: 'Booking changes allowed per patient', min: 1, max: 50 },
  { key: 'bookingActionWindowMin', label: '...within this many minutes', min: 1, max: 1440 },
  { key: 'dailyChatMessageCap', label: 'Chat messages per day, whole site (0 = no cap)', min: 0, max: 100000 },
  { key: 'stallMessageThreshold', label: 'Offer a call back after this many messages without progress (0 = off)', min: 0, max: 200 },
] as const;

function AppointmentTypes() {
  const queryClient = useQueryClient();
  const types = useQuery({ queryKey: ['appointment-types'], queryFn: () => api<AppointmentTypeWithSteps[]>('/appointment-types') });
  return (
    <section aria-label="Appointment types" className="card space-y-2 p-5 sm:p-6">
      <h2 className="text-lg">Appointment types</h2>
      <p className="text-sm text-slate-500">Step lengths are calendar time, slack included. Later steps move back automatically. Existing bookings keep their times.</p>
      {types.data?.map((t) => (
        <TypeRow key={t.code} type={t} onSaved={() => queryClient.invalidateQueries({ queryKey: ['appointment-types'] })} />
      ))}
    </section>
  );
}

function TypeRow({ type, onSaved }: { type: AppointmentTypeWithSteps; onSaved: () => void }) {
  const [typicalMin, setTypicalMin] = useState(type.typicalMin);
  const [durations, setDurations] = useState<Record<number, number>>(Object.fromEntries(type.steps.map((s) => [s.position, s.durationMin])));
  const save = useMutation({
    mutationFn: () =>
      api(`/staff/appointment-types/${type.code}`, {
        method: 'PATCH',
        body: {
          typicalMin,
          stepDurations: type.steps.filter((s) => durations[s.position] !== s.durationMin).map((s) => ({ position: s.position, durationMin: durations[s.position] })),
        },
      }),
    onSuccess: onSaved,
  });
  return (
    <form
      aria-label={type.name}
      onSubmit={(e) => (e.preventDefault(), save.mutate())}
      className="flex flex-wrap items-center gap-3 rounded border bg-white p-2 text-sm"
    >
      <span className="w-48 font-medium">{type.name}</span>
      <label>
        told {' '}
        <input type="number" aria-label={`${type.name} patient time`} min={1} max={180} value={typicalMin} onChange={(e) => setTypicalMin(Number(e.target.value))} className="w-16 rounded-lg border border-line px-1 bg-white" /> min
      </label>
      {type.steps.map((s) => (
        <label key={s.position}>
          {s.resourceKind.toLowerCase()}{' '}
          <input
            type="number"
            aria-label={`${type.name} step ${s.position}`}
            min={1}
            max={180}
            value={durations[s.position]}
            onChange={(e) => setDurations((d) => ({ ...d, [s.position]: Number(e.target.value) }))}
            className="w-14 rounded-lg border border-line px-1 bg-white"
          />
        </label>
      ))}
      <button className="rounded-lg border border-line px-3 bg-white">Save</button>
      {save.error && <span role="alert" className="text-red-700">{errorText(save.error)}</span>}
    </form>
  );
}

interface ResourceView {
  id: string;
  kind: string;
  displayName: string;
  workingHours: { weekday: number; start: string; end: string }[];
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function WorkingHours() {
  const queryClient = useQueryClient();
  const resources = useQuery({ queryKey: ['resources'], queryFn: () => api<ResourceView[]>('/staff/resources') });
  const [resourceId, setResourceId] = useState('');
  const [windows, setWindows] = useState<ResourceView['workingHours'] | null>(null);
  const selected = resources.data?.find((r) => r.id === resourceId);
  const shown = windows ?? selected?.workingHours ?? [];

  const save = useMutation({
    mutationFn: () => api<{ bookingsOutsideHours: Affected[] }>(`/staff/resources/${resourceId}/working-hours`, { method: 'PUT', body: { windows: shown } }),
    onSuccess: () => {
      setWindows(null);
      void queryClient.invalidateQueries({ queryKey: ['resources'] });
    },
  });
  const edit = (i: number, patch: Partial<ResourceView['workingHours'][number]>) => setWindows(shown.map((w, j) => (j === i ? { ...w, ...patch } : w)));

  return (
    <section aria-label="Working hours" className="card space-y-2 p-5 sm:p-6">
      <h2 className="text-lg">Working hours</h2>
      <select aria-label="Whose hours" value={resourceId} onChange={(e) => (setResourceId(e.target.value), setWindows(null), save.reset())} className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm">
        <option value="">Choose a person or machine…</option>
        {resources.data?.map((r) => (
          <option key={r.id} value={r.id}>
            {r.displayName}
          </option>
        ))}
      </select>
      {selected && (
        <div className="space-y-1 text-sm">
          {shown.map((w, i) => (
            <div key={i} className="flex items-center gap-2">
              <select aria-label={`Window ${i + 1} day`} value={w.weekday} onChange={(e) => edit(i, { weekday: Number(e.target.value) })} className="rounded-lg border border-line bg-white px-1">
                {WEEKDAYS.map((d, n) => (
                  <option key={d} value={n + 1}>
                    {d}
                  </option>
                ))}
              </select>
              <input type="time" aria-label={`Window ${i + 1} start`} value={w.start} onChange={(e) => edit(i, { start: e.target.value })} className="rounded-lg border border-line px-1 bg-white" />
              –
              <input type="time" aria-label={`Window ${i + 1} end`} value={w.end} onChange={(e) => edit(i, { end: e.target.value })} className="rounded-lg border border-line px-1 bg-white" />
              <button type="button" onClick={() => setWindows(shown.filter((_, j) => j !== i))} className="text-slate-500">
                remove
              </button>
            </div>
          ))}
          <div className="flex gap-3">
            <button type="button" onClick={() => setWindows([...shown, { weekday: 1, start: '09:00', end: '17:00' }])} className="text-slate-600 underline">
              Add a window
            </button>
            <button onClick={() => save.mutate()} disabled={save.isPending} className="px-3 py-1 rounded-lg bg-accent font-medium text-white hover:bg-accent-hover disabled:bg-slate-200 disabled:text-slate-400">
              Save hours
            </button>
          </div>
          {save.error && <p role="alert" className="text-red-700">{errorText(save.error)}</p>}
          {save.data && <AffectedList bookings={save.data.bookingsOutsideHours} title="These upcoming bookings are now outside working hours. Please contact the patients:" />}
        </div>
      )}
    </section>
  );
}

function Leave() {
  const { clinic } = useApp();
  const resources = useQuery({ queryKey: ['resources'], queryFn: () => api<ResourceView[]>('/staff/resources') });
  const [resourceId, setResourceId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [inTheWay, setInTheWay] = useState<Affected[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!clinic) return;
    setInTheWay([]);
    setMessage(null);
    // Whole days in clinic time: from the start of the first day to the end of the last.
    const start = DateTime.fromISO(from, { zone: clinic.timezone }).toISO();
    const end = DateTime.fromISO(to, { zone: clinic.timezone }).plus({ days: 1 }).toISO();
    try {
      await api(`/staff/resources/${resourceId}/time-off`, { method: 'POST', body: { start, end, ...(reason ? { reason } : {}) } });
      setMessage('Leave saved. Those days no longer offer appointments with them.');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'BOOKINGS_IN_THE_WAY') setInTheWay((err.body.bookings as Affected[]) ?? []);
      else setMessage(errorText(err));
    }
  }

  return (
    <section aria-label="Leave" className="card space-y-2 p-5 sm:p-6">
      <h2 className="text-lg">Leave</h2>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2 text-sm">
        <select aria-label="Who is away" required value={resourceId} onChange={(e) => setResourceId(e.target.value)} className="rounded-lg border border-line bg-white px-3 py-1.5">
          <option value="">Who…</option>
          {resources.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.displayName}
            </option>
          ))}
        </select>
        <input type="date" aria-label="First day" required value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-line px-1 bg-white" />
        to
        <input type="date" aria-label="Last day" required value={to} min={from} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-line px-1 bg-white" />
        <input aria-label="Reason" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} className="rounded-lg border border-line px-3 py-1.5 bg-white" />
        <button className="px-3 py-1 rounded-lg bg-accent font-medium text-white hover:bg-accent-hover disabled:bg-slate-200 disabled:text-slate-400">Add leave</button>
      </form>
      {message && <p role="status" className="text-sm">{message}</p>}
      <AffectedList bookings={inTheWay} title="Not saved: these appointments need them. Move the patients first:" />
    </section>
  );
}

function StaffAccounts() {
  const queryClient = useQueryClient();
  const me = useStaffMe();
  const users = useQuery({
    queryKey: ['staff-users'],
    queryFn: () => api<{ id: string; email: string; displayName: string; role: string; active: boolean }[]>('/staff/users'),
  });
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => api(`/staff/users/${id}`, { method: 'PATCH', body: { active } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['staff-users'] }),
  });
  const resend = useMutation({ mutationFn: (id: string) => api(`/staff/users/${id}/setup-code`, { method: 'POST', body: {} }) });
  return (
    <section aria-label="Staff accounts" className="card space-y-3 p-5 sm:p-6">
      <h2 className="text-lg">Staff accounts</h2>
      <p className="text-sm text-ink-muted">One account per person. A new account gets an emailed code to choose its own password; send a new code if it's lost or forgotten.</p>
      <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
        {users.data?.map((u) => (
          <li key={u.id} aria-label={u.displayName} className="flex flex-wrap items-center gap-3 p-2">
            <span className="w-40">{u.displayName}</span>
            <span className="w-56 text-slate-500">{u.email}</span>
            <span className="w-24 text-slate-500">{u.role.toLowerCase()}</span>
            <button
              onClick={() => toggle.mutate({ id: u.id, active: !u.active })}
              disabled={u.id === me?.id}
              title={u.id === me?.id ? "You can't switch off your own account" : undefined}
              className="rounded-lg border border-line px-3 disabled:opacity-40 bg-white"
            >
              {u.active ? 'Switch off' : 'Switch on'}
            </button>
            {u.active && u.id !== me?.id && (
              <button onClick={() => resend.mutate(u.id)} disabled={resend.isPending} className="rounded-lg border border-line bg-white px-3">
                {resend.isSuccess && resend.variables === u.id ? 'Code sent' : 'Send set-up code'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {(toggle.error ?? resend.error) && <p role="alert" className="text-sm text-red-700">{errorText(toggle.error ?? resend.error)}</p>}
      <NewStaffForm />
    </section>
  );
}

/** Add a person. A new doctor can take over an existing doctor's schedule that has no account yet. */
function NewStaffForm() {
  const { clinic } = useApp();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState('STAFF');
  const [resourceId, setResourceId] = useState('');
  const create = useMutation({
    mutationFn: () => api<{ email: string }>('/staff/users', { method: 'POST', body: { email, displayName, role, ...(role === 'DOCTOR' && resourceId ? { resourceId } : {}) } }),
    onSuccess: () => {
      setEmail('');
      setDisplayName('');
      setResourceId('');
      void queryClient.invalidateQueries({ queryKey: ['staff-users'] });
      void queryClient.invalidateQueries({ queryKey: ['clinic'] });
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }
  return (
    <form onSubmit={submit} aria-label="Add a staff member" className="space-y-2 rounded-lg border border-line bg-slate-50 p-3 text-sm">
      <h3 className="font-semibold">Add a staff member</h3>
      <div className="flex flex-wrap gap-2">
        <input aria-label="Name" placeholder="Name" required maxLength={100} value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="rounded-lg border border-line bg-white px-2 py-1" />
        <input aria-label="Email" type="email" placeholder="Work email" required value={email} onChange={(e) => setEmail(e.target.value)} className="rounded-lg border border-line bg-white px-2 py-1" />
        <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)} className="rounded-lg border border-line bg-white px-2 py-1">
          <option value="STAFF">Staff (reception)</option>
          <option value="DOCTOR">Doctor</option>
          <option value="ADMIN">Admin</option>
          <option value="ENGINEER">Engineer (evaluations only)</option>
        </select>
        {role === 'DOCTOR' && (
          <select aria-label="Doctor's schedule" value={resourceId} onChange={(e) => setResourceId(e.target.value)} className="rounded-lg border border-line bg-white px-2 py-1">
            <option value="">A new doctor (set working hours after)</option>
            {clinic?.doctors.map((d) => (
              <option key={d.id} value={d.id}>
                Existing: {d.displayName}
              </option>
            ))}
          </select>
        )}
        <button disabled={create.isPending} className="btn-primary px-3 py-1">
          Add and email a set-up code
        </button>
      </div>
      {create.isSuccess && <p role="status">Added. A set-up code was emailed to {create.data.email}.</p>}
      {create.error && <p role="alert" className="text-red-700">{errorText(create.error)}</p>}
    </form>
  );
}
