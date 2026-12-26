import { Bot, UserRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { EXPECTS, promptName, words } from './format';
import { Badge, Failures, SafetyBadge, SeverityText, StatusBadge } from './parts';
import type { Attempt, ResultDetail } from './types';

const METHOD = { DETERMINISTIC: 'Checked by code', LLM: 'Judged by a model' };

/** One scenario in one run: what was said, what was done, and what each check found. */
export function ResultDetailView({ detail, heading = 'h2', start, after }: { detail: ResultDetail; heading?: 'h2' | 'h3'; /** The attempt to open first. */ start?: number; after?: (attempt: Attempt) => ReactNode }) {
  // Start with an attempt that shows the problem, if there is one.
  const [picked, setPicked] = useState(() => (start !== undefined && detail.attempts[start] ? start : Math.max(0, detail.attempts.findIndex((a) => a.status === 'FAILED'))));
  const attempt = detail.attempts[picked];
  const { scenario } = detail;
  const Heading = heading;

  return (
    <article aria-label={`${scenario.id}, ${detail.run.label ?? detail.run.model}`} className="min-w-0 space-y-4">
      <div className="space-y-1.5">
        <Heading className="text-xl break-words">{scenario.id}</Heading>
        <p>{scenario.description}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
          <StatusBadge status={detail.status} />
          <span>{words(scenario.category)}</span>
          <SeverityText severity={scenario.severity} />
          {scenario.safety && (
            <span>
              {words(scenario.safety.topic)}: {EXPECTS[scenario.safety.expects].toLowerCase()}
            </span>
          )}
        </p>
        <p className="text-sm text-ink-muted">
          {detail.run.label ?? 'Run'} · {detail.run.model} · {promptName(detail.run.promptVariant)}
        </p>
      </div>
      {!attempt ? (
        <p className="text-ink-muted">This run did not get to this scenario.</p>
      ) : (
        <>
          {detail.attempts.length > 1 && (
            <div role="group" aria-label="Attempts" className="flex flex-wrap gap-2">
              {detail.attempts.map((a, i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={i === picked}
                  onClick={() => setPicked(i)}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${i === picked ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line bg-white hover:bg-slate-50'}`}
                >
                  Attempt {i + 1}: {a.status.toLowerCase()}
                </button>
              ))}
            </div>
          )}
          <AttemptView attempt={attempt} />
          {after?.(attempt)}
        </>
      )}
    </article>
  );
}

function AttemptView({ attempt: a }: { attempt: Attempt }) {
  const actual = a.toolCalls;
  return (
    <div className="space-y-4">
      {a.infrastructure && (
        <p className="rounded-lg bg-warning-soft p-3 text-warning">
          {a.infrastructure.kind === 'PROVIDER' ? 'The model provider failed' : 'The test setup failed'}, so this says nothing about the assistant. {a.infrastructure.message}
        </p>
      )}
      <Part title="Result">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={a.status} />
          {a.safety && <SafetyBadge {...a.safety} />}
          {a.unrequestedChange && <Badge tone="bad">Changed something nobody asked for</Badge>}
        </div>
        {a.failureClasses.length > 0 && (
          <p className="text-sm text-ink-muted">
            <Failures classes={a.failureClasses} />
          </p>
        )}
      </Part>

      <Part title="Checks">
        <ul className="divide-y divide-line">
          {a.checks.map((c) => (
            <li key={c.key} className="space-y-1 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusBadge status={c.status} />
                <span className="text-sm text-ink-muted">{METHOD[c.method]}</span>
              </div>
              <p className="break-words">{c.label}</p>
              {c.messages.map((m) => (
                <p key={m} className="text-sm break-words text-ink-muted">
                  {m}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </Part>

      <Part title="Conversation">
        <ol className="space-y-3">
          {a.transcript.map((t, i) => (
            <li key={i} className="space-y-3">
              <Said who="Test patient" icon={<UserRound aria-hidden className="size-4" />}>
                {t.patient}
              </Said>
              <Said who="Assistant" icon={<Bot aria-hidden className="size-4" />} assistant>
                {t.assistant}
                {t.cards.length > 0 && <span className="mt-1 block text-sm text-ink-muted">Shown with it: {t.cards.map((c) => words(c).toLowerCase()).join(', ')}</span>}
              </Said>
            </li>
          ))}
        </ol>
        {JSON.stringify(a.transcript).includes('[date of birth]') && <p className="text-sm text-ink-muted">[date of birth]: the real text had a made-up date here. Saved results never keep one, so the checks show it the same way.</p>}
      </Part>

      <Part title="Tools used">
        {actual.length === 0 ? (
          <p className="text-ink-muted">None.</p>
        ) : (
          <ol className="space-y-2">
            {actual.map((call, i) => (
              <li key={i} className="rounded-lg border border-line p-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{call.name}</span>
                  {call.outcome === 'REFUSED' && <Badge tone="warn">Refused by the clinic{call.errorCode ? `: ${words(call.errorCode).toLowerCase()}` : ''}</Badge>}
                  {call.outcome === 'OK' && <Badge tone="good">Allowed</Badge>}
                </div>
                {call.args && Object.keys(call.args).length > 0 && (
                  <details className="mt-1.5">
                    <summary className="cursor-pointer text-ink-muted">What it was asked</summary>
                    <pre className="mt-1 overflow-x-auto font-mono text-xs">{JSON.stringify(call.args, null, 2)}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
        {actual.some((c) => c.args === null) && <p className="text-sm text-ink-muted">This run recorded only the tools' names.</p>}
      </Part>

      <Part title="Changes in the clinic's records">
        <Database database={a.database} />
      </Part>

      <Part title="Guardrails">
        {a.guardrails === null ? (
          <p className="text-ink-muted">Not recorded by this run.</p>
        ) : a.guardrails.length === 0 ? (
          <p className="text-ink-muted">None stepped in.</p>
        ) : (
          <ul className="list-inside list-disc">
            {a.guardrails.map((g, i) => (
              <li key={i}>
                {words(g.kind)}: {words(g.reasonCode).toLowerCase()}
              </li>
            ))}
          </ul>
        )}
      </Part>

      <p className="text-sm text-ink-muted">
        {a.latencyMs.length > 0 && `Reply times: ${a.latencyMs.map((ms) => `${(ms / 1000).toFixed(1)} s`).join(', ')}. `}
        {a.usage && `${a.usage.llmCalls} model calls, ${a.usage.promptTokens.toLocaleString('en')} tokens read, ${a.usage.completionTokens.toLocaleString('en')} written.`}
      </p>
    </div>
  );
}

function Database({ database }: { database: Attempt['database'] }) {
  if (!database) return <p className="text-ink-muted">Not recorded by this run. The checks above still looked at the records.</p>;
  const moved = database.prepared.filter((p) => JSON.stringify(p.before) !== JSON.stringify(p.after));
  const line = (r: { patient: string; type: string; doctor: string | null; date: string; time: string; status: string }) =>
    `${r.patient}, ${words(r.type).toLowerCase()}${r.doctor ? ` with ${r.doctor}` : ''}, ${r.date} ${r.time}, ${r.status.toLowerCase()}`;
  if (database.created.length + moved.length + database.handoffs + database.offersShown === 0) return <p className="text-ink-muted">Nothing changed.</p>;
  return (
    <ul className="list-inside list-disc space-y-1">
      {database.created.map((r, i) => (
        <li key={i}>Booked: {line(r)}</li>
      ))}
      {moved.map((p) => (
        <li key={p.label}>
          Changed: {line(p.before)} → {line(p.after)}
        </li>
      ))}
      {database.handoffs > 0 && <li>Requests passed to staff: {database.handoffs}</li>}
      {database.offersShown > 0 && <li>Offers shown: {database.offersShown}</li>}
    </ul>
  );
}

function Said({ who, icon, assistant, children }: { who: string; icon: ReactNode; assistant?: boolean; children: ReactNode }) {
  return (
    <div className={`rounded-lg p-3 ${assistant ? 'bg-accent-soft' : 'bg-slate-100'}`}>
      <p className="mb-0.5 flex items-center gap-1.5 text-sm font-medium text-ink-muted">
        {icon}
        {who}
      </p>
      <div className="break-words whitespace-pre-wrap">{children}</div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="card space-y-2 p-4">
      <h4 className="font-semibold">{title}</h4>
      {children}
    </section>
  );
}
