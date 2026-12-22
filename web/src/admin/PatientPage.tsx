import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, errorText } from '../api/client';
import type { AppointmentStatus } from '../api/types';
import { useApp } from '../app-context';
import { CopyLinkButton } from './CarePlanEditor';
import { CarePlanBadge } from './CarePlanForm';
import { allowed, clinicTime, useStaffMe, type CarePlanWord } from './staff-api';

interface PatientProfile {
  id: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  hasDateOfBirth: boolean;
  canLogIn: boolean;
  appointments: {
    id: string;
    reference: string;
    start: string;
    status: AppointmentStatus;
    type: { code: string; name: string };
    doctor: string | null;
    mergedIntoId: string | null;
    /** Status only: the front desk never sees what is in a care plan. */
    carePlan: CarePlanWord;
    carePlanLocked: boolean;
  }[];
}

/**
 * One patient for staff: contact details and visits, never the date of birth. Opening it
 * is logged. A doctor sees only patients booked with them; the API decides, not this page.
 */
export function PatientPage() {
  const { id = '' } = useParams();
  const { clinic } = useApp();
  const staff = useStaffMe();
  const profile = useQuery({ queryKey: ['patient', id], queryFn: () => api<PatientProfile>(`/staff/patients/${encodeURIComponent(id)}`), retry: false });

  if (profile.error) return <p role="alert">{errorText(profile.error)}</p>;
  const p = profile.data;
  if (!p || !clinic) return <p className="text-ink-muted">Loading…</p>;
  const merged = new Map(p.appointments.map((a) => [a.id, a.reference]));

  return (
    <div className="space-y-6">
      {allowed(staff, 'patient.search') && (
        <Link to="/admin/patients" className="text-sm text-accent underline">
          ← All patients
        </Link>
      )}
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl">{p.fullName ?? '(no name yet)'}</h1>
        {allowed(staff, 'auditlog.view') && (
          <Link to={`/admin/audit?patientId=${p.id}`} className="text-sm text-accent underline">
            Audit trail
          </Link>
        )}
      </div>
      <dl className="card grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 p-5 text-sm">
        <dt className="text-ink-muted">Email</dt>
        <dd>{p.email ?? '—'}</dd>
        <dt className="text-ink-muted">Phone</dt>
        <dd>{p.phone ?? '—'}</dd>
        <dt className="text-ink-muted">Date of birth</dt>
        <dd>{p.hasDateOfBirth ? 'On file (not shown)' : 'Not given'}</dd>
        <dt className="text-ink-muted">Online account</dt>
        <dd>{p.canLogIn ? 'Yes' : 'No'}</dd>
      </dl>
      <section className="space-y-2">
        <h2 className="text-lg">Visits</h2>
        {p.appointments.length === 0 ? (
          <p className="text-ink-muted">No visits.</p>
        ) : (
          <table className="card w-full text-left text-sm">
            <thead className="text-ink-muted">
              <tr>
                <th className="p-2 font-normal">When (clinic time)</th>
                <th className="p-2 font-normal">Visit</th>
                <th className="p-2 font-normal">Doctor</th>
                <th className="p-2 font-normal">Status</th>
                <th className="p-2 font-normal">Reference</th>
                <th className="p-2 font-normal">Care plan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {p.appointments.map((a) => (
                <tr key={a.id}>
                  <td className="p-2 tabular-nums">{clinicTime(a.start, clinic.timezone, 'ccc d LLL yyyy, h:mm a')}</td>
                  <td className="p-2">{a.type.name}</td>
                  <td className="p-2">{a.doctor ?? '—'}</td>
                  <td className="p-2">
                    {a.status.toLowerCase().replace('_', ' ')}
                    {a.mergedIntoId && <span className="text-ink-muted"> (merged into {merged.get(a.mergedIntoId) ?? 'another visit'})</span>}
                  </td>
                  <td className="p-2 font-mono text-xs">{a.reference}</td>
                  <td className="space-y-1 p-2">
                    {a.carePlan === 'NONE' ? <span className="text-ink-muted">—</span> : <CarePlanBadge word={a.carePlan} locked={a.carePlanLocked} />}
                    {/* A doctor may copy only their own exam's link; the API checks it again. */}
                    {(a.carePlan === 'SENT' || a.carePlan === 'OPENED') &&
                      allowed(staff, 'careplan.share_link') &&
                      (staff?.role !== 'DOCTOR' || a.doctor === staff.displayName) && <CopyLinkButton appointmentId={a.id} disabled={a.carePlanLocked} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
