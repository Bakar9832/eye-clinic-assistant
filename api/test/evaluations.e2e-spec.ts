// The evaluation dashboard over HTTP: who may use it, importing, the baseline, the pages.

import { MAX_ARTIFACT_BYTES, type Artifact } from '../src/evaluations/artifact.js';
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
const READS = ['overview', 'runs', `runs/${ID}`, `runs/${ID}/results`, `runs/${ID}/safety`, `runs/${ID}/export.json`, `runs/${ID}/export.csv`, `results/${ID}`, `compare?baseline=${ID}&candidate=${ID}`, 'failures'];

describe('access', () => {
  it('admins, doctors, the front desk, patients and visitors are refused everywhere', async () => {
    for (const email of ['admin@clinic.example', 'dr.ayesha@clinic.example', 'reception@clinic.example']) {
      const browser = await staffLogin(t, email);
      for (const path of READS) await browser.get(`/staff/evaluations/${path}`).expect(403);
      await upload(JSON.stringify(before), browser).expect(403);
      await browser.post('/staff/evaluations/baseline').send({ runId: ID, why: 'Because' }).expect(403);
    }
    const patient = await login(t, 'demo.patient@example.com');
    for (const path of READS) {
      await patient.get(`/staff/evaluations/${path}`).expect(401);
      await t.http().get(`/staff/evaluations/${path}`).expect(401);
    }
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
