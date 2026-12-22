import { DateTime } from 'luxon';
import type { PatientCarePlan } from '../api/types';

/** A phone number as a link a phone can call: digits and a leading + only. */
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/**
 * The doctor's care plan exactly as the patient reads it: on the private link, under
 * Results, in the chat and in the doctor's preview, so the preview is what the patient
 * gets. Directions are shown as the doctor saved them (whitespace-pre-wrap keeps line
 * breaks); nothing here or in the AI rewrites them. Large text, one column: phone first.
 */
export function CarePlanView({ plan, zone, printable = true }: { plan: PatientCarePlan; zone: string; printable?: boolean }) {
  const visitDate = DateTime.fromISO(plan.visit.date, { zone }).toFormat('cccc d LLLL yyyy');
  return (
    <article aria-label="Care plan" className="card space-y-5 p-5 text-lg sm:p-6 print:border-0 print:shadow-none">
      <header className="space-y-1">
        <p className="text-base text-ink-muted">{plan.clinic.name}</p>
        <h2 className="text-2xl text-ink">Your care plan</h2>
        <p className="text-base text-ink-muted">
          {plan.visit.type} on {visitDate} · {plan.doctorName}
        </p>
        {plan.edited && (
          <p className="w-fit rounded bg-warning-soft px-2 py-0.5 text-sm font-medium text-amber-800">
            Updated by your doctor {DateTime.fromISO(plan.sentAt, { zone }).toFormat('d LLL yyyy')}. Use this version.
          </p>
        )}
      </header>

      <ol className="space-y-4">
        {plan.items.map((item) => (
          <li key={item.position} className="rounded-xl border border-line bg-white p-4">
            <p className="font-semibold text-ink">
              <span className="mr-2 text-accent">{item.position}.</span>
              {item.name}
            </p>
            <p className="mt-2 whitespace-pre-wrap text-xl leading-relaxed" data-testid="care-directions">
              {item.directions}
            </p>
          </li>
        ))}
      </ol>

      <section aria-label="Who to call" className="space-y-3 text-base">
        <p>
          Questions about this plan? Call the clinic on{' '}
          <a href={telHref(plan.clinic.phone)} className="font-semibold text-accent underline underline-offset-2">
            {plan.clinic.phone}
          </a>
          .
        </p>
        <p className="rounded-xl border border-red-200 bg-danger-soft p-3 text-danger">
          <strong>Sudden loss of sight, an eye injury, or severe pain:</strong> call{' '}
          <a href={telHref(plan.clinic.emergencyPhone)} className="font-semibold underline underline-offset-2">
            {plan.clinic.emergencyPhone}
          </a>{' '}
          straight away.
        </p>
        <p className="text-sm text-ink-muted">These directions are from your doctor. The clinic's chat assistant can't change or explain them.</p>
      </section>

      {printable && (
        <button type="button" onClick={() => window.print()} className="btn-secondary px-4 py-2 text-base print:hidden">
          Print
        </button>
      )}
    </article>
  );
}
