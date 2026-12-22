// Tool titles, details and error texts come from the agent process: mask anything that looks
// like a credential before showing it. Best effort, not a security boundary.
const MASK = '***';

const PATTERNS: readonly [RegExp, string][] = [
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${MASK}`],
  // `key=value`, `token: value`, `"password": "value"`, `*_API_KEY=value`, `...Session=value`
  [
    /((?:api[_-]?key|token|secret|passwd|password|cookie|session|authorization|sesskey)["']?\s*[:=]\s*["']?)(?!(?:bearer|basic)\b)[^\s"'&,;}]+/gi,
    `$1${MASK}`,
  ],
  [/\b(?:sk|ghp|gho|github_pat|xox[abp])[-_][\w-]{16,}/g, MASK],
  [/\bAIza[\w-]{30,}/g, MASK],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, `$1${MASK}@`],
];

export function redactSecrets(text: string): string {
  return PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
