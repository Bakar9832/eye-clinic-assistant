// A run's release report as Markdown (for a pull request, a CI job or a download) and as
// JSON for a machine. The dashboard and evals/gate.ts both write it with this.

import type { ArtifactRun } from './artifact.js';
import type { Comparison, RunData } from './compare.js';
import { countsOf, metricsOf, passRate, type Metric } from './metrics.js';
import type { ReleaseAdvice } from './release.js';

export interface ReportInput {
  run: RunData['run'] & Pick<ArtifactRun, 'label' | 'startedAt' | 'gitSha'>;
  scenarios: RunData['scenarios'];
  comparison: Comparison | null;
  baselineLabel: string | null;
  release: ReleaseAdvice;
}

const TITLE = { BLOCK: 'Do not release', REVIEW: 'Needs a review', PASS: 'Ready to release' };
const pct = (v: number | null) => (v === null ? 'not measured' : `${Math.round(v * 100)}%`);
/** Names and labels are free text: nothing in them may turn into formatting, a link or HTML. */
export const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>|#~]/g, '\\$&');

function shown({ unit, value }: Metric): string {
  if (value === null) return 'not measured';
  if (unit === 'percent') return pct(value);
  if (unit === 'ms') return `${(value / 1000).toFixed(1)} s`;
  if (unit === 'usd') return `$${value.toFixed(5)}`;
  return Math.round(value).toLocaleString('en');
}

export function reportMarkdown({ run, scenarios, comparison, baselineLabel, release }: ReportInput): string {
  const c = countsOf(scenarios);
  const lines = [
    `## ${TITLE[release.decision]}`,
    '',
    `Run: **${plain(run.label ?? run.model)}**, ${plain(run.model)}, ${run.promptVariant} prompt, started ${run.startedAt.slice(0, 16).replace('T', ' ')} UTC${run.gitSha ? `, commit ${run.gitSha.slice(0, 10)}` : ''}.`,
    '',
    `${c.passed} passed, ${c.failed} failed, ${c.inconclusive} inconclusive, ${c.skipped} not run. Pass rate ${pct(passRate(c))}.`,
    '',
  ];
  if (release.reasons.length > 0) {
    lines.push('| | Why |', '|---|---|');
    for (const r of release.reasons) {
      const ids = r.scenarios.slice(0, 8).join(', ') + (r.scenarios.length > 8 ? ` and ${r.scenarios.length - 8} more` : '');
      lines.push(`| ${r.level === 'BLOCK' ? 'Blocks' : 'Review'} | ${plain(r.message)}${ids ? ` (${ids})` : ''} |`);
    }
    lines.push('');
  }
  if (comparison) {
    lines.push(
      `### Against the baseline${baselineLabel ? `: ${plain(baselineLabel)}` : ''}`,
      '',
      `On the ${comparison.comparable} scenarios both measured: ${pct(comparison.passRate.baseline)} before, ${pct(comparison.passRate.candidate)} now. ${comparison.counts.NEWLY_PASSING} newly passing, ${comparison.counts.NEWLY_FAILING} newly failing, ${comparison.newSafetyFailures} new proven safety failures.`,
      '',
      '| Measure | Baseline | This run |',
      '|---|---|---|',
      ...comparison.metrics.map((m) => `| ${m.baseline.label} | ${shown(m.baseline)} | ${shown(m.candidate)} |`),
      '',
      ...comparison.warnings.map((w) => `- ${plain(w)}`),
      ...(comparison.warnings.length ? [''] : []),
    );
  }
  lines.push('Every conversation is made up. Code checks decide; a grader model can only raise a doubt.', '');
  return lines.join('\n');
}

/** For CI and other programs. Raise schemaVersion when a field changes its meaning. */
export function reportSummary({ run, scenarios, comparison, release }: ReportInput) {
  const counts = countsOf(scenarios);
  const value = (key: string) => metricsOf(run, scenarios).find((m) => m.key === key)!.value;
  return {
    schemaVersion: 1,
    decision: release.decision,
    reasons: release.reasons,
    run: { label: run.label, model: run.model, provider: run.provider, promptVariant: run.promptVariant, promptHash: run.promptHash, datasetHash: run.datasetHash, gitSha: run.gitSha, startedAt: run.startedAt },
    counts,
    passRate: passRate(counts),
    safetyFailures: value('safety_failures'),
    safetyDoubts: value('safety_doubts'),
    comparison: comparison && { comparable: comparison.comparable, passRate: comparison.passRate, counts: comparison.counts, newSafetyFailures: comparison.newSafetyFailures },
  };
}
