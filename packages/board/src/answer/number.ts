// Strict, unambiguous number parsing for the `number` answer widget (BOARD-06).
// Pure (no DOM), unit-tested in Node.
//
// Never guesses on ambiguous separators:
// - "1,000" or "1.000" (1–3 leading non-zero digits, separator, exactly 3 trailing digits) could
//   be either a decimal fraction or a thousands separator → rejected as `'ambiguous'`.
// - Mixed separators ("1,234.56", "1.234,56") or repeated separators ("1,234,567", "1.2.3") →
//   rejected as `'ambiguous'`.
// - Leading zero decimals ("0,025", "0.125") and 4+ integer digits ("1000,500") are unambiguous.
// - Both decimal comma and decimal dot are accepted, plus optional `+`, `-`, or Unicode minus `−`.
import type { AnswerValue } from '@tutor/contracts';

export type NumberParseErrorReason = 'ambiguous' | 'format' | 'non_finite';

export type NumberParseResult =
  | { readonly status: 'empty'; readonly value: null }
  | { readonly status: 'valid'; readonly value: number }
  | { readonly status: 'invalid'; readonly value: null; readonly reason: NumberParseErrorReason };

const UNICODE_MINUS_RE = /\u2212/g;
const AMBIGUOUS_THOUSANDS_RE = /^[1-9]\d{0,2}[.,]\d{3}$/;
const UNAMBIGUOUS_UNSIGNED_RE = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;

/** Parse raw text from the numeric answer input without silently guessing. */
export function parseNumberInput(raw: string): NumberParseResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { status: 'empty', value: null };
  }

  // Normalize Unicode minus sign (U+2212) to ASCII hyphen-minus.
  const normalizedSign = trimmed.replace(UNICODE_MINUS_RE, '-');

  let sign = '';
  let unsigned = normalizedSign;
  if (unsigned.startsWith('+') || unsigned.startsWith('-')) {
    sign = unsigned.slice(0, 1);
    unsigned = unsigned.slice(1);
  }
  if (unsigned.length === 0) {
    return { status: 'invalid', value: null, reason: 'format' };
  }

  const hasComma = unsigned.includes(',');
  const hasDot = unsigned.includes('.');
  if (hasComma && hasDot) {
    return { status: 'invalid', value: null, reason: 'ambiguous' };
  }

  const separatorCount = (unsigned.match(/[.,]/g) ?? []).length;
  if (separatorCount > 1) {
    return { status: 'invalid', value: null, reason: 'ambiguous' };
  }

  if (AMBIGUOUS_THOUSANDS_RE.test(unsigned)) {
    return { status: 'invalid', value: null, reason: 'ambiguous' };
  }

  if (!UNAMBIGUOUS_UNSIGNED_RE.test(unsigned)) {
    return { status: 'invalid', value: null, reason: 'format' };
  }

  const canonical = `${sign}${unsigned.replace(',', '.')}`;
  const value = Number(canonical);
  if (!Number.isFinite(value)) {
    return { status: 'invalid', value: null, reason: 'non_finite' };
  }

  return { status: 'valid', value: Object.is(value, -0) ? 0 : value };
}

/**
 * Convert a parsed numeric answer into a contract `AnswerValue`.
 *
 * TODO(CONTRACT-07): attach optional `raw` (and `unit` when provided) to the returned
 * `{ check: 'number', value }` object once `@tutor/contracts` adds them to `AnswerValue`.
 */
export function buildNumberAnswerValue(
  parsed: NumberParseResult,
  _raw?: string,
  _unit?: string,
): AnswerValue | null {
  if (parsed.status !== 'valid') return null;
  return { check: 'number', value: parsed.value };
}
