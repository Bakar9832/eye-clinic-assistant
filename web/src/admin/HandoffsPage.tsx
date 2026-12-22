import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api/client';
import { useApp } from '../app-context';
import { clinicTime } from './staff-api';

interface Handoff {
  id: string;
  reason: string;
  kind: 'HANDOFF' | 'CALLBACK' | 'URGENT' | 'NO_SHOW';
  preferredTime: string | null;
  status: 'OPEN' | 'CLOSED';
  createdAt: string;
  conversationId: string | null;
  // A walk-in registered by staff may have only a phone number.
  patient: { fullName: string | null; email: string | null; phone?: string | null } | null;
}

const KIND = {
  URGENT: { label: 'Urgent', style: 'bg-red-600 text-white' },
  CALLBACK: { label: 'Call back', style: 'bg-accent-soft text-accent' },
  HANDOFF: { label: 'Question', style: 'bg-slate-100 text-slate-700' },
  // A missed visit: contact the patient to rebook. Without it the page crashed on the first no-show.
  NO_SHOW: { label: 'No-show', style: 'bg-warning-soft text-amber-800' },
} as const;

/** What needs a person: urgent symptoms (first), call-back requests, and questions the assistant passed on. */
export function HandoffsPage() {
  const { clinic } = useApp();
  const queryClient = useQueryClient();
  const handoffs = useQuery({ queryKey: ['handoffs'], queryFn: () => api<Handoff[]>('/staff/handoffs') });
  const close = useMutation({
    mutationFn: (id: string) => api(`/staff/handoffs/${id}/close`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['handoffs'] }),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-2xl">Handoffs</h1>
      {handoffs.data?.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-ink-muted">Nothing waiting. New questions and call-back requests appear here.</p>}
      <ul className="space-y-2">
        {handoffs.data?.map((h) => (
          <li key={h.id} aria-label={`${KIND[h.kind].label} ${h.patient?.fullName ?? 'Guest'}`} className={`rounded-xl border bg-white p-4 shadow-sm ${h.kind === 'URGENT' ? 'border-red-300' : ''}`}>
            <div className="flex flex-wrap items-baseline gap-x-3 text-sm text-slate-500">
              <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${KIND[h.kind].style}`}>{KIND[h.kind].label}</span>
              <span>{clinic ? clinicTime(h.createdAt, clinic.timezone, 'ccc d LLL h:mm a') : ''}</span>
              <span>{h.patient ? `${h.patient.fullName ?? '(no name)'} · ${[h.patient.email, h.patient.phone].filter(Boolean).join(' · ')}` : 'Guest (not logged in)'}</span>
            </div>
            <p className="my-1">{h.reason}</p>
            {h.preferredTime && <p className="mb-1 text-sm text-slate-600">Best time to call: {h.preferredTime}</p>}
            <button onClick={() => close.mutate(h.id)} disabled={close.isPending} className="rounded-lg border border-line px-3 py-1.5 text-sm bg-white">
              Mark as handled
            </button>
          </li>
        ))}
      </ul>
      {close.error && <p role="alert" className="text-sm text-red-700">{errorText(close.error)}</p>}
    </div>
  );
}
