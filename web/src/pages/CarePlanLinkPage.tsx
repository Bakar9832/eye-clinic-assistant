import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import { api, ApiError, errorText } from '../api/client';
import type { PatientCarePlan } from '../api/types';
import { useApp } from '../app-context';
import { CarePlanDobForm, DOB_MISMATCH } from '../components/CarePlanDobForm';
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
  const open = useMutation({
    mutationFn: (dateOfBirth: string) => api<PatientCarePlan>('/care-plan/open', { method: 'POST', body: { token, dateOfBirth } }),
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
      <CarePlanDobForm
        onSubmit={(dateOfBirth) => open.mutate(dateOfBirth)}
        checking={open.isPending}
        error={open.error && (code === 'DOB_MISMATCH' ? DOB_MISMATCH : errorText(open.error))}
      />
    );
  }

  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-6 sm:py-10">
      {/* A private page: not for search results. vercel.json sends the same as a header. */}
      <meta name="robots" content="noindex" />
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
