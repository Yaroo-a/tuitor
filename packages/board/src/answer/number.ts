// Adapter between the `number` answer widget and the parser of `@tutor/checkers` (BOARD-06).
// Parsing rules live there only; this file maps its result to widget state and `AnswerValue`.
import { parseNumberInput } from '@tutor/checkers';
import { NumberRawInput, NumberUnit, type AnswerValue } from '@tutor/contracts';

export type NumberParseErrorReason = 'ambiguous' | 'format' | 'non_finite';

export type NumberParseResult =
  | { readonly status: 'empty'; readonly value: null }
  | { readonly status: 'valid'; readonly value: number; readonly unit?: string | undefined }
  | { readonly status: 'invalid'; readonly value: null; readonly reason: NumberParseErrorReason };

/** Longest text the widget accepts: the contract's bound for `raw`. */
export const NUMBER_RAW_MAX_LENGTH = 64;

/** Parse the widget text. `expectedUnit` allows the student to type the frame's unit. */
export function parseAnswerNumber(raw: string, expectedUnit?: string): NumberParseResult {
  const parsed = parseNumberInput(raw, expectedUnit);
  if (parsed.ok) return { status: 'valid', value: parsed.value, unit: parsed.unit };
  if (parsed.reason === 'empty') return { status: 'empty', value: null };
  const reason =
    parsed.reason === 'ambiguous_separator'
      ? 'ambiguous'
      : parsed.reason === 'non_finite'
        ? 'non_finite'
        : 'format';
  return { status: 'invalid', value: null, reason };
}

/**
 * Contract `AnswerValue` of a valid parse. `raw` is attached only when it fits the contract
 * (1–64 chars after trimming); `unit` only when the student typed one.
 */
export function buildNumberAnswerValue(
  parsed: NumberParseResult,
  raw?: string,
): AnswerValue | null {
  if (parsed.status !== 'valid') return null;
  const text = NumberRawInput.safeParse(raw);
  const unit = NumberUnit.safeParse(parsed.unit);
  return {
    check: 'number',
    value: parsed.value,
    ...(text.success ? { raw: text.data } : {}),
    ...(unit.success ? { unit: unit.data } : {}),
  };
}
