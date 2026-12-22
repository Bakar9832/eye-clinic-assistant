import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { api, ApiError, errorText } from '../api/client';
import type { PatientCarePlan } from '../api/types';
import { useApp } from '../app-context';
import { CarePlanView } from '../components/CarePlanView';

/**
 * The private link from the care plan email: /plan#<token>. The token is after the #,
 * so the browser never sends it in a request line, a Referer or a server log; this page
 * reads it and posts it with the date of birth. Works without an account, on a phone.
 */
export function CarePlanLinkPage() {
  const { hash } = useLocation();
  const { clinic } = useApp();
  const token = hash.replace(/^#/, '');
  const [dob, setDob] = useState('');
  const open = useMutation({
    mutationFn: () => api<PatientCarePlan>('/care-plan/open', { method: 'POST', body: { token, dateOfBirth: dob } }),
  });

  const code = open.error instanceof ApiError ? open.error.code : null;
  const call = clinic ? (
    <>
      {' '}
      on{' '}
      <a href={`tel:${clinic.phone.replace(/[^\d+]/g, '')}`} className="font-semibold text-accent underline">
        {clinic.phone}
      </a>
    </>
  ) : null;

  let body;
  if (open.data) {
    body = <CarePlanView plan={open.data} zone={clinic?.timezone ?? 'UTC'} />;
  } else if (!token || code === 'LINK_INVALID') {
    // One answer for a broken, expired or replaced link: the page can't tell them apart either.
    body = (
      <Notice title="This link doesn't work">
        It may have expired (links work for 30 days), or your doctor sent a newer version. Use the link in your latest email, or
        call the clinic{call}.
      </Notice>
    );
  } else if (code === 'LINK_LOCKED') {
    body = (
      <Notice title="This link is locked">
        It was locked after too many wrong dates of birth, to protect your details. Call the clinic{call} and ask your doctor to send it
        again.
      </Notice>
    );
  } else {
    body = (
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          open.mutate();
        }}
        aria-label="Confirm your date of birth"
        className="card space-y-4 p-5"
      >
        <div>
          <h2 className="text-xl">Your care plan</h2>
          <p className="mt-1 text-ink-muted">To keep it private, please confirm your date of birth.</p>
        </div>
        <input
          type="date"
          aria-label="Date of birth"
          required
          value={dob}
          onChange={(e) => setDob(e.target.value)}
          className="block w-full rounded-lg border border-line bg-white px-3 py-3 text-lg tabular-nums"
        />
        <button disabled={!dob || open.isPending} className="btn-primary w-full px-4 py-3 text-lg">
          {open.isPending ? 'Checking…' : 'Show my care plan'}
        </button>
        {open.error && (
          <p role="alert" className="text-danger">
            {code === 'DOB_MISMATCH' ? "That date of birth doesn't match our records. Please try again." : errorText(open.error)}
          </p>
        )}
      </form>
    );
  }

  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-6 sm:py-10">
      {/* The plan names the clinic itself; before that, this says whose link it is. */}
      {!open.data && <p className="text-ink-muted">{clinic?.name ?? 'Eye clinic'}</p>}
      {body}
    </main>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section role="alert" className="card space-y-2 p-5 text-lg">
      <h2 className="text-xl">{title}</h2>
      <p>{children}</p>
    </section>
  );
}
