import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorText } from '../api/client';

interface PatientHit {
  id: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
}

/**
 * Find any patient by name, email or phone and open their page. Searching runs on
 * submit, not on every keystroke: each search is written to the audit log (whose
 * records were shown), so one search should be one entry.
 */
export function PatientsPage() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const [draft, setDraft] = useState(query);
  const results = useQuery({
    queryKey: ['patients', query],
    queryFn: () => api<PatientHit[]>(`/staff/patients?query=${encodeURIComponent(query)}`),
    enabled: query.length >= 2,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const q = draft.trim();
    if (q.length >= 2) setParams({ q });
  }

  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl">Patients</h1>
      <form onSubmit={submit} role="search" className="flex gap-2">
        <input
          aria-label="Search patients"
          placeholder="Name, email or phone"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="w-full rounded-lg border border-line bg-white px-3 py-1.5"
        />
        <button disabled={draft.trim().length < 2} className="btn-primary px-4 py-1.5">
          Search
        </button>
      </form>
      <p className="text-sm text-ink-muted">At least 2 characters. Shows up to 20 matches.</p>

      {results.error && <p role="alert" className="text-sm text-red-700">{errorText(results.error)}</p>}
      {results.data && results.data.length === 0 && <p className="text-ink-muted">No patients match "{query}".</p>}
      {results.data && results.data.length > 0 && (
        <ul aria-label="Search results" className="card divide-y divide-line">
          {results.data.map((p) => (
            <li key={p.id}>
              <Link to={`/admin/patients/${p.id}`} className="flex flex-wrap gap-x-4 px-4 py-2.5 hover:bg-slate-50">
                <span className="font-medium">{p.fullName ?? '(no name yet)'}</span>
                <span className="text-sm text-ink-muted">{[p.email, p.phone].filter(Boolean).join(' · ')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
