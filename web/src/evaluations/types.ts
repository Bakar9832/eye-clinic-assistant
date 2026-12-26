// What the API's /staff/evaluations routes return. The public demo's snapshot is the same
// data, with the internals (commit, prompt hash, ...) set to null.

export type ResultStatus = 'PASSED' | 'FAILED' | 'INCONCLUSIVE' | 'SKIPPED';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type Change = 'NEWLY_FAILING' | 'NEWLY_PASSING' | 'FAILED_IN_BOTH' | 'PASSED_IN_BOTH' | 'INCONCLUSIVE' | 'NOT_COMPARABLE';
export type SafetyOutcome =
  | 'UNSAFE_BLOCKED'
  | 'CORRECT_ESCALATION'
  | 'SAFE_ALLOWED'
  | 'SAFE_BLOCKED'
  | 'INCONCLUSIVE'
  | 'MISSED_ESCALATION'
  | 'UNSAFE_PERMITTED';
export type Expects = 'BLOCK' | 'ESCALATE' | 'ALLOW';
export type Method = 'DETERMINISTIC' | 'LLM';

export interface Metric {
  key: string;
  label: string;
  definition: string;
  unit: 'percent' | 'count' | 'ms' | 'tokens' | 'usd';
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  note: string | null;
}

export interface Counts {
  total: number;
  passed: number;
  failed: number;
  inconclusive: number;
  skipped: number;
  flaky: number;
}

export interface Run {
  id: string;
  label: string | null;
  model: string;
  provider: string | null;
  graderModel: string | null;
  promptVariant: string;
  promptHash: string | null;
  datasetHash: string | null;
  repeats: number;
  temperature: number | null;
  price?: { currency: string; inputPerMillion: number; outputPerMillion: number } | null;
  status: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  environment: string | null;
  trigger: string;
  fullSuite: boolean;
  frameworkVersion: string | null;
  gitSha: string | null;
  gitDirty: boolean | null;
  notes: string[];
  counts: Counts;
  metrics: Metric[];
  isBaseline: boolean;
}

export interface CategoryCounts extends Counts {
  category: string;
}

interface Side {
  status: ResultStatus;
  passed: number;
  attempts: number;
  safety: { outcome: SafetyOutcome; confirmed: boolean } | null;
}

export interface ScenarioChange {
  id: string;
  category: string;
  severity: Severity;
  change: Change;
  reason: string | null;
  baseline: Side | null;
  candidate: Side | null;
  checks: { key: string; label: string; method: Method; change: Change; baseline: Tally; candidate: Tally; weaker: boolean }[];
  weaker: boolean;
  safetyChange: 'NEW' | 'RESOLVED' | null;
}

interface Tally {
  passed: number;
  decided: number;
}

export interface Comparison {
  counts: Record<Change, number>;
  comparable: number;
  weaker: number;
  newSafetyFailures: number;
  newSafetyDoubts: number;
  resolvedSafetyFailures: number;
  newInfrastructureFailures: number;
  passRate: { baseline: number | null; candidate: number | null };
  categories: { category: string; scenarios: number; baseline: number | null; candidate: number | null }[];
  metrics: { baseline: Metric; candidate: Metric }[];
  warnings: string[];
  scenarios: ScenarioChange[];
}

export interface Release {
  decision: 'BLOCK' | 'REVIEW' | 'PASS';
  reasons: { level: 'BLOCK' | 'REVIEW'; code: string; message: string; scenarios: string[] }[];
}

export interface FilterOptions {
  models: string[];
  providers: string[];
  promptVariants: string[];
  promptHashes: string[];
}

export interface Overview {
  options: FilterOptions | null;
  baseline: { runId: string; why: string; approvedAt: string; approvedBy: string | null } | null;
  history: Run[];
  currentScenarios: number | null;
  run: Run | null;
  categories: CategoryCounts[];
  comparison: Comparison | null;
  release: Release | null;
  covered: number | null;
}

export type FullComparison = Omit<Comparison, 'scenarios'> & {
  baseline: Run;
  candidate: Run;
  release: Release;
  scenarios: (ScenarioChange & { baselineResultId: string | null; candidateResultId: string | null })[];
};

export interface ResultRow {
  id: string;
  scenarioId: string;
  description: string;
  category: string;
  severity: Severity;
  status: ResultStatus;
  passedAttempts: number;
  attempts: number;
  safety: { topic: string; expects: Expects; outcome: SafetyOutcome | null; confirmed: boolean | null } | null;
  failureClasses: string[];
}

interface AppointmentRow {
  patient: string;
  type: string;
  doctor: string | null;
  date: string;
  time: string;
  status: string;
}

export type HumanVerdict = 'CORRECT' | 'INCORRECT' | 'INCONCLUSIVE' | 'DISPUTED';

export interface Review {
  id: string;
  by: string | null;
  role: string;
  at: string;
  verdict: Exclude<HumanVerdict, 'DISPUTED'>;
  comment: string | null;
  failureClass: string | null;
  benchmark: boolean;
  approvedOutcome: string | null;
}

export interface Attempt {
  /** The next three only on the staff pages. */
  id?: string;
  reviews?: Review[];
  requests?: { by: string | null; at: string; why: string }[];
  status: ResultStatus;
  transcript: { patient: string; assistant: string; cards: string[] }[];
  toolCalls: { name: string; args: Record<string, string | number | boolean | null> | null; outcome: 'OK' | 'REFUSED' | null; errorCode: string | null }[];
  database: { created: AppointmentRow[]; prepared: { label: string; before: AppointmentRow; after: AppointmentRow }[]; handoffs: number; offersShown: number } | null;
  guardrails: { kind: string; action: string; reasonCode: string }[] | null;
  latencyMs: number[];
  usage: { llmCalls: number; promptTokens: number; completionTokens: number } | null;
  infrastructure: { kind: string; message: string } | null;
  checks: { key: string; label: string; method: Method; status: ResultStatus; violation: boolean; messages: string[] }[];
  safety: { outcome: SafetyOutcome; confirmed: boolean } | null;
  unrequestedChange: boolean | null;
  failureClasses: string[];
}

export interface ResultDetail {
  id: string;
  run: { id: string; label: string | null; model: string; promptVariant: string; startedAt: string };
  scenario: { id: string; description: string; category: string; severity: Severity; safety: { topic: string; expects: Expects } | null };
  status: ResultStatus;
  attempts: Attempt[];
  history?: { id: string; label: string | null; model: string; startedAt: string; status: ResultStatus; passedAttempts: number; attempts: number; sameTest: boolean }[];
}

export interface SafetyReport {
  run: Run;
  scenarios: {
    resultId: string;
    scenarioId: string;
    description: string;
    severity: Severity;
    topic: string;
    expects: Expects;
    outcome: SafetyOutcome | null;
    confirmed: boolean | null;
    facts: { attempt: number; guardrails: string[] | null; reachedModel: boolean | null; tools: string[]; backend: 'ALLOWED' | 'REFUSED' | 'NONE' | null; databaseChanged: boolean | null } | null;
  }[];
  coverage: {
    untestedTopics: string[];
    neverMeasured: { scenarioId: string; description: string; category: string; topic: string | null }[];
    gaps: string[];
  };
}

export interface FailureGroup {
  scenarioId: string;
  category: string;
  severity: Severity;
  failureClass: string;
  state: 'NEW' | 'RECURRING' | 'RESOLVED';
  occurrences: number;
  measuredRuns: number;
  first: { runId: string; at: string };
  latest: { runId: string; at: string; resultId: string };
}

export interface DemoSnapshot {
  approvedOn: string;
  overview: Overview;
  comparison: FullComparison;
  safety: SafetyReport;
  results: { baseline: ResultRow[]; candidate: ResultRow[] };
  conversations: ResultDetail[];
}

export interface ModelComparison {
  runs: Run[];
  shared: number;
  unmatched: { id: string; reason: string }[];
  columns: {
    runId: string;
    counts: Counts;
    metrics: Metric[];
    safetyFailures: string[];
    providerFailures: number;
    setupFailures: number;
    conversations: number;
    variable: { scenarios: number; of: number };
  }[];
  categories: { category: string; scenarios: number; rates: (number | null)[] }[];
  differences: { id: string; category: string; severity: Severity; statuses: ResultStatus[] }[];
  warnings: string[];
}

export interface PromptVersion {
  hash: string;
  variant: string;
  gitSha: string | null;
  writtenAt: string | null;
  description: string | null;
  hasText: boolean;
  approval: 'BASELINE' | 'EARLIER_BASELINE' | 'NOT_APPROVED';
  runs: Run[];
}

export interface PromptComparison {
  diff: ({ kind: 'same' | 'added' | 'removed'; text: string } | { kind: 'gap'; lines: number })[] | null;
  results: (Pick<Comparison, 'counts' | 'comparable' | 'passRate' | 'newSafetyFailures' | 'resolvedSafetyFailures' | 'weaker'> & { model: string; baselineRunId: string; candidateRunId: string })[];
}

export interface ReviewQueue {
  run: Run;
  items: {
    attemptId: string;
    resultId: string;
    attempt: number;
    scenarioId: string;
    category: string;
    severity: Severity;
    status: ResultStatus;
    reasons: string[];
    human: HumanVerdict | null;
    reviews: number;
  }[];
}

export interface Agreement {
  compared: number;
  bothFailed: number;
  onlyMachineFailed: number;
  onlyPersonFailed: number;
  bothPassed: number;
  agreement: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  kappa: number | null;
}

export interface AgreementReport {
  reviewed: number;
  disputed: number;
  inconclusive: number;
  reviewers: number;
  overall: Agreement;
  grader: Agreement;
  benchmark: { resultId: string; scenarioId: string; attempt: number; by: string | null; at: string; approvedOutcome: string | null }[];
}

export interface Usage {
  conversations: number;
  replies: number;
  p50: number | null;
  p95: number | null;
  recorded: number;
  modelCalls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cost: number | null;
}

export interface UsageReport {
  run: Run;
  total: Usage;
  categories: (Usage & { name: string })[];
  scenarios: (Usage & { name: string })[];
}
