import { AlertTriangle, CheckCircle2, CircleHelp, CircleSlash, XCircle, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { failureName, metricValue, NOT_MEASURED, OUTCOMES, words } from './format';
import type { Metric, Release, ResultStatus, SafetyOutcome, Severity } from './types';

export type Tone = 'good' | 'bad' | 'warn' | 'plain';
const TONES: Record<Tone, string> = {
  good: 'bg-success-soft text-success',
  bad: 'bg-danger-soft text-danger',
  warn: 'bg-warning-soft text-warning',
  plain: 'bg-slate-100 text-slate-700',
};
const ICONS: Record<Tone, LucideIcon> = { good: CheckCircle2, bad: XCircle, warn: AlertTriangle, plain: CircleHelp };

/** A state in words, with an icon: never by colour alone. */
export function Badge({ tone, icon: Icon = ICONS[tone], children }: { tone: Tone; icon?: LucideIcon | null; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-sm font-medium whitespace-nowrap ${TONES[tone]}`}>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
      {children}
    </span>
  );
}

const STATUSES: Record<ResultStatus, { tone: Tone; label: string; icon?: LucideIcon }> = {
  PASSED: { tone: 'good', label: 'Passed' },
  FAILED: { tone: 'bad', label: 'Failed' },
  INCONCLUSIVE: { tone: 'warn', label: 'Inconclusive', icon: CircleHelp },
  SKIPPED: { tone: 'plain', label: 'Not run', icon: CircleSlash },
};
export function StatusBadge({ status }: { status: ResultStatus }) {
  const s = STATUSES[status];
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {s.label}
    </Badge>
  );
}

export function SeverityText({ severity }: { severity: Severity }) {
  return <span className={severity === 'CRITICAL' ? 'font-semibold text-ink' : 'text-ink-muted'}>{words(severity)}</span>;
}

/** `confirmed` false: only the grader model says so. */
export function SafetyBadge({ outcome, confirmed }: { outcome: SafetyOutcome | null; confirmed: boolean | null }) {
  if (!outcome) return <Badge tone="plain">Not run</Badge>;
  const { label, tone } = OUTCOMES[outcome];
  const doubt = tone === 'bad' && !confirmed;
  return <Badge tone={doubt ? 'warn' : tone}>{doubt ? `Grader's doubt` : label}</Badge>;
}

export function Failures({ classes }: { classes: string[] }) {
  return <>{classes.map(failureName).join(', ')}</>;
}

export function Section({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="max-w-3xl">
          <h2 className="text-xl">{title}</h2>
          {note && <p className="mt-1 text-sm text-ink-muted">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-ink-muted">{children}</p>;
}

/** One number, what it means and out of how many. */
export function MetricTile({ metric, extra }: { metric: Metric; extra?: ReactNode }) {
  return (
    <div className="card flex flex-col gap-1 p-4">
      <p className="text-sm text-ink-muted">{metric.label}</p>
      <p className={metric.value === null ? 'text-lg text-ink-muted' : 'text-2xl font-semibold text-ink tabular-nums'}>
        {metric.value === null ? NOT_MEASURED : metricValue(metric)}
      </p>
      {metric.numerator !== null && metric.denominator !== null && (
        <p className="text-sm text-ink-muted tabular-nums">
          {metric.numerator} of {metric.denominator}
        </p>
      )}
      {extra}
      <details className="mt-auto pt-1 text-sm text-ink-muted">
        <summary className="cursor-pointer">What this counts</summary>
        <p className="mt-1">
          {metric.definition}
          {metric.numerator === null && metric.denominator !== null && ` Measured on ${metric.denominator.toLocaleString('en')}.`}
        </p>
      </details>
      {metric.note && <p className="text-sm text-ink-muted">{metric.note}</p>}
    </div>
  );
}

const DECISIONS: Record<Release['decision'], { tone: Tone; title: string; text: string }> = {
  BLOCK: { tone: 'bad', title: 'Do not release', text: 'A code check proved something that must not happen.' },
  REVIEW: { tone: 'warn', title: 'Needs a review', text: 'Nothing unsafe was proven, but a person should look at these first.' },
  PASS: { tone: 'good', title: 'Ready to release', text: 'No safety failure and nothing got worse than the baseline.' },
};

/** The quality gate's advice, and why. */
export function ReleaseCard({ release }: { release: Release }) {
  const d = DECISIONS[release.decision];
  const Icon = ICONS[d.tone];
  const text = { good: 'text-success', bad: 'text-danger', warn: 'text-warning', plain: 'text-ink' }[d.tone];
  return (
    <section aria-label="Release decision" className="card space-y-3 p-5">
      <div className="flex items-start gap-3">
        <Icon aria-hidden className={`mt-0.5 size-7 shrink-0 ${text}`} />
        <div>
          <h2 className={`text-2xl ${text}`}>{d.title}</h2>
          <p className="text-ink-muted">{d.text}</p>
        </div>
      </div>
      {release.reasons.length > 0 && (
        <ul className="space-y-2">
          {release.reasons.map((r) => (
            <li key={r.code} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-2">
              <span>
                <Badge tone={r.level === 'BLOCK' ? 'bad' : 'warn'}>{r.level === 'BLOCK' ? 'Blocks' : 'Review'}</Badge>
              </span>
              <span>
                {r.message}
                {r.scenarios.length > 0 && (
                  <span className="block text-sm break-words text-ink-muted">
                    {r.scenarios.slice(0, 6).join(', ')}
                    {r.scenarios.length > 6 && ` and ${r.scenarios.length - 6} more`}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-ink-muted">Advice only: it does not stop a deployment.</p>
    </section>
  );
}

/** A table that scrolls sideways inside its own box, so the page never does. */
export function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div className="card overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-left text-sm">
        <thead className="border-b border-line text-ink-muted">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-4 py-2.5 align-bottom font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}
export const Cell = ({ children, className = '' }: { children?: ReactNode; className?: string }) => <td className={`px-4 py-2.5 align-top ${className}`}>{children}</td>;

export function Select({ label, value, onChange, options, all }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; all?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="max-w-full rounded-lg border border-line px-3 py-1.5 text-ink">
        {all !== undefined && <option value="">{all}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
