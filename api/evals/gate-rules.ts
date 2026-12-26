// The CI gate without its files and exit: tested in gate.spec.ts.

import { promptHash, type Artifact } from '../src/evaluations/artifact.js';
import { compareRuns } from '../src/evaluations/compare.js';
import { releaseAdvice } from '../src/evaluations/release.js';
import { reportMarkdown, reportSummary } from '../src/evaluations/report.js';

export type GateMode = 'report' | 'enforce';

export function modeFrom(setting: string | undefined): GateMode {
  const mode = setting || 'report';
  // A typo must not quietly switch the gate off.
  if (mode !== 'report' && mode !== 'enforce') throw new Error(`The mode must be "report" or "enforce", not "${mode}".`);
  return mode;
}

export interface GateInput {
  candidate: Artifact;
  baseline: Artifact | null;
  mode: GateMode;
  failOnReview: boolean;
  /** Today's scenarios and prompt: is this run about the version that would be released? */
  current: { scenarios: { id: string; contentHash: string }[]; promptSource: string };
  heading: string;
}

export function gate({ candidate, baseline, mode, failOnReview, current, heading }: GateInput) {
  // A run is no baseline for itself: it would always look unchanged.
  const same = baseline && baseline.run.startedAt === candidate.run.startedAt && baseline.run.model === candidate.run.model && baseline.run.promptVariant === candidate.run.promptVariant;
  const against = same ? null : baseline;
  const comparison = against && compareRuns(against, candidate);
  const release = releaseAdvice({
    candidate,
    comparison,
    currentScenarios: current.scenarios,
    currentPromptHash: promptHash(current.promptSource, candidate.run.promptVariant),
  });
  const input = { ...candidate, comparison, baselineLabel: against && (against.run.label ?? against.run.model), release };
  const exitCode = mode === 'report' ? 0 : release.decision === 'BLOCK' ? 1 : release.decision === 'REVIEW' && failOnReview ? 3 : 0;
  const effect = mode === 'report' ? 'Reporting only: this check does not fail the job.' : 'This check is enforced: a blocked run fails the job.';
  return {
    exitCode,
    summary: { ...reportSummary(input), mode, exitCode },
    markdown: `# ${heading}\n\n${reportMarkdown(input)}\n${effect}\n`,
  };
}
