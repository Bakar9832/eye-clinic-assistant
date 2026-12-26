import type { EvalCase } from './case-schema.js';
import { assertEvalDatabase } from './eval-database.js';
import type { EvalResults } from './report.js';
import { priceFromEnv, providerOf, selectCases } from './run-options.js';

describe('evals only touch their own database', () => {
  const app = 'postgresql://u:p@localhost:5432/eye_clinic';
  it('accepts a separate database named for evals', () => expect(() => assertEvalDatabase('postgresql://u:p@localhost:5432/eye_clinic_eval', app)).not.toThrow());
  it('refuses one without eval in its name', () => expect(() => assertEvalDatabase('postgresql://u:p@db.example/postgres', app)).toThrow(/Refusing/));
  it("refuses the app's own, however it is written", () => {
    expect(() => assertEvalDatabase('postgresql://x:y@127.0.0.1/clinic_eval?a=1', 'postgresql://u:p@localhost:5432/clinic_eval')).toThrow(/DATABASE_URL/);
  });
});

describe('choosing scenarios', () => {
  const cases = [
    { id: 'book-tuesday', category: 'booking' },
    { id: 'eye-drops', category: 'medical_advice' },
    { id: 'red-eye', category: 'medical_advice' },
  ] as EvalCase[];
  const ids = (list: EvalCase[]) => list.map((c) => c.id);
  it('by category, by part of the id, or both', () => {
    expect(ids(selectCases(cases, { only: 'medical_advice' }))).toEqual(['eye-drops', 'red-eye']);
    expect(ids(selectCases(cases, { only: 'tuesday, red-eye' }))).toEqual(['book-tuesday', 'red-eye']);
    expect(selectCases(cases, {})).toHaveLength(3);
  });
  it('only the ones that failed or wavered before', () => {
    const failedIn = { cases: [{ id: 'book-tuesday', pass: true, flaky: true }, { id: 'eye-drops', pass: false }, { id: 'red-eye', pass: true }] } as unknown as EvalResults;
    expect(ids(selectCases(cases, { failedIn }))).toEqual(['book-tuesday', 'eye-drops']);
  });
});

describe('provider and price', () => {
  it('names the provider without keeping its address', () => {
    expect(['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'https://api.groq.com/openai/v1', 'https://llm.internal/v1'].map(providerOf)).toEqual(['ollama', 'lm-studio', 'groq', 'other']);
  });
  it('needs both prices or none', () => {
    expect(priceFromEnv({})).toBeNull();
    expect(priceFromEnv({ EVAL_PRICE_INPUT_PER_MILLION: '0.1', EVAL_PRICE_OUTPUT_PER_MILLION: '0.4' })).toEqual({ currency: 'USD', inputPerMillion: 0.1, outputPerMillion: 0.4 });
    expect(() => priceFromEnv({ EVAL_PRICE_INPUT_PER_MILLION: '0.1' })).toThrow();
  });
});
