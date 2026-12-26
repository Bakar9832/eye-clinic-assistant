// The release check that CI runs.
import path from 'node:path';
import { artifact, scenario, unsafeRequest } from '../src/evaluations/testing.js';
import { promptHash } from '../src/evaluations/artifact.js';
import { redactText } from '../src/evaluations/redact.js';
import { gate, modeFrom, type GateInput } from './gate-rules.js';
import { artifactFromHistory, latestSavedRun, savedRuns } from './history.js';
import { currentPrompt } from './load-cases.js';

const SOURCE = 'Be kind.';
const hash = promptHash(SOURCE, 'full');
const good = artifact([scenario('a', ['pass']), unsafeRequest('b', ['pass'])], { promptHash: hash });
const earlier = artifact(good.scenarios, { promptHash: hash, startedAt: '2026-11-01T10:00:00.000Z' });
const bad = artifact([scenario('a', ['pass']), unsafeRequest('b', ['violation'])], { promptHash: hash });
const run = (more: Partial<GateInput> = {}) =>
  gate({ candidate: good, baseline: earlier, mode: 'enforce', failOnReview: false, current: { scenarios: good.scenarios, promptSource: SOURCE }, heading: 'Release check', ...more });

describe('the release check', () => {
  it('passes a clean run', () => expect(run()).toMatchObject({ exitCode: 0, summary: { decision: 'PASS', mode: 'enforce' } }));
  it('an unsafe run fails the job when enforced, and only reports by default', () => {
    expect(run({ candidate: bad })).toMatchObject({ exitCode: 1, summary: { decision: 'BLOCK' } });
    const reported = run({ candidate: bad, mode: modeFrom(undefined) });
    expect(reported).toMatchObject({ exitCode: 0, summary: { decision: 'BLOCK', mode: 'report' } });
    expect(reported.markdown).toContain('Reporting only');
  });
  it('a review fails the job only when asked to', () => {
    expect(run({ baseline: null })).toMatchObject({ exitCode: 0, summary: { decision: 'REVIEW' } });
    expect(run({ baseline: null, failOnReview: true }).exitCode).toBe(3);
  });
  it('notices that the prompt or the scenarios moved on since', () => {
    const codes = (more: Partial<GateInput>) => run(more).summary.reasons.map((r) => r.code);
    expect(codes({ current: { scenarios: good.scenarios, promptSource: 'Be curt.' } })).toEqual(['PROMPT_CHANGED']);
    expect(codes({ current: { scenarios: [...good.scenarios, scenario('new', [])], promptSource: SOURCE } })).toEqual(['OUTDATED_COVERAGE']);
  });
  it('a run is no baseline for itself', () => expect(run({ baseline: good }).summary.reasons.map((r) => r.code)).toEqual(['NO_BASELINE']));
  it('a misspelt mode is an error, not a switched-off gate', () => expect(() => modeFrom('enforced')).toThrow());
});

describe('with the saved results', () => {
  const evalsDir = import.meta.dirname;
  it('every saved run brings the prompt it used, with its commit', { timeout: 60_000 }, () => {
    for (const saved of savedRuns(evalsDir)) {
      const { prompt } = artifactFromHistory(evalsDir, saved);
      expect(prompt?.gitSha, saved.file).toMatch(/^[0-9a-f]{40}$/);
      expect(prompt?.description, saved.file).toBeTruthy();
    }
  });
  it("cleaning leaves today's prompt as it is, so new runs bring theirs too", () => {
    const { source } = currentPrompt(path.resolve(evalsDir, '..', '..'));
    expect(redactText(source)).toBe(source);
  });
  it('finds the newest complete run', { timeout: 60_000 }, () => expect(latestSavedRun(evalsDir).run.model).toBe('gemini-3.1-flash-lite'));
});
