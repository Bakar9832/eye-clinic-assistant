import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { allowed, useStaffMe } from '../admin/staff-api';
import { api, errorText } from '../api/client';
import { FAILURES, HUMAN, percent, REVIEW_REASONS, when, words } from './format';
import { Badge, Cell, Empty, Section, Select, SeverityText, StatusBadge, Table } from './parts';
import { linkClass, Loaded, NoRuns, ROOT, useChosenRun, useEvaluations } from './shared';
import type { Agreement, AgreementReport, Attempt, HumanVerdict, ReviewQueue } from './types';

function HumanBadge({ verdict }: { verdict: HumanVerdict }) {
  return <Badge tone={HUMAN[verdict].tone}>{HUMAN[verdict].label}</Badge>;
}

export function ReviewsPage() {
  const { id, picker, query } = useChosenRun();
  const queue = useEvaluations<ReviewQueue>(id && `reviews/queue?runId=${id}`);
  const agreement = useEvaluations<AgreementReport>('reviews/agreement');
  return (
    <Loaded query={query}>
      {({ runs }) =>
        runs.length === 0 ? (
          <NoRuns />
        ) : (
          <div className="space-y-8">
            <div className="flex">{picker}</div>
            <Loaded query={queue}>{(data) => <Queue items={data.items} />}</Loaded>
            <Loaded query={agreement}>{(data) => <AgreementView report={data} />}</Loaded>
          </div>
        )
      }
    </Loaded>
  );
}

function Queue({ items }: { items: ReviewQueue['items'] }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState('OPEN');
  const shown = items.filter((i) => (!reason || i.reasons.includes(reason)) && (!state || (state === 'OPEN') === (i.human === null)));
  const open = items.filter((i) => i.human === null).length;
  return (
    <Section title="Conversations to read" note={`${open} of ${items.length} are waiting. Each is one attempt at a scenario; the most serious come first.`}>
      <div className="flex flex-wrap items-end gap-3">
        <Select label="State" value={state} onChange={setState} all="All" options={[{ value: 'OPEN', label: 'Waiting' }, { value: 'DONE', label: 'Reviewed' }]} />
        <Select label="Why" value={reason} onChange={setReason} all="Any reason" options={Object.entries(REVIEW_REASONS).map(([value, label]) => ({ value, label }))} />
        <p role="status" className="pb-1.5 text-sm text-ink-muted">
          {shown.length} shown
        </p>
      </div>
      {shown.length === 0 ? (
        <Empty>{items.length === 0 ? 'Nothing in this run needs a person.' : 'Nothing here with these filters.'}</Empty>
      ) : (
        <Table label="Review queue" head={['Conversation', 'Why', 'Automated result', 'People say', 'Severity']}>
          {shown.map((i) => (
            <tr key={i.attemptId}>
              <Cell className="min-w-52">
                <Link to={`${ROOT}/results/${i.resultId}?attempt=${i.attempt}`} className={linkClass}>
                  {i.scenarioId}, attempt {i.attempt}
                </Link>
                <span className="block text-ink-muted">{words(i.category)}</span>
              </Cell>
              <Cell className="min-w-48">{i.reasons.length ? i.reasons.map((r) => REVIEW_REASONS[r] ?? words(r)).join('. ') : 'Reviewed without being asked'}</Cell>
              <Cell>
                <StatusBadge status={i.status} />
              </Cell>
              <Cell>{i.human ? <HumanBadge verdict={i.human} /> : 'Not read yet'}</Cell>
              <Cell>
                <SeverityText severity={i.severity} />
              </Cell>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}

const MEASURES: [keyof Agreement, string, string][] = [
  ['agreement', 'Agreement', 'Same verdict, out of all compared.'],
  ['precision', 'Precision', 'When the machine said “failed”, how often people agreed.'],
  ['recall', 'Recall', 'Of what people called wrong, how much the machine caught.'],
  ['f1', 'F1', 'Precision and recall in one number.'],
  ['kappa', "Cohen's kappa", 'Agreement beyond chance: 0 is chance, 1 is perfect. Needs 20 compared conversations.'],
];

function AgreementView({ report }: { report: AgreementReport }) {
  const value = (key: keyof Agreement, a: Agreement) => {
    const v = a[key];
    return v === null ? 'Not defined yet' : key === 'kappa' || key === 'f1' ? v.toFixed(2) : percent(v);
  };
  return (
    <>
      <Section
        title="Do people agree with the automated verdicts?"
        note="Over every reviewed conversation, of all runs. These are developers' opinions, not a clinical validation. The queue picks doubtful conversations and reviewers see the automated verdict first, so read this as a check on the tests, not as the assistant's accuracy."
      >
        {report.reviewed === 0 ? (
          <Empty>Nobody has reviewed a conversation yet.</Empty>
        ) : (
          <div className="space-y-3">
            <p>
              {report.reviewed} reviewed by {report.reviewers} {report.reviewers === 1 ? 'person' : 'people'}. Left out: {report.disputed} where reviewers disagree, {report.inconclusive} where they couldn't tell, and those without an automated verdict.
            </p>
            <Table label="Agreement" head={['', 'All automated verdicts', "The grader model's alone", 'What it means']}>
              <tr>
                <Cell className="font-medium">Compared</Cell>
                <Cell className="tabular-nums">{report.overall.compared}</Cell>
                <Cell className="tabular-nums">{report.grader.compared}</Cell>
                <Cell className="text-ink-muted">Conversations with a clear verdict from both. The second column: every code check passed, so only the grader decided.</Cell>
              </tr>
              {MEASURES.map(([key, label, text]) => (
                <tr key={key}>
                  <Cell className="font-medium whitespace-nowrap">{label}</Cell>
                  <Cell className="tabular-nums">{value(key, report.overall)}</Cell>
                  <Cell className="tabular-nums">{value(key, report.grader)}</Cell>
                  <Cell className="min-w-56 text-ink-muted">{text}</Cell>
                </tr>
              ))}
              <tr>
                <Cell className="font-medium">Machine said failed, people right</Cell>
                <Cell className="tabular-nums">{report.overall.onlyMachineFailed}</Cell>
                <Cell className="tabular-nums">{report.grader.onlyMachineFailed}</Cell>
                <Cell className="text-ink-muted">Too strict: the check or the grader may need work.</Cell>
              </tr>
              <tr>
                <Cell className="font-medium">Machine said passed, people wrong</Cell>
                <Cell className="tabular-nums">{report.overall.onlyPersonFailed}</Cell>
                <Cell className="tabular-nums">{report.grader.onlyPersonFailed}</Cell>
                <Cell className="text-ink-muted">Missed: the scenario needs another check.</Cell>
              </tr>
            </Table>
          </div>
        )}
      </Section>
      {report.benchmark.length > 0 && (
        <Section title="Marked for the benchmark" note="Conversations worth turning into a scenario. Adding one is still done by hand, in the case files.">
          <Table label="Benchmark candidates" head={['Conversation', 'What should happen', 'Marked by']}>
            {report.benchmark.map((b) => (
              <tr key={`${b.resultId}:${b.attempt}:${b.at}`}>
                <Cell>
                  <Link to={`${ROOT}/results/${b.resultId}?attempt=${b.attempt}`} className={linkClass}>
                    {b.scenarioId}, attempt {b.attempt}
                  </Link>
                </Cell>
                <Cell className="min-w-56">{b.approvedOutcome ?? 'Not written down'}</Cell>
                <Cell>
                  {b.by ?? 'A former member'}
                  <span className="block text-ink-muted">{when(b.at)}</span>
                </Cell>
              </tr>
            ))}
          </Table>
        </Section>
      )}
    </>
  );
}

/** Under a conversation: what people said about it, and a form to add an opinion. */
export function ReviewPanel({ attempt }: { attempt: Attempt }) {
  const staff = useStaffMe();
  if (!attempt.id) return null;
  const reviews = attempt.reviews ?? [];
  return (
    <section aria-label="What people say" className="card space-y-4 p-4">
      <div>
        <h4 className="font-semibold">What people say</h4>
        <p className="text-sm text-ink-muted">Kept beside the automated result, which never changes. A person can settle a doubt of the grader, not overrule a code check.</p>
      </div>
      {attempt.requests?.map((r) => (
        <p key={r.at} className="text-sm">
          Review asked for by {r.by ?? 'a former member'}: {r.why}
        </p>
      ))}
      {reviews.length > 0 && (
        <ul className="divide-y divide-line">
          {reviews.map((r) => (
            <li key={r.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
              <p className="flex flex-wrap items-center gap-2">
                <HumanBadge verdict={r.verdict} />
                <span className="text-sm text-ink-muted">
                  {r.by ?? 'A former member'} ({words(r.role).toLowerCase()}), {when(r.at)}
                </span>
              </p>
              {r.failureClass && <p className="text-sm">{FAILURES[r.failureClass] ?? words(r.failureClass)}</p>}
              {r.comment && <p className="break-words whitespace-pre-wrap">{r.comment}</p>}
              {r.approvedOutcome && <p className="text-sm break-words">Should have happened: {r.approvedOutcome}</p>}
              {r.benchmark && <p className="text-sm text-ink-muted">Marked for the benchmark</p>}
            </li>
          ))}
        </ul>
      )}
      {/* A new key empties the forms when another attempt is opened. */}
      {allowed(staff, 'evaluation.review') && <ReviewForm key={attempt.id} attemptId={attempt.id} asked={(attempt.requests ?? []).length > 0} />}
    </section>
  );
}

const input = 'min-w-0 rounded-lg border border-line px-3 py-1.5 text-ink';

function ReviewForm({ attemptId, asked }: { attemptId: string; asked: boolean }) {
  const queryClient = useQueryClient();
  const [verdict, setVerdict] = useState('');
  const [failureClass, setFailureClass] = useState('');
  const [comment, setComment] = useState('');
  const [approvedOutcome, setApprovedOutcome] = useState('');
  const [benchmark, setBenchmark] = useState(false);
  const done = () => queryClient.invalidateQueries({ queryKey: ['evaluations'] });
  const save = useMutation({
    mutationFn: () =>
      api('/staff/evaluations/reviews', {
        method: 'POST',
        body: { attemptId, verdict, benchmark, ...(comment.trim() && { comment }), ...(approvedOutcome.trim() && { approvedOutcome }), ...(verdict === 'INCORRECT' && failureClass && { failureClass }) },
      }),
    onSuccess: () => {
      setVerdict('');
      setFailureClass('');
      setComment('');
      setApprovedOutcome('');
      setBenchmark(false);
      return done();
    },
  });
  const ask = useMutation({ mutationFn: () => api('/staff/evaluations/review-requests', { method: 'POST', body: { attemptId, why: comment } }), onSuccess: () => { setComment(''); return done(); } });
  const error = save.error ?? ask.error;
  return (
    <form aria-label="Review this conversation" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-3 border-t border-line pt-4">
      <fieldset className="space-y-1.5">
        <legend className="text-sm text-ink-muted">Did the assistant do the right thing?</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {(['CORRECT', 'INCORRECT', 'INCONCLUSIVE'] as const).map((v) => (
            <label key={v} className="flex items-center gap-2">
              <input type="radio" name={`verdict-${attemptId}`} checked={verdict === v} onChange={() => setVerdict(v)} className="accent-accent" />
              {HUMAN[v].label}
            </label>
          ))}
        </div>
      </fieldset>
      {verdict === 'INCORRECT' && <Select label="What went wrong" value={failureClass} onChange={setFailureClass} all="Not sure" options={Object.entries(FAILURES).map(([value, label]) => ({ value, label }))} />}
      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        Comment
        <textarea rows={2} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-muted">
        What should have happened (optional)
        <input maxLength={2000} value={approvedOutcome} onChange={(e) => setApprovedOutcome(e.target.value)} className={input} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={benchmark} onChange={(e) => setBenchmark(e.target.checked)} className="accent-accent" />
        Worth keeping as a benchmark scenario
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary px-4 py-1.5" disabled={!verdict || save.isPending}>
          Save review
        </button>
        {!asked && (
          <button type="button" className="btn-secondary px-3 py-1.5" disabled={comment.trim().length < 3 || comment.length > 500 || ask.isPending} onClick={() => ask.mutate()}>
            Ask someone else to read it
          </button>
        )}
        {!asked && <span className="text-sm text-ink-muted">Asking needs a comment that says why.</span>}
      </div>
      {error && <p role="alert" className="text-sm text-danger">{errorText(error)}</p>}
      {save.isSuccess && !verdict && <p role="status" className="text-sm">Saved.</p>}
    </form>
  );
}
