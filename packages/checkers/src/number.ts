// Local checker for numeric tasks (`number`).
// Rules:
// - `NumberMicroTask.tolerance` is an explicit absolute tolerance (inclusive boundary).
//   Task authors MUST always set `tolerance` explicitly.
// - When a task has no `tolerance` (e.g. `NumberReviewItem`, or omitted on `NumberMicroTask`),
//   fall back to `defaultRelativeTolerance * |expected|` (default 1e-3) for non-zero expected
//   values and `defaultAbsoluteTolerance` (default 1e-9) for `expected === 0`.
// - Raw string input normalization: trim whitespace (incl. NBSP/NNBSP), accept thousands spaces,
//   replace unicode minus (`−`, U+2212) with `-`, accept comma decimal separator (`3,5`),
//   and compare optional trailing unit strictly after whitespace collapse and trailing-dot removal
//   (`"грн."` == `"грн"`, no unit conversion).
//   A single comma/dot followed by exactly three digits with no leading zero and no space grouping
//   (e.g. `1,000`, `1.000`) is rejected as `ambiguous_separator`.
//   English mixed grouping like `1,000.5` is intentionally rejected as `invalid_format`.
//   A trailing unit when no unit is expected yields `unexpected_unit`.
// - Non-finite values (`NaN`, `Infinity`, `∞`), empty strings, and invalid formats yield `wrong`
//   in `checkNumberInput`. `checkNumber` validates `AnswerValue` with zod at the boundary.
// - Contract gap note: `VerdictComment` has no `code`/`params` fields, so comments use short
//   Ukrainian text without leaking the expected answer.
import { AnswerValue } from '@tutor/contracts';
import type { Verdict } from '@tutor/contracts';
import {
  DEFAULT_ABSOLUTE_TOLERANCE,
  DEFAULT_RELATIVE_TOLERANCE,
  buildCodeVerdict,
  parseCheckableTask,
} from './types.js';
import type { CheckOptions, NumberTask } from './types.js';

export type NumberAnswer = Extract<AnswerValue, { check: 'number' }>;

export type NumberParseFailureReason =
  | 'empty'
  | 'non_finite'
  | 'ambiguous_separator'
  | 'unit_mismatch'
  | 'unexpected_unit'
  | 'invalid_format';

export type NumberParseResult =
  | { readonly ok: true; readonly value: number; readonly unit?: string }
  | {
      readonly ok: false;
      readonly reason: NumberParseFailureReason;
      readonly actualUnit?: string;
      readonly expectedUnit?: string;
    };

export interface ResolvedTolerance {
  readonly tolerance: number;
  readonly kind: 'explicit_absolute' | 'default_relative' | 'default_absolute_zero';
}

const NON_FINITE_RE = /^[+-]?\s*(?:nan|infinity|inf|∞)$/i;
const NUMBER_TOKEN_RE =
  /^([+-]?\s*(?:(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d+)?|[.,]\d+)(?:[eE][+-]?\d+)?)(.*)$/;
const UNIT_START_RE = /^[\p{L}%°₴$€£]/u;
const AMBIGUOUS_SEPARATOR_RE = /^[1-9]\d{0,2}[.,]\d{3}$/;
const TOLERANCE_RELATIVE_GUARD = 1e-12;
const MAX_ECHOED_UNIT_LENGTH = 64;

function normalizeNegativeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Normalizes a unit string by trimming, collapsing internal whitespace, and ignoring a
 * trailing dot (e.g. `"грн."` == `"грн"`). Case-sensitive.
 */
export function normalizeUnit(unit: string): string {
  return unit
    .replace(/[\u00a0\u202f]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\.$/, '')
    .trimEnd();
}

function validateNonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${String(value)}.`);
  }
  return value;
}

/**
 * Resolves the effective inclusive tolerance for a numeric task.
 * Task authors must always set `tolerance` explicitly; the relative default (`1e-3`)
 * and zero floor (`1e-9`) are fallbacks only.
 */
export function resolveNumberTolerance(
  expected: number,
  explicitTolerance: number | undefined,
  options?: Pick<CheckOptions, 'defaultRelativeTolerance' | 'defaultAbsoluteTolerance'>,
): ResolvedTolerance {
  if (explicitTolerance !== undefined) {
    return {
      tolerance: validateNonNegativeFinite(explicitTolerance, 'tolerance'),
      kind: 'explicit_absolute',
    };
  }
  const rel = validateNonNegativeFinite(
    options?.defaultRelativeTolerance ?? DEFAULT_RELATIVE_TOLERANCE,
    'defaultRelativeTolerance',
  );
  const absZero = validateNonNegativeFinite(
    options?.defaultAbsoluteTolerance ?? DEFAULT_ABSOLUTE_TOLERANCE,
    'defaultAbsoluteTolerance',
  );
  if (expected === 0) {
    return { tolerance: absZero, kind: 'default_absolute_zero' };
  }
  return { tolerance: rel * Math.abs(expected), kind: 'default_relative' };
}

/**
 * Checks whether `actual` is within `tolerance` (inclusive) of `expected`.
 * Uses exact equality when `tolerance === 0`, and otherwise bounds the IEEE-754 drift guard
 * relative to `tolerance` itself (`diff <= tolerance * (1 + 1e-12)`) so large magnitudes
 * cannot produce false positives.
 */
export function isWithinTolerance(actual: number, expected: number, tolerance: number): boolean {
  const a = normalizeNegativeZero(actual);
  const e = normalizeNegativeZero(expected);
  if (tolerance === 0) {
    return a === e;
  }
  const diff = Math.abs(a - e);
  if (!Number.isFinite(diff)) {
    return false;
  }
  return diff <= tolerance * (1 + TOLERANCE_RELATIVE_GUARD);
}

/**
 * Parses and normalizes a raw numeric input string without throwing on malformed student text.
 * Supports comma decimal separators, thousands spaces (regular/NBSP/NNBSP), unicode minus `−`,
 * scientific notation, and an optional trailing unit that must exactly match `expectedUnit`
 * after whitespace normalization and trailing-dot removal (no unit conversion).
 * Rejects single `,`/`.` followed by exactly three digits without a leading zero or space
 * grouping (e.g. `"1,000"`, `"1.000"`) as `ambiguous_separator`.
 */
export function parseNumberInput(raw: string, expectedUnit?: string): NumberParseResult {
  const normalized = raw
    .replace(/\u2212/g, '-')
    .replace(/[\u00a0\u202f]/g, ' ')
    .trim();
  if (normalized.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (NON_FINITE_RE.test(normalized)) {
    return { ok: false, reason: 'non_finite' };
  }
  const match = NUMBER_TOKEN_RE.exec(normalized);
  if (!match) {
    return { ok: false, reason: 'invalid_format' };
  }
  const numericToken = match[1];
  const trailingRaw = match[2] ?? '';
  if (!numericToken) {
    return { ok: false, reason: 'invalid_format' };
  }

  const trailingRawTrimmed = trailingRaw.trim();
  const trailing = normalizeUnit(trailingRaw);
  const mantissa = numericToken.replace(/^[+-]?\s*/, '');
  if (
    (trailingRawTrimmed.length === 0 || UNIT_START_RE.test(trailing)) &&
    AMBIGUOUS_SEPARATOR_RE.test(mantissa)
  ) {
    return { ok: false, reason: 'ambiguous_separator' };
  }

  const canonical = numericToken.replace(/\s+/g, '').replace(',', '.');
  const parsed = Number(canonical);
  if (!Number.isFinite(parsed)) {
    return { ok: false, reason: 'non_finite' };
  }
  const value = normalizeNegativeZero(parsed);

  if (trailingRawTrimmed.length === 0) {
    return { ok: true, value };
  }
  if (trailing.length === 0) {
    return { ok: false, reason: 'invalid_format' };
  }

  if (expectedUnit === undefined) {
    if (UNIT_START_RE.test(trailing)) {
      return { ok: false, reason: 'unexpected_unit', actualUnit: trailing };
    }
    return { ok: false, reason: 'invalid_format' };
  }

  const normalizedExpected = normalizeUnit(expectedUnit);
  if (trailing === normalizedExpected) {
    return { ok: true, value, unit: trailing };
  }
  if (UNIT_START_RE.test(trailing)) {
    return {
      ok: false,
      reason: 'unit_mismatch',
      actualUnit: trailing,
      expectedUnit: normalizedExpected,
    };
  }
  return { ok: false, reason: 'invalid_format' };
}

function parseNumberTask(task: unknown): NumberTask {
  const parsed = parseCheckableTask(task);
  if (parsed.check !== 'number') {
    throw new TypeError(`Expected a "number" task, received "${parsed.check}".`);
  }
  return parsed;
}

export function evaluateNumber(
  parsedTask: NumberTask,
  value: number,
  options?: CheckOptions,
): Verdict {
  const expected = normalizeNegativeZero(parsedTask.expectedAnswer.value);
  const explicitTolerance = 'tolerance' in parsedTask ? parsedTask.tolerance : undefined;
  const { tolerance } = resolveNumberTolerance(expected, explicitTolerance, options);

  if (isWithinTolerance(value, expected, tolerance)) {
    return buildCodeVerdict({
      task: parsedTask,
      status: 'correct',
      summary: 'Правильна числова відповідь.',
      frameId: options?.frameId,
      hintLevel: options?.hintLevel,
    });
  }

  return buildCodeVerdict({
    task: parsedTask,
    status: 'wrong',
    summary: 'Число не збігається з очікуваним.',
    comments: [{ text: 'Значення виходить за межі допустимої похибки.' }],
    frameId: options?.frameId,
    hintLevel: options?.hintLevel,
  });
}

function verdictForParseFailure(
  task: NumberTask,
  failure: Extract<NumberParseResult, { ok: false }>,
  options?: CheckOptions,
): Verdict {
  switch (failure.reason) {
    case 'empty':
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Порожня відповідь.',
        comments: [{ text: 'Введіть числове значення.' }],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
    case 'non_finite':
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Некоректне числове значення.',
        comments: [{ text: 'Відповідь має бути скінченним числом (не NaN і не нескінченність).' }],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
    case 'ambiguous_separator':
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Неоднозначний роздільник у числі.',
        comments: [
          {
            text: 'Запишіть число без коми чи крапки як роздільника тисяч (для тисяч використовуйте пробіл або пишіть цифри разом).',
          },
        ],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
    case 'unit_mismatch': {
      const actual = (failure.actualUnit ?? '').slice(0, MAX_ECHOED_UNIT_LENGTH);
      const expected = (failure.expectedUnit ?? '').slice(0, MAX_ECHOED_UNIT_LENGTH);
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Невідповідні одиниці вимірювання.',
        comments: [
          {
            text: `Отримано «${actual}», очікується «${expected}» (без конвертації).`,
          },
        ],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
    }
    case 'unexpected_unit': {
      const actual = (failure.actualUnit ?? '').slice(0, MAX_ECHOED_UNIT_LENGTH);
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Зайві одиниці вимірювання.',
        comments: [
          {
            text: `Отримано «${actual}», але ця задача очікує число без одиниць вимірювання.`,
          },
        ],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
    }
    case 'invalid_format':
      return buildCodeVerdict({
        task,
        status: 'wrong',
        summary: 'Не вдалося розпізнати число.',
        comments: [
          {
            text: 'Перевірте формат числа (десяткова кома або крапка, пробіл між розрядами, знак «−»).',
          },
        ],
        frameId: options?.frameId,
        hintLevel: options?.hintLevel,
      });
  }
}

/**
 * Checks a structured `AnswerValue` (`check: 'number'`) against a numeric task.
 * Both `task` and `answer` are validated with contract zod schemas at the boundary.
 */
export function checkNumber(
  task: NumberTask,
  answer: NumberAnswer,
  options?: CheckOptions,
): Verdict {
  const parsedTask = parseNumberTask(task);
  const parsedAnswer = AnswerValue.parse(answer);
  if (parsedAnswer.check !== 'number') {
    throw new TypeError(`Expected a "number" answer, received "${parsedAnswer.check}".`);
  }
  return evaluateNumber(parsedTask, parsedAnswer.value, options);
}

/**
 * Checks a raw string entered by the student (e.g. `"−1 000,5 %"`) against a numeric task.
 * Validates `task` with the contract zod schema; malformed student text produces a `wrong`
 * `Verdict` rather than throwing.
 */
export function checkNumberInput(
  task: NumberTask,
  rawInput: string,
  options?: CheckOptions,
): Verdict {
  const parsedTask = parseNumberTask(task);
  const parsed = parseNumberInput(rawInput, parsedTask.unit);
  if (!parsed.ok) {
    return verdictForParseFailure(parsedTask, parsed, options);
  }
  return evaluateNumber(parsedTask, parsed.value, options);
}
