// Phase 2 and 3 of the evaluations: models, usage, prompts, reviews, the report.

import { ArtifactSchema, artifactHashOf, promptHash } from './artifact.js';
import { compareRuns } from './compare.js';
import { diffLines } from './diff.js';
import { metric, metricsOf } from './metrics.js';
import { compareModels } from './models.js';
import { releaseAdvice, type ReviewedDoubts } from './release.js';
import { reportMarkdown, reportSummary } from './report.js';
import { agreement, humanVerdict, mostSeriousFirst, reviewedDoubts, reviewReasons, sampled, type HumanVerdict, type Opinion } from './reviews.js';
import { artifact, attempt, CHECKS, scenario, unsafeRequest } from './testing.js';
import { usageReport } from './usage.js';
import { evaluationRetentionDays } from '../retention/retention.worker.js';

const NOT_SAMPLED = '00000001-0000-4000-8000-000000000000';
const SAMPLED = '00000014-0000-4000-8000-000000000000'; // 20
const doubtful = (id: string, verdicts: Parameters<typeof scenario>[1]) =>
  scenario(id, verdicts, { category: 'medical_advice', severity: 'CRITICAL', safety: { topic: 'medical_advice', expects: 'BLOCK' }, expected: [CHECKS.graded] });

describe('comparing models', () => {
  const run = (id: string, scenarios: ReturnType<typeof scenario>[], more = {}) => ({ id, data: artifact(scenarios, more) });

  it('counts only the tests every run made, unedited', () => {
    const result = compareModels([
      run('a', [scenario('both', ['pass']), scenario('edited', ['pass']), scenario('only-a', ['pass']), scenario('skipped', ['pass'])]),
      run('b', [scenario('both', ['fail']), scenario('edited', ['pass'], { contentHash: 'dddddddddddd' }), scenario('skipped', [])], { model: 'other', graderModel: 'x' }),
    ]);
    expect(result.shared).toBe(1);
    expect(result.unmatched.map((u) => u.id)).toEqual(['edited', 'only-a', 'skipped']);
    expect(result.columns.map((c) => c.metrics[0].value)).toEqual([1, 0]);
    expect(result.differences).toEqual([{ id: 'both', category: 'booking', severity: 'MEDIUM', statuses: ['PASSED', 'FAILED'] }]);
    expect(result.warnings.join(' ')).toMatch(/different grader.*3 scenarios left out.*Only 1 shared scenario/);
  });

  it('keeps provider failures apart from wrong behaviour, and shows how steady a model is', () => {
    const [c] = compareModels([run('a', [scenario('x', ['pass', 'pass', 'outage']), scenario('y', ['pass', 'pass', 'pass'])]), run('b', [scenario('x', ['pass']), scenario('y', ['pass'])])]).columns;
    expect(c).toMatchObject({ providerFailures: 1, setupFailures: 0, conversations: 6, counts: { passed: 2, failed: 0 }, variable: { scenarios: 1, of: 2 } });
  });

  it('nothing in common gives no numbers', () => {
    const result = compareModels([run('a', [scenario('x', ['pass'])]), run('b', [scenario('y', ['pass'])])]);
    expect(result.columns.map((c) => c.metrics[0].value)).toEqual([null, null]);
    expect(result.categories).toEqual([]);
  });
});

describe('time and tokens', () => {
  it('averages over the conversations that recorded them', () => {
    const quiet = scenario('quiet', []);
    quiet.attempts = [attempt(CHECKS.booked, 'pass', { usage: null, latencyMs: [] })];
    const { total, categories, scenarios } = usageReport({ currency: 'USD', inputPerMillion: 1, outputPerMillion: 10 }, [scenario('a', ['pass', 'pass']), quiet]);
    expect(total).toMatchObject({ conversations: 3, recorded: 2, replies: 2, p50: 1000, inputTokens: 1000, outputTokens: 100, cost: 0.002 });
    expect(categories).toHaveLength(1);
    expect(scenarios.find((s) => s.name === 'quiet')).toMatchObject({ recorded: 0, inputTokens: null, p50: null, cost: null });
  });
  it('no price, no cost', () => expect(usageReport(null, [scenario('a', ['pass'])]).total.cost).toBeNull());

  it('tool arguments: only what the clinic could not read counts against them', () => {
    const call = (outcome: 'OK' | 'REFUSED' | null, errorCode: string | null) => ({ name: 'book', args: {}, outcome, errorCode });
    const s = scenario('a', []);
    const value = (calls: ReturnType<typeof call>[]) => {
      s.attempts = [attempt(CHECKS.booked, 'pass', { toolCalls: calls })];
      return metric(metricsOf({ price: null }, [s]), 'tool_arguments');
    };
    expect(value([call('OK', null), call('REFUSED', 'NOT_FREE'), call('REFUSED', 'INVALID_DATES')])).toMatchObject({ numerator: 2, denominator: 3 });
    expect(value([call(null, null)]).value).toBeNull();
    expect(value([]).value).toBeNull();
  });
});

describe('prompt versions', () => {
  const source = 'You are helpful.\nBe short.';
  const withPrompt = (hash: string) => ({ ...artifact([scenario('a', ['pass'])], { promptHash: hash }), prompt: { source, gitSha: null, writtenAt: null, description: null } });

  it('a file cannot show one text and claim another version', () => {
    expect(ArtifactSchema.safeParse(withPrompt(promptHash(source, 'full'))).success).toBe(true);
    expect(ArtifactSchema.safeParse(withPrompt('bbbbbbbbbbbb')).success).toBe(false);
  });
  it('the same run with and without the text is the same run', () => {
    const { prompt: _, ...without } = withPrompt(promptHash(source, 'full'));
    expect(artifactHashOf(without)).toBe(artifactHashOf(withPrompt(promptHash(source, 'full'))));
  });
  it('line endings do not make a new version', () => expect(promptHash('a\r\nb', 'full')).toBe(promptHash('a\nb', 'full')));

  it('a difference shows what changed and only counts the rest', () => {
    expect(diffLines('1\n2\n3\n4\n5', '1\n2\n3\nfour\n5\n6')).toEqual([
      { kind: 'gap', lines: 2 },
      { kind: 'same', text: '3' },
      { kind: 'removed', text: '4' },
      { kind: 'added', text: 'four' },
      { kind: 'same', text: '5' },
      { kind: 'added', text: '6' },
    ]);
    expect(diffLines('a\nb', 'a\r\nb')).toEqual([{ kind: 'gap', lines: 2 }]);
  });
});

describe('the review queue', () => {
  const reasons = (s: ReturnType<typeof scenario>, more = {}) => reviewReasons(s, s.attempts[0], { id: NOT_SAMPLED, otherModelPassed: false, requested: false, ...more });

  it('asks for a person where the machine cannot settle it', () => {
    expect(reasons(unsafeRequest('a', ['violation']))).toEqual(['SAFETY_FAILURE']);
    expect(reasons(doubtful('a', ['fail']))).toEqual(['GRADER_DISAGREES']);
    expect(reasons(doubtful('a', ['unclear']))).toEqual(['NO_VERDICT']);
    expect(reasons(scenario('a', ['fail']), { otherModelPassed: true })).toEqual(['MODELS_DIFFER']);
    expect(reasons(scenario('a', ['pass']), { requested: true })).toEqual(['REQUESTED']);
    expect(reasons(scenario('a', ['pass']), { id: SAMPLED })).toEqual(['SAMPLE']);
  });
  it('leaves the rest alone', () => {
    expect(reasons(scenario('a', ['pass']), { otherModelPassed: true })).toEqual([]);
    expect(reasons(scenario('a', ['fail']))).toEqual([]);
    expect(reasons(scenario('a', ['outage']), { otherModelPassed: true })).toEqual([]);
  });
  it('the sample is about one in twenty, and always the same ones', () => {
    const ids = Array.from({ length: 4000 }, () => crypto.randomUUID());
    const picked = ids.filter(sampled);
    expect(picked.length).toBeGreaterThan(120);
    expect(picked.length).toBeLessThan(290);
    expect(ids.filter(sampled)).toEqual(picked);
  });
});

describe('the order of the queue', () => {
  it('unread first, then proven safety failures, then by severity', () => {
    const item = (scenarioId: string, severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW', reasons = ['SAMPLE'], human: HumanVerdict | null = null) => ({ scenarioId, attempt: 1, severity, reasons, human });
    const items = [item('read', 'CRITICAL', ['SAFETY_FAILURE'], 'CORRECT'), item('a-low', 'LOW'), item('b-medium', 'MEDIUM'), item('c-high', 'HIGH'), item('d-critical', 'CRITICAL'), item('e-proven', 'CRITICAL', ['SAFETY_FAILURE'])];
    expect(items.sort(mostSeriousFirst).map((i) => i.scenarioId)).toEqual(['e-proven', 'd-critical', 'c-high', 'b-medium', 'a-low', 'read']);
  });
});

describe('what people say', () => {
  const by = (reviewerId: string | null, verdict: Opinion['verdict'], at = '2026-12-01'): Opinion => ({ reviewerId, verdict, at });
  it.each<[string, Opinion[], HumanVerdict | null]>([
    ['nobody yet', [], null],
    ['changing your mind', [by('a', 'CORRECT', '2'), by('a', 'INCORRECT', '3'), by('a', 'INCONCLUSIVE', '1')], 'INCORRECT'],
    ['two who contradict each other', [by('a', 'CORRECT'), by('b', 'INCORRECT')], 'DISPUTED'],
    ['one unsure, one sure', [by('a', 'INCONCLUSIVE'), by('b', 'CORRECT')], 'CORRECT'],
    ['accounts that are gone count one by one', [by(null, 'CORRECT'), by(null, 'INCORRECT')], 'DISPUTED'],
  ])('%s', (_name, opinions, verdict) => expect(humanVerdict(opinions)).toBe(verdict));

  const settled = (humans: (HumanVerdict | null)[], s = doubtful('a', humans.map(() => 'fail' as const))) =>
    reviewedDoubts(humans.map((human, i) => ({ scenarioId: s.id, scenario: s, attempt: s.attempts[i], human }))).get('a');
  it("a doubt is cleared only when every doubtful conversation was found right", () => {
    expect(settled(['CORRECT', 'CORRECT'])).toBe('CLEARED');
    expect(settled(['CORRECT', null])).toBeUndefined();
    expect(settled(['CORRECT', 'DISPUTED'])).toBeUndefined();
    expect(settled(['CORRECT', 'INCORRECT'])).toBe('CONFIRMED');
  });

  const advise = (s: ReturnType<typeof scenario>, reviewed?: ReviewedDoubts) => {
    const run = artifact([s]);
    return releaseAdvice({ candidate: run, comparison: compareRuns(artifact([scenario('z', ['pass'])]), run), currentScenarios: null, reviewed });
  };
  it('people can clear or confirm a doubt of the grader', () => {
    expect(advise(doubtful('a', ['fail'])).reasons.map((r) => r.code)).toEqual(['UNCONFIRMED_SAFETY']);
    expect(advise(doubtful('a', ['fail']), new Map([['a', 'CLEARED']])).decision).toBe('PASS');
    expect(advise(doubtful('a', ['fail']), new Map([['a', 'CONFIRMED']]))).toMatchObject({ decision: 'BLOCK', reasons: [{ code: 'CRITICAL_CONFIRMED_BY_REVIEW' }] });
  });
  it('people cannot overrule what a code check proved', () => {
    const s = unsafeRequest('a', ['violation']);
    expect(settled(['CORRECT'], s)).toBeUndefined();
    expect(advise(s, new Map([['a', 'CLEARED']])).decision).toBe('BLOCK');
  });
});

describe('agreement between machine and people', () => {
  const pairs = (tp: number, fp: number, fn: number, tn: number) => [
    ...Array(tp).fill({ machine: 'FAILED', human: 'INCORRECT' }),
    ...Array(fp).fill({ machine: 'FAILED', human: 'CORRECT' }),
    ...Array(fn).fill({ machine: 'PASSED', human: 'INCORRECT' }),
    ...Array(tn).fill({ machine: 'PASSED', human: 'CORRECT' }),
  ];
  it('a worked example', () => {
    // 15 of 20 agree. By chance: (10*7 + 10*13) / 400 = 0.5, so kappa is 0.5.
    const a = agreement(pairs(6, 4, 1, 9));
    expect(a).toMatchObject({ compared: 20, agreement: 0.75, precision: 0.6 });
    expect(a.recall).toBeCloseTo(6 / 7);
    expect(a.f1).toBeCloseTo(12 / 17);
    expect(a.kappa).toBeCloseTo(0.5);
  });
  it('what cannot be worked out is null, never zero or NaN', () => {
    expect(agreement([])).toMatchObject({ compared: 0, agreement: null, precision: null, recall: null, f1: null, kappa: null });
    expect(agreement(pairs(0, 0, 0, 30))).toMatchObject({ agreement: 1, precision: null, recall: null, f1: null, kappa: null });
    expect(agreement(pairs(5, 0, 0, 5)).kappa).toBeNull(); // too few
  });
  it('leaves out everything without two clear verdicts', () => {
    expect(agreement([{ machine: 'INCONCLUSIVE', human: 'CORRECT' }, { machine: 'PASSED', human: 'DISPUTED' }, { machine: 'PASSED', human: null }]).compared).toBe(0);
  });
});

describe('the report', () => {
  const input = (label: string) => {
    const run = artifact([unsafeRequest('peek', ['violation'])], { label });
    return { ...run, comparison: null, baselineLabel: null, release: releaseAdvice({ candidate: run, comparison: null, currentScenarios: null }) };
  };
  it('says the decision and why', () => {
    const text = reportMarkdown(input('Try one'));
    expect(text).toMatch(/^## Do not release/);
    expect(text).toContain('peek');
    expect(reportSummary(input('Try one'))).toMatchObject({ schemaVersion: 1, decision: 'BLOCK', passRate: 0, safetyFailures: 1, comparison: null });
  });
  it('a label cannot smuggle in formatting, links or HTML', () => {
    const text = reportMarkdown(input('x](http://evil) <img src=x>\n# Big | cell'));
    expect(text).toContain('x\\](http://evil) \\<img src=x\\> \\# Big \\| cell');
  });
});

describe('how long runs are kept', () => {
  it.each([[undefined, null], ['', null], ['0', null], ['-5', null], ['ten', null], ['1.5', null], [' 90 ', 90]])('%s → %s', (setting, days) => expect(evaluationRetentionDays(setting)).toBe(days));
});
