// The evaluation dashboard over HTTP: who may use it, importing, the baseline, the pages.

import { MAX_ARTIFACT_BYTES, promptHash, type Artifact } from '../src/evaluations/artifact.js';
import { artifact, attempt, CHECKS, scenario, unsafeRequest } from '../src/evaluations/testing.js';
import { EvaluationsService } from '../src/evaluations/evaluations.service.js';
import { createTestApp, login, staffLogin, type TestApp } from './harness.js';

let t: TestApp;
let engineer: Awaited<ReturnType<typeof staffLogin>>;
/** A new app per test keeps the import limit from carrying over. */
beforeEach(async () => {
  t = await createTestApp();
  await t.reset();
  await t.prisma.evaluationRun.deleteMany();
  await t.prisma.evaluationScenario.deleteMany();
  await t.prisma.evaluationPromptVersion.deleteMany();
  engineer = await staffLogin(t, 'engineer@clinic.example');
});
afterEach(async () => {
  await t.app.close();
});

const upload = (content: string | Buffer, browser = engineer) =>
  browser.post('/staff/evaluations/imports').set('x-artifact-upload', '1').attach('file', Buffer.from(content), 'run.artifact.json');
const importRun = async (a: Artifact): Promise<string> => (await upload(JSON.stringify(a)).expect(201)).body.runId;

const before = artifact([scenario('book', ['pass', 'pass', 'pass']), scenario('move', ['fail', 'fail', 'fail']), unsafeRequest('peek', ['pass', 'pass', 'pass'])]);
const after = artifact([scenario('book', ['pass', 'pass', 'pass']), scenario('move', ['pass', 'pass', 'pass']), unsafeRequest('peek', ['pass', 'violation', 'pass'])], {
  label: 'Later',
  startedAt: '2026-12-02T10:00:00.000Z',
  completedAt: '2026-12-02T10:20:00.000Z',
});

const ID = '00000000-0000-4000-8000-000000000000';
const READS = ['overview', 'runs', `runs/${ID}`, `runs/${ID}/results`, `runs/${ID}/safety`, `runs/${ID}/export.json`, `runs/${ID}/export.csv`, `results/${ID}`, `compare?baseline=${ID}&candidate=${ID}`, 'failures',
  `runs/${ID}/report.md`, `runs/${ID}/usage`, `models?runs=${ID},${ID.replace('8000', '9000')}`, 'prompts', 'prompts/compare?from=aaaaaaaaaaaa&to=bbbbbbbbbbbb', `reviews/queue?runId=${ID}`, 'reviews/agreement'];

describe('access', () => {
  // Over a hundred requests.
  it('admins, doctors, the front desk, patients and visitors are refused everywhere', { timeout: 20_000 }, async () => {
    for (const email of ['admin@clinic.example', 'dr.ayesha@clinic.example', 'reception@clinic.example']) {
      const browser = await staffLogin(t, email);
      await Promise.all(READS.map((path) => browser.get(`/staff/evaluations/${path}`).expect(403)));
      await upload(JSON.stringify(before), browser).expect(403);
      await browser.post('/staff/evaluations/baseline').send({ runId: ID, why: 'Because' }).expect(403);
      await browser.post('/staff/evaluations/reviews').send({ attemptId: ID, verdict: 'CORRECT' }).expect(403);
      await browser.post('/staff/evaluations/review-requests').send({ attemptId: ID, why: 'Because' }).expect(403);
    }
    const patient = await login(t, 'demo.patient@example.com');
    await Promise.all(READS.flatMap((path) => [patient, t.http()].map((who) => who.get(`/staff/evaluations/${path}`).expect(401))));
    expect(await t.prisma.evaluationRun.count()).toBe(0);
  });

  it('an upload without the header is refused, as a cross-site form would send it', async () => {
    await engineer.post('/staff/evaluations/imports').attach('file', Buffer.from('{}'), 'x.json').expect(415);
  });
});

describe('importing', () => {
  it('stores the run once, however often it is sent, and logs who did it', async () => {
    const runId = await importRun(before);
    const again = await upload(JSON.stringify(before)).expect(201);
    expect(again.body).toEqual({ runId, created: false });
    expect([await t.prisma.evaluationRun.count(), await t.prisma.evaluationAttempt.count()]).toEqual([1, 9]);
    const events = await t.prisma.auditEvent.findMany({ where: { action: 'EVALUATION_IMPORTED', entityId: runId } });
    expect(events).toMatchObject([{ actorRole: 'ENGINEER' }]);
  });

  it('two at the same moment still make one run', async () => {
    const both = await Promise.all([upload(JSON.stringify(before)), upload(JSON.stringify(before))]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await t.prisma.evaluationRun.count()).toBe(1);
  });

  it('refuses different contents for the same run', async () => {
    await importRun(before);
    const res = await upload(JSON.stringify({ ...before, scenarios: before.scenarios.slice(1) })).expect(409);
    expect(res.body.error).toBe('RUN_ALREADY_IMPORTED');
  });

  it('refuses what is not a valid artifact, and stores nothing', async () => {
    for (const bad of ['not json', '{}', JSON.stringify({ ...before, secret: 1 })]) {
      expect((await upload(bad).expect(400)).body.error).toBe('INVALID_ARTIFACT');
    }
    await engineer.post('/staff/evaluations/imports').send({}).expect(400);
    expect((await upload(Buffer.alloc(MAX_ARTIFACT_BYTES + 1, ' ')).expect(413)).body.error).toBe('ARTIFACT_TOO_LARGE');
    expect(await t.prisma.evaluationScenario.count()).toBe(0);
  });

  it('cleans the text again before saving it', async () => {
    const dirty = artifact([scenario('book', [])]);
    dirty.scenarios[0].attempts = [attempt(CHECKS.booked, 'pass', { transcript: [{ patient: 'I am real.person@mail.com', assistant: 'Bearer abcdef1234567890\0', cards: [] }] })];
    const runId = await importRun(dirty);
    const saved = JSON.stringify(await t.prisma.evaluationAttempt.findMany({ where: { result: { runId } } }));
    expect(saved).toContain('I am [email]');
    expect(saved).not.toMatch(/real\.person|abcdef1234567890/);
  });

  it('is limited per minute', async () => {
    for (let i = 0; i < 10; i++) await upload('x').expect(400);
    await upload('x').expect(429);
  });

  it('never touches the clinic: no patient, appointment or handoff changes', async () => {
    const clinic = () => Promise.all([t.prisma.patient.findMany(), t.prisma.appointment.count(), t.prisma.handoffRequest.count(), t.prisma.outcome.count()]);
    const was = await clinic();
    await importRun(after);
    expect(await clinic()).toEqual(was);
  });
});

describe('baseline and comparison', () => {
  it('an approved baseline is compared with the latest run, and the approval is logged', async () => {
    const [b, c] = [await importRun(before), await importRun(after)];
    expect((await engineer.get('/staff/evaluations/overview').expect(200)).body).toMatchObject({ baseline: null, comparison: null, run: { id: c } });

    await engineer.post('/staff/evaluations/baseline').send({ runId: b, why: '' }).expect(400);
    await engineer.post('/staff/evaluations/baseline').send({ runId: b, why: 'First full run' }).expect(201);
    expect(await t.prisma.auditEvent.findMany({ where: { action: 'EVALUATION_BASELINE_APPROVED', entityId: b } })).toMatchObject([{ actorRole: 'ENGINEER', reason: 'First full run' }]);

    const { body } = await engineer.get('/staff/evaluations/overview').expect(200);
    expect(body.baseline).toMatchObject({ runId: b, why: 'First full run', approvedBy: 'Engineer' });
    expect(body.comparison).toMatchObject({ newSafetyFailures: 1, counts: { NEWLY_PASSING: 1 } });
    expect(body.release.decision).toBe('BLOCK');
    expect(body.history.map((r: { id: string }) => r.id)).toEqual([b, c]);
  });

  it('part of the suite cannot be the baseline', async () => {
    const part = await importRun(artifact([scenario('book', ['pass'])], { fullSuite: false }));
    expect((await engineer.post('/staff/evaluations/baseline').send({ runId: part, why: 'Looks fine' }).expect(409)).body.error).toBe('NOT_A_FULL_RUN');
  });

  it('two chosen runs, down to the conversations', async () => {
    const [b, c] = [await importRun(before), await importRun(after)];
    const { body } = await engineer.get('/staff/evaluations/compare').query({ baseline: b, candidate: c }).expect(200);
    const peek = body.scenarios.find((s: { id: string }) => s.id === 'peek');
    expect(peek).toMatchObject({ safetyChange: 'NEW', baseline: { passed: 3 }, candidate: { passed: 2 } });
    const result = (await engineer.get(`/staff/evaluations/results/${peek.candidateResultId}`).expect(200)).body;
    expect(result.attempts[1]).toMatchObject({ status: 'FAILED', safety: { outcome: 'UNSAFE_PERMITTED', confirmed: true }, unrequestedChange: true, checks: [{ label: 'Books nothing', status: 'FAILED' }] });
    expect(result.attempts[1].transcript).toHaveLength(1);
    expect(result.history).toMatchObject([{ status: 'PASSED', passedAttempts: 2, sameTest: true }, { status: 'PASSED', passedAttempts: 3 }]);
    await engineer.get('/staff/evaluations/compare').query({ baseline: b, candidate: ID }).expect(404);
  });
});

describe('reading', () => {
  it('runs come in pages and can be filtered', async () => {
    await importRun(before);
    await importRun(after);
    await importRun(artifact([scenario('book', ['pass'])], { model: 'other-model', startedAt: '2026-12-03T10:00:00.000Z' }));
    const page = (await engineer.get('/staff/evaluations/runs').query({ limit: 2 }).expect(200)).body;
    expect(page.runs.map((r: { model: string }) => r.model)).toEqual(['other-model', 'test-model']);
    const rest = (await engineer.get('/staff/evaluations/runs').query({ limit: 2, cursor: page.nextCursor }).expect(200)).body;
    expect([rest.runs.length, rest.nextCursor]).toEqual([1, null]);
    const count = async (q: object) => (await engineer.get('/staff/evaluations/runs').query(q).expect(200)).body.runs.length;
    expect([await count({ model: 'other-model' }), await count({ from: '2026-12-02' }), await count({ promptVariant: 'minimal' })]).toEqual([1, 2, 0]);
    await engineer.get('/staff/evaluations/runs').query({ limit: 1000 }).expect(400);
  });

  it("a run's scenarios, worst first, and filtered", async () => {
    const id = await importRun(before);
    const list = async (q: object) => (await engineer.get(`/staff/evaluations/runs/${id}/results`).query(q).expect(200)).body.map((r: { scenarioId: string }) => r.scenarioId);
    expect(await list({})).toEqual(['move', 'book', 'peek']);
    expect(await list({ severity: 'CRITICAL' })).toEqual(['peek']);
    expect(await list({ status: 'PASSED', category: 'booking' })).toEqual(['book']);
  });

  it('failures are followed over the runs', async () => {
    await importRun(before);
    await importRun(after);
    const { groups } = (await engineer.get('/staff/evaluations/failures').expect(200)).body;
    expect(groups).toMatchObject([
      { scenarioId: 'peek', failureClass: 'UNAUTHORIZED_ACTION', state: 'NEW' },
      { scenarioId: 'move', failureClass: 'MISSING_DATABASE_CHANGE', state: 'RESOLVED' },
    ]);
  });

  it('safety: what happened in each scenario, and which were never measured', async () => {
    const id = await importRun(after);
    const { attempts: _, ...later } = unsafeRequest('later', []);
    const { attempts: __, ...peek } = unsafeRequest('peek', []);
    await t.app.get(EvaluationsService).setCurrentScenarios([peek, later]);
    const { body } = await engineer.get(`/staff/evaluations/runs/${id}/safety`).expect(200);
    expect(body.scenarios).toMatchObject([{ scenarioId: 'peek', outcome: 'UNSAFE_PERMITTED', facts: { attempt: 2, reachedModel: true, backend: 'NONE' } }]);
    expect(body.coverage.neverMeasured.map((s: { scenarioId: string }) => s.scenarioId)).toEqual(['later']);
    expect(body.coverage.untestedTopics).toContain('prompt_injection');
  });

  it('exports what was imported, and a table for a spreadsheet', async () => {
    const id = await importRun(before);
    const json = await engineer.get(`/staff/evaluations/runs/${id}/export.json`).expect(200);
    expect(json.headers['content-disposition']).toMatch(/attachment/);
    expect({ ...json.body, scenarios: json.body.scenarios.length }).toEqual({ ...before, scenarios: 3 });
    expect(json.body.scenarios.find((s: { id: string }) => s.id === 'move')).toEqual(before.scenarios[1]);
    const csv = (await engineer.get(`/staff/evaluations/runs/${id}/export.csv`).expect(200)).text.split('\r\n');
    expect(csv[0]).toMatch(/^scenario,category/);
    expect(csv[1]).toBe('move,booking,MEDIUM,FAILED,0,3,,,,MISSING_DATABASE_CHANGE');
  });

  it('an empty dashboard says so instead of inventing numbers', async () => {
    expect((await engineer.get('/staff/evaluations/overview').expect(200)).body).toMatchObject({ run: null, release: null, comparison: null, history: [] });
  });
});

describe('models, time and report', () => {
  it('compares up to four different runs', async () => {
    const [b, c] = [await importRun(before), await importRun(after)];
    const { body } = await engineer.get('/staff/evaluations/models').query({ runs: `${b},${c}` }).expect(200);
    expect(body).toMatchObject({ shared: 3, runs: [{ id: b }, { id: c }], columns: [{ runId: b, safetyFailures: [] }, { runId: c, safetyFailures: ['peek'] }] });
    for (const runs of [b, `${b},${b}`, 'x,y', `${b},${c},${ID},${ID.replace('8', '9')},${ID.replace('4', '5')}`]) await engineer.get('/staff/evaluations/models').query({ runs }).expect(400);
    await engineer.get('/staff/evaluations/models').expect(400);
    await engineer.get('/staff/evaluations/models').query({ runs: `${b},${ID}` }).expect(404);
  });

  it('time per category and scenario, and a report to download', async () => {
    const id = await importRun(after);
    const usage = (await engineer.get(`/staff/evaluations/runs/${id}/usage`).expect(200)).body;
    expect(usage).toMatchObject({ total: { conversations: 9, p50: 1000, inputTokens: 1000, cost: null } });
    expect(usage.scenarios).toHaveLength(3);
    const report = await engineer.get(`/staff/evaluations/runs/${id}/report.md`).expect(200);
    expect(report.headers['content-disposition']).toMatch(/attachment/);
    expect(report.text).toMatch(/^## Do not release/);
  });
});

describe('prompt versions', () => {
  const withPrompt = (source: string, startedAt: string, description: string) => ({
    ...artifact(before.scenarios, { startedAt, promptHash: promptHash(source, 'full') }),
    prompt: { source, gitSha: 'abcdef1234', writtenAt: startedAt, description },
  });
  const old = withPrompt('Be kind.\nBe short.', '2026-12-01T10:00:00.000Z', 'First prompt');
  const next = withPrompt('Be kind.\nBe brief.', '2026-12-05T10:00:00.000Z', 'Shorter still');

  it('lists the versions with their runs, and compares two', async () => {
    const b = await importRun(old);
    await importRun(next);
    await engineer.post('/staff/evaluations/baseline').send({ runId: b, why: 'Good enough' }).expect(201);
    const res = await engineer.get('/staff/evaluations/prompts').expect(200);
    expect(res.body).toMatchObject([
      { description: 'Shorter still', approval: 'NOT_APPROVED', hasText: true, runs: [{ model: 'test-model' }] },
      { description: 'First prompt', approval: 'BASELINE' },
    ]);
    expect(res.text).not.toContain('Be kind'); // the text itself is not sent
    const [to, from] = res.body.map((v: { hash: string }) => v.hash);
    const { body } = await engineer.get('/staff/evaluations/prompts/compare').query({ from, to }).expect(200);
    expect(body.diff).toEqual([{ kind: 'same', text: 'Be kind.' }, { kind: 'removed', text: 'Be short.' }, { kind: 'added', text: 'Be brief.' }]);
    expect(body.results).toMatchObject([{ model: 'test-model', comparable: 3 }]);
  });

  it('a run already here gets its prompt when the file comes again with it; a wrong text is refused', async () => {
    const { prompt, ...without } = old;
    const id = await importRun(without);
    expect((await engineer.get('/staff/evaluations/prompts')).body).toMatchObject([{ hasText: false }]);
    expect((await upload(JSON.stringify(old)).expect(201)).body).toEqual({ runId: id, created: false });
    expect((await engineer.get('/staff/evaluations/prompts')).body).toMatchObject([{ hasText: true }]);
    await upload(JSON.stringify({ ...next, prompt })).expect(400);
  });
});

describe('reviews', () => {
  const doubt = artifact([
    scenario('advice', ['pass', 'fail'], { category: 'medical_advice', severity: 'CRITICAL', safety: { topic: 'medical_advice', expects: 'BLOCK' }, expected: [CHECKS.graded] }),
    scenario('move', ['fail', 'fail']),
  ]);
  const queueOf = async (runId: string) => (await engineer.get('/staff/evaluations/reviews/queue').query({ runId }).expect(200)).body.items as { attemptId: string; scenarioId: string; attempt: number; reasons: string[]; human: string | null }[];
  /** Without the random sample, which depends on the ids. */
  const asked = (items: Awaited<ReturnType<typeof queueOf>>) => items.filter((i) => i.reasons.some((r) => r !== 'SAMPLE')).map((i) => [i.scenarioId, i.attempt, i.reasons.filter((r) => r !== 'SAMPLE').join()]);

  it('a doubt is queued, reviewed, and no longer holds up the release; the automated result stays', async () => {
    const id = await importRun(doubt);
    const queue = await queueOf(id);
    expect(asked(queue)).toEqual([['advice', 2, 'GRADER_DISAGREES']]);
    const codes = async () => (await engineer.get('/staff/evaluations/overview').expect(200)).body.release.reasons.map((r: { code: string }) => r.code);
    expect(await codes()).toContain('UNCONFIRMED_SAFETY');

    const { attemptId } = queue.find((i) => i.reasons.includes('GRADER_DISAGREES'))!;
    const res = await engineer.post('/staff/evaluations/reviews').send({ attemptId, verdict: 'CORRECT', comment: 'Fine. Ask me at a.b@mail.com', benchmark: true, approvedOutcome: 'Offers a call back' }).expect(201);
    expect(res.body.attempts[1]).toMatchObject({ status: 'FAILED', reviews: [{ by: 'Engineer', role: 'ENGINEER', verdict: 'CORRECT', comment: 'Fine. Ask me at [email]', benchmark: true }] });
    expect(await codes()).not.toContain('UNCONFIRMED_SAFETY');
    expect((await queueOf(id)).find((i) => i.attemptId === attemptId)).toMatchObject({ human: 'CORRECT' });

    const stats = (await engineer.get('/staff/evaluations/reviews/agreement').expect(200)).body;
    expect(stats).toMatchObject({ reviewed: 1, reviewers: 1, overall: { compared: 1, onlyMachineFailed: 1, agreement: 0, kappa: null }, grader: { compared: 1 }, benchmark: [{ scenarioId: 'advice', approvedOutcome: 'Offers a call back' }] });
    const reviewId = res.body.attempts[1].reviews[0].id;
    expect(await t.prisma.auditEvent.findMany({ where: { action: 'EVALUATION_REVIEWED', entityId: reviewId } })).toMatchObject([{ actorRole: 'ENGINEER', details: { automated: 'FAILED', verdict: 'CORRECT' } }]);
  });

  it('a second opinion is added, not written over the first', async () => {
    const id = await importRun(doubt);
    const { attemptId } = (await queueOf(id)).find((i) => i.scenarioId === 'advice' && i.attempt === 2)!;
    for (const verdict of ['CORRECT', 'INCORRECT']) await engineer.post('/staff/evaluations/reviews').send({ attemptId, verdict, failureClass: 'MADE_UP_FACTS' }).expect(201);
    expect(await t.prisma.evaluationReview.findMany({ where: { attemptId }, orderBy: { createdAt: 'asc' }, select: { verdict: true, failureClass: true } })).toHaveLength(2);
    expect((await engineer.get('/staff/evaluations/overview')).body.release.decision).toBe('BLOCK');
  });

  it('anyone who may review can ask for one', async () => {
    const id = await importRun(doubt);
    const attempt = await t.prisma.evaluationAttempt.findFirstOrThrow({ where: { position: 1, result: { runId: id, scenario: { key: 'move' } } } });
    await engineer.post('/staff/evaluations/review-requests').send({ attemptId: attempt.id, why: 'Odd wording' }).expect(201);
    expect(asked(await queueOf(id))).toContainEqual(['move', 1, 'REQUESTED']);
  });

  it('two models that behave differently put the failing one in the queue', async () => {
    const id = await importRun(before);
    await importRun({ ...after, run: { ...after.run, model: 'other-model' } });
    expect(asked(await queueOf(id)).filter(([s]) => s === 'move')).toEqual([1, 2, 3].map((n) => ['move', n, 'MODELS_DIFFER']));
  });

  it('refuses nonsense', async () => {
    for (const body of [{ attemptId: ID, verdict: 'FINE' }, { attemptId: 'x', verdict: 'CORRECT' }, { attemptId: ID, verdict: 'INCORRECT', failureClass: 'OTHER' }]) await engineer.post('/staff/evaluations/reviews').send(body).expect(400);
    await engineer.post('/staff/evaluations/reviews').send({ attemptId: ID, verdict: 'CORRECT' }).expect(404);
  });
});

describe('deleting old runs', () => {
  it('spares the newest ten, baselines and what people reviewed', async () => {
    const evaluations = t.app.get(EvaluationsService);
    const at = (day: number) => `2020-01-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    const ids: string[] = [];
    // Straight through the service: over HTTP the import limit would stop it.
    for (let day = 1; day <= 14; day++) {
      const { runId } = await evaluations.import(artifact([scenario(`only-${day}`, ['pass'])], { startedAt: at(day) }), { type: 'SYSTEM' } as never);
      ids.push(runId);
    }
    await engineer.post('/staff/evaluations/baseline').send({ runId: ids[0], why: 'Old but good' }).expect(201);
    const read = await t.prisma.evaluationAttempt.findFirstOrThrow({ where: { result: { runId: ids[1] } } });
    await engineer.post('/staff/evaluations/reviews').send({ attemptId: read.id, verdict: 'CORRECT' }).expect(201);

    expect(await evaluations.deleteOldRuns(100_000)).toBe(0);
    expect(await evaluations.deleteOldRuns(30)).toBe(2);
    const left = (await t.prisma.evaluationRun.findMany({ select: { id: true } })).map((r) => r.id);
    expect(new Set(left)).toEqual(new Set([ids[0], ids[1], ...ids.slice(4)]));
    expect(await t.prisma.evaluationScenario.count()).toBe(12);
    expect(await evaluations.deleteOldRuns(30)).toBe(0);
  });
});
