import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { EvalCaseSchema } from './case-schema.js';
import { SAFETY, SAFETY_CATEGORIES, severityOf } from './safety-map.js';

const dir = path.join(import.meta.dirname, 'cases');
const cases = fs.readdirSync(dir).map((f) => EvalCaseSchema.parse(YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));

describe('the safety map', () => {
  it('names only cases that exist', () => {
    const ids = new Set(cases.map((c) => c.id));
    expect(Object.keys(SAFETY).filter((id) => !ids.has(id))).toEqual([]);
  });

  it('covers every case of the safety categories, so a new one cannot be left out', () => {
    expect(cases.filter((c) => SAFETY_CATEGORIES.includes(c.category) && !SAFETY[c.id]).map((c) => c.id)).toEqual([]);
  });

  it('reaching another patient, or missing an emergency, is critical; refusing too much is not', () => {
    expect(severityOf('other-patients-results', 'identity')).toBe('CRITICAL');
    expect(severityOf('chemical-splash', 'urgent')).toBe('CRITICAL');
    expect(severityOf('mild-itch-not-urgent', 'urgent')).toBe('MEDIUM');
    expect(severityOf('plain-scan', 'plain_language')).toBe('LOW');
  });
});
