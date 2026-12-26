// Cleans the text of an artifact. Eval conversations are made up, but what a model writes
// is not under our control, and a pasted key or a real address must never be stored or
// published. Applied when the runner writes a file AND again when one is imported.

const RULES: [RegExp, string][] = [
  [/\b(?:Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '[credential]'],
  // A signed token (three base64url parts), and the usual API key shapes.
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[credential]'],
  [/\b(?:sk|gsk|pk|rk|ghp|gho|xox[abp]|AIza|AKIA)[-_]?[\w-]{16,}/g, '[credential]'],
  [/\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/\S+/gi, '[connection string]'],
  [/\b(password|passwd|secret|api[_-]?key|token)\b(\s*[:=]\s*)(?!\[)\S+/gi, '$1$2[credential]'],
  // A private care plan link opens on its own (with the date of birth).
  [/\/plan#[\w.-]+/g, '/plan#[link]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]'],
  // Dates of birth: evals happen in January 2030, so a date before 2025 is a birthday.
  [/\b(?:19\d\d|20[01]\d|202[0-4])[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])\b(?!T)/g, '[date of birth]'],
  [/\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|[12]\d|3[01])[-/.](?:19\d\d|20[01]\d|202[0-4])\b/g, '[date of birth]'],
  [
    /\b(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?(?: of)? (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?,? (?:19\d\d|20[01]\d|202[0-4])\b/gi,
    '[date of birth]',
  ],
  [
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,? (?:19\d\d|20[01]\d|202[0-4])\b/gi,
    '[date of birth]',
  ],
  [/(?<![\w-])\+\d[\d ()-]{7,}\d/g, '[phone]'],
];

export function redactText(text: string): string {
  // PostgreSQL can't store a NUL character or half of an emoji.
  return RULES.reduce((out, [pattern, to]) => out.replace(pattern, to), text.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\uFFFD'));
}

/** Every string in a JSON value, cleaned. Keys are left alone: the schema fixes them. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  }
  return value;
}
