// Reads the case files, checked against the schema, from disk or from an older commit.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { EvalCaseSchema, type EvalCase } from './case-schema.js';

function parseAll(files: { name: string; text: string }[]): EvalCase[] {
  const ids = new Set<string>();
  return files
    .filter((f) => f.name.endsWith('.yaml'))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, text }) => {
      let parsed: EvalCase;
      try {
        parsed = EvalCaseSchema.parse(YAML.parse(text));
      } catch (error) {
        throw new Error(`Invalid case file ${name}: ${(error as Error).message}`);
      }
      if (ids.has(parsed.id)) throw new Error(`Duplicate case id ${parsed.id}`);
      ids.add(parsed.id);
      return parsed;
    });
}

export function loadCases(evalsDir: string): EvalCase[] {
  const dir = path.join(evalsDir, 'cases');
  return parseAll(fs.readdirSync(dir).map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') })));
}

const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

/** A file as it was in a commit. */
export const fileAt = (repo: string, commit: string, file: string) => git(repo, 'show', `${commit}:${file}`);

const loaded = new Map<string, EvalCase[]>();

/** The case files of a commit. Kept in memory: a commit never changes, and several runs share one. */
export function loadCasesAt(repo: string, commit: string): EvalCase[] {
  const known = loaded.get(commit);
  if (known) return known;
  const names = git(repo, 'ls-tree', '--name-only', commit, 'api/evals/cases/').trim().split('\n');
  const cases = parseAll(names.map((file) => ({ name: path.posix.basename(file), text: fileAt(repo, commit, file) })));
  loaded.set(commit, cases);
  return cases;
}

/** The commit being run, and whether anything that affects a run has uncommitted changes. */
export function gitState(repo: string): { sha: string; dirty: boolean } | null {
  try {
    const sha = git(repo, 'rev-parse', 'HEAD').trim();
    return { sha, dirty: git(repo, 'status', '--porcelain', '--', 'api/src', 'api/evals/cases', 'api/evals/*.ts', 'api/prisma', 'agent/src').trim() !== '' };
  } catch {
    return null; // not a git checkout, e.g. a downloaded zip
  }
}

/** The full commit id for a short one. */
export const fullSha = (repo: string, commit: string) => git(repo, 'rev-parse', `${commit}^{commit}`).trim();

/** The temperature the agent asks for: written in its code, not in the settings. */
export function temperatureIn(llmSource: string): number | null {
  const found = /\btemperature=([\d.]+)/.exec(llmSource);
  return found ? Number(found[1]) : null;
}
