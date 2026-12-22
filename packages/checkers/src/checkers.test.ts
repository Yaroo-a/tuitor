// Unit tests for local deterministic answer checkers (CHECK-01).
import { describe, expect, it } from 'vitest';
import { Verdict } from '@tutor/contracts';
import type {
  ChoiceMicroTask,
  ChoiceReviewItem,
  DirectionMicroTask,
  DirectionReviewItem,
  FreehandMicroTask,
  FreehandReviewItem,
  NumberMicroTask,
  NumberReviewItem,
  ShiftDirection,
} from '@tutor/contracts';
import {
  DEFAULT_ABSOLUTE_TOLERANCE,
  DEFAULT_RELATIVE_TOLERANCE,
  checkAnswer,
  checkChoice,
  checkDirection,
  checkNumber,
  checkNumberInput,
  isNeedsModel,
  isWithinTolerance,
  normalizeUnit,
  parseCheckableTask,
  parseNumberInput,
  resolveNumberTolerance,
  routeFreehand,
} from './index.js';
import type { CheckableTask } from './index.js';

const numberTask = (overrides: Partial<NumberMicroTask> = {}): NumberMicroTask => ({
  id: 'task-num-1',
  conceptId: 'concept-a',
  prompt: 'Compute the equilibrium value.',
  check: 'number',
  expectedAnswer: { check: 'number', value: 10 },
  hints: [
    { level: 'hint', text: 'Use the equilibrium condition.' },
    { level: 'direction', text: 'Isolate the unknown variable.' },
    { level: 'solved_step', text: 'Substitute and simplify.' },
  ],
  ...overrides,
});

const numberReviewItem = (overrides: Partial<NumberReviewItem> = {}): NumberReviewItem => ({
  id: 'rev-num-1',
  conceptId: 'concept-a',
  format: 'quick_calc',
  prompt: 'Quick calculation.',
  estimatedSeconds: 45,
  check: 'number',
  expectedAnswer: { check: 'number', value: 100 },
  ...overrides,
});

const directionTask = (
  expected: ShiftDirection,
  directions: ShiftDirection[] = ['left', 'right', 'up', 'down', 'none'],
): DirectionMicroTask => ({
  id: 'task-dir-1',
  conceptId: 'concept-b',
  prompt: 'Which way does the curve shift?',
  check: 'direction',
  directions,
  expectedAnswer: { check: 'direction', value: expected },
  hints: [{ level: 'hint', text: 'Check which determinant changed.' }],
});

const directionReviewItem: DirectionReviewItem = {
  id: 'rev-dir-1',
  conceptId: 'concept-b',
  format: 'predict',
  prompt: 'Predict the shift.',
  estimatedSeconds: 30,
  check: 'direction',
  directions: ['left', 'right', 'none'],
  expectedAnswer: { check: 'direction', value: 'none' },
};

const choiceTask: ChoiceMicroTask = {
  id: 'task-choice-1',
  conceptId: 'concept-a',
  prompt: 'Pick the correct statement.',
  check: 'choice',
  options: [
    { id: 'opt-a', label: 'Option A' },
    { id: 'opt-b', label: 'Option B' },
    { id: 'opt-c', label: 'Option C' },
  ],
  expectedAnswer: { check: 'choice', optionId: 'opt-b' },
  hints: [{ level: 'hint', text: 'Compare definitions.' }],
};

const choiceReviewItem: ChoiceReviewItem = {
  id: 'rev-choice-1',
  conceptId: 'concept-a',
  format: 'find_error',
  prompt: 'Select the error.',
  estimatedSeconds: 60,
  check: 'choice',
  options: [
    { id: 'a', label: 'Label A' },
    { id: 'b', label: 'Label B' },
  ],
  expectedAnswer: { check: 'choice', optionId: 'a' },
};

const freehandTask: FreehandMicroTask = {
  id: 'task-free-1',
  conceptId: 'concept-c',
  prompt: 'Sketch the diagram.',
  check: 'freehand',
  rubric: 'Curves labelled and new equilibrium marked.',
};

const freehandReviewItem: FreehandReviewItem = {
  id: 'rev-free-1',
  conceptId: 'concept-c',
  format: 'draw_from_memory',
  prompt: 'Draw from memory.',
  estimatedSeconds: 180,
  check: 'freehand',
};

function assertValidCodeVerdict(verdict: Verdict): void {
  expect(Verdict.safeParse(verdict).success).toBe(true);
  expect(verdict.checkedBy).toBe('code');
  for (const comment of verdict.comments ?? []) {
    expect(comment.region).toBeUndefined();
  }
}

function expectZodError(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('ZodError');
    return;
  }
  expect.unreachable('Expected function to throw ZodError');
}

describe('number checker — tolerance boundaries', () => {
  it.each([
    ['exact match', 10, 0.5, 10, 'correct'],
    ['upper boundary inclusive', 10, 0.5, 10.5, 'correct'],
    ['lower boundary inclusive', 10, 0.5, 9.5, 'correct'],
    ['just outside upper', 10, 0.5, 10.5001, 'wrong'],
    ['just outside lower', 10, 0.5, 9.4999, 'wrong'],
    ['IEEE-754 upper boundary 1 + 0.1', 1, 0.1, 1.1, 'correct'],
    ['just outside 1 + 0.1', 1, 0.1, 1.100001, 'wrong'],
    ['IEEE-754 upper boundary 100 + 0.01', 100, 0.01, 100.01, 'correct'],
    ['just outside 100 + 0.01', 100, 0.01, 100.0101, 'wrong'],
    ['zero tolerance exact match', 25, 0, 25, 'correct'],
    ['zero tolerance tiny drift', 25, 0, 25.000000000001, 'wrong'],
    ['zero tolerance negative zero', 0, 0, -0, 'correct'],
    ['zero tolerance near zero', 0, 0, 1e-16, 'wrong'],
    ['negative exact match', -10, 0.2, -10, 'correct'],
    ['negative lower boundary inclusive', -10, 0.2, -10.2, 'correct'],
    ['negative upper boundary inclusive', -10, 0.2, -9.8, 'correct'],
    ['negative just outside lower', -10, 0.2, -10.21, 'wrong'],
    ['negative just outside upper', -10, 0.2, -9.79, 'wrong'],
    ['opposite sign wrong', -10, 0.2, 10, 'wrong'],
    ['default rel tol zero exact', 0, undefined, 0, 'correct'],
    ['default rel tol negative zero', 0, undefined, -0, 'correct'],
    ['default rel tol zero upper floor', 0, undefined, DEFAULT_ABSOLUTE_TOLERANCE, 'correct'],
    ['default rel tol zero lower floor', 0, undefined, -DEFAULT_ABSOLUTE_TOLERANCE, 'correct'],
    ['default rel tol zero outside floor', 0, undefined, 1.001e-9, 'wrong'],
    ['default rel tol zero negative outside', 0, undefined, -1.001e-9, 'wrong'],
    ['default rel tol zero clearly wrong', 0, undefined, 1e-6, 'wrong'],
    ['very large exact boundary', 1e12, undefined, 1.001e12, 'correct'],
    ['very large just outside', 1e12, undefined, 1.00101e12, 'wrong'],
    ['very small exact boundary', 1e-12, undefined, 1.001e-12, 'correct'],
    ['very small just outside', 1e-12, undefined, 1.002e-12, 'wrong'],
    ['very small not masked by zero floor', 1e-12, undefined, 1e-10, 'wrong'],
    ['very small vs zero is wrong', 1e-12, undefined, 0, 'wrong'],
    ['extreme finite exact', 1e308, undefined, 1e308, 'correct'],
    ['extreme finite opposite overflow diff', 1e308, undefined, -1e308, 'wrong'],
    ['sub-tiny finite boundary', 1e-300, undefined, 1.001e-300, 'correct'],
    ['large magnitude tight tol false positive guard', 1e9, 1e-7, 1e9 + 1e-6, 'wrong'],
    ['huge magnitude half tol false positive guard', 1e16, 0.5, 1e16 + 2, 'wrong'],
  ] as const)(
    '%s (expected=%s, tol=%s, actual=%s -> %s)',
    (_label, expected, tolerance, actual, expectedStatus) => {
      const task = numberTask({
        tolerance,
        expectedAnswer: { check: 'number', value: expected },
      });
      const verdict = checkNumber(task, { check: 'number', value: actual });
      assertValidCodeVerdict(verdict);
      expect(verdict.status).toBe(expectedStatus);
      expect(verdict.nextHintAvailable).toBe(expectedStatus === 'wrong');
    },
  );

  it('uses default relative tolerance on NumberReviewItem (no tolerance field)', () => {
    const item = numberReviewItem({ expectedAnswer: { check: 'number', value: 1000 } });
    const resolved = resolveNumberTolerance(1000, undefined);
    expect(resolved).toEqual({
      tolerance: 1000 * DEFAULT_RELATIVE_TOLERANCE,
      kind: 'default_relative',
    });

    const ok = checkNumber(item, { check: 'number', value: 1001 });
    const bad = checkNumber(item, { check: 'number', value: 1001.1 });
    assertValidCodeVerdict(ok);
    assertValidCodeVerdict(bad);
    expect(ok.status).toBe('correct');
    expect(bad.status).toBe('wrong');
    expect(ok.nextHintAvailable).toBeUndefined();
    expect(bad.nextHintAvailable).toBeUndefined();
  });

  it('supports custom default zero floor = 0', () => {
    const task = numberTask({ expectedAnswer: { check: 'number', value: 0 } });
    const verdict = checkNumber(
      task,
      { check: 'number', value: 1e-12 },
      { defaultAbsoluteTolerance: 0 },
    );
    expect(verdict.status).toBe('wrong');
  });

  it('rejects negative or non-finite tolerance options', () => {
    expect(() => resolveNumberTolerance(10, -1)).toThrow(RangeError);
    expect(() => resolveNumberTolerance(10, Number.NaN)).toThrow(RangeError);
    expect(() => resolveNumberTolerance(10, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => resolveNumberTolerance(10, undefined, { defaultRelativeTolerance: -0.1 })).toThrow(
      RangeError,
    );
    expect(() =>
      resolveNumberTolerance(0, undefined, { defaultAbsoluteTolerance: Number.NaN }),
    ).toThrow(RangeError);
  });

  it('isWithinTolerance handles negative zero consistently', () => {
    expect(isWithinTolerance(-0, 0, 0)).toBe(true);
    expect(isWithinTolerance(0, -0, 0)).toBe(true);
  });

  it('isWithinTolerance bounds the IEEE-754 guard relative to tolerance', () => {
    expect(isWithinTolerance(1e9 + 1e-6, 1e9, 1e-7)).toBe(false);
    expect(isWithinTolerance(1e16 + 2, 1e16, 0.5)).toBe(false);
    expect(isWithinTolerance(1.1, 1, 0.1)).toBe(true);
    expect(isWithinTolerance(100.01, 100, 0.01)).toBe(true);
  });

  it('does not leak the expected value in wrong verdicts', () => {
    const task = numberTask({ expectedAnswer: { check: 'number', value: 42.75 } });
    const verdict = checkNumber(task, { check: 'number', value: 1 });
    expect(verdict.summary).not.toContain('42.75');
    for (const comment of verdict.comments ?? []) {
      expect(comment.text).not.toContain('42.75');
    }
  });
});

describe('number checker — string normalization, units, and invalid text', () => {
  it.each([
    ['comma decimal', '3,5', undefined, { ok: true, value: 3.5 }],
    ['dot decimal', '3.5', undefined, { ok: true, value: 3.5 }],
    ['one digit after comma', '1,5', undefined, { ok: true, value: 1.5 }],
    ['two digits after comma', '12,75', undefined, { ok: true, value: 12.75 }],
    ['leading zero 3 decimals comma', '0,125', undefined, { ok: true, value: 0.125 }],
    ['leading zero 3 decimals dot', '0.125', undefined, { ok: true, value: 0.125 }],
    ['leading double zero 3 decimals', '00,125', undefined, { ok: true, value: 0.125 }],
    ['4-digit int with 3 decimals', '1234,567', undefined, { ok: true, value: 1234.567 }],
    ['1-digit int with 4 decimals', '1,2345', undefined, { ok: true, value: 1.2345 }],
    ['leading comma', ',5', undefined, { ok: true, value: 0.5 }],
    ['leading comma 3 digits', ',125', undefined, { ok: true, value: 0.125 }],
    ['leading dot', '.25', undefined, { ok: true, value: 0.25 }],
    ['unicode minus', '−3,5', undefined, { ok: true, value: -3.5 }],
    ['unicode minus with space', '− 3,5', undefined, { ok: true, value: -3.5 }],
    ['plus sign', '+3,5', undefined, { ok: true, value: 3.5 }],
    ['surrounding whitespace', '   3,5\t\n', undefined, { ok: true, value: 3.5 }],
    ['thousands space integer', '1 000', undefined, { ok: true, value: 1000 }],
    ['thousands space decimal', '1 000,5', undefined, { ok: true, value: 1000.5 }],
    ['thousands space 3 decimals', '1 000,125', undefined, { ok: true, value: 1000.125 }],
    ['thousands spaces', '1 000 000,5', undefined, { ok: true, value: 1000000.5 }],
    ['NBSP thousands integer', '1\u00a0000', undefined, { ok: true, value: 1000 }],
    ['NBSP thousands', '1\u00a0000,25', undefined, { ok: true, value: 1000.25 }],
    ['NBSP thousands 3 decimals', '1\u00a0000,125', undefined, { ok: true, value: 1000.125 }],
    ['NNBSP thousands', '2\u202f500', undefined, { ok: true, value: 2500 }],
    ['unicode minus and thousands', '  −1 000,5  ', undefined, { ok: true, value: -1000.5 }],
    ['negative zero normalized', '−0,0', undefined, { ok: true, value: 0 }],
    ['scientific notation positive', '1,5e6', undefined, { ok: true, value: 1.5e6 }],
    ['scientific notation negative', '−2,5E-4', undefined, { ok: true, value: -2.5e-4 }],
    ['ambiguous comma 1,000', '1,000', undefined, { ok: false, reason: 'ambiguous_separator' }],
    ['ambiguous dot 1.000', '1.000', undefined, { ok: false, reason: 'ambiguous_separator' }],
    ['ambiguous negative comma', '−1,000', undefined, { ok: false, reason: 'ambiguous_separator' }],
    ['ambiguous positive dot', '+1.000', undefined, { ok: false, reason: 'ambiguous_separator' }],
    ['ambiguous 12,345', '12,345', undefined, { ok: false, reason: 'ambiguous_separator' }],
    ['ambiguous 123.456', '123.456', undefined, { ok: false, reason: 'ambiguous_separator' }],
    [
      'ambiguous with trailing unit',
      '1,000 грн',
      'грн',
      { ok: false, reason: 'ambiguous_separator' },
    ],
    [
      'ambiguous with trailing dot unit',
      '1,000 грн.',
      'грн',
      { ok: false, reason: 'ambiguous_separator' },
    ],
    ['ambiguous with percent unit', '1,000%', '%', { ok: false, reason: 'ambiguous_separator' }],
    ['matching unit no space', '12,5%', '%', { ok: true, value: 12.5, unit: '%' }],
    [
      'matching unit ignores trailing dot in input',
      '100 грн.',
      'грн',
      { ok: true, value: 100, unit: 'грн' },
    ],
    [
      'matching unit ignores trailing dot in expected',
      '100 грн',
      'грн.',
      { ok: true, value: 100, unit: 'грн' },
    ],
    [
      'matching unit with spaces',
      '12,5   млрд  грн',
      'млрд грн',
      { ok: true, value: 12.5, unit: 'млрд грн' },
    ],
    ['omitted unit accepted', '12,5', '%', { ok: true, value: 12.5 }],
    ['empty string', '', undefined, { ok: false, reason: 'empty' }],
    ['whitespace only', '  \t\u00a0  ', undefined, { ok: false, reason: 'empty' }],
    ['NaN', 'NaN', undefined, { ok: false, reason: 'non_finite' }],
    ['negative NaN', '−NaN', undefined, { ok: false, reason: 'non_finite' }],
    ['Infinity', 'Infinity', undefined, { ok: false, reason: 'non_finite' }],
    ['unicode minus Infinity', '−Infinity', undefined, { ok: false, reason: 'non_finite' }],
    ['inf shorthand', '+inf', undefined, { ok: false, reason: 'non_finite' }],
    ['infinity symbol', '−∞', undefined, { ok: false, reason: 'non_finite' }],
    ['overflow scientific', '1e309', undefined, { ok: false, reason: 'non_finite' }],
    ['underflow negative overflow', '−1e309', undefined, { ok: false, reason: 'non_finite' }],
    [
      'unit mismatch no conversion',
      '100 cm',
      'm',
      { ok: false, reason: 'unit_mismatch', actualUnit: 'cm', expectedUnit: 'm' },
    ],
    [
      'unit mismatch case sensitive',
      '5 m',
      'M',
      { ok: false, reason: 'unit_mismatch', actualUnit: 'm', expectedUnit: 'M' },
    ],
    [
      'unit mismatch symbol',
      '12,5%',
      'units',
      { ok: false, reason: 'unit_mismatch', actualUnit: '%', expectedUnit: 'units' },
    ],
    [
      'unexpected unit when none defined',
      '12,5 kg',
      undefined,
      { ok: false, reason: 'unexpected_unit', actualUnit: 'kg' },
    ],
    [
      'unexpected percent when no unit expected',
      '50%',
      undefined,
      { ok: false, reason: 'unexpected_unit', actualUnit: '%' },
    ],
    ['invalid digit grouping', '12 34', undefined, { ok: false, reason: 'invalid_format' }],
    [
      'invalid 4-digit leading group',
      '1234 567',
      undefined,
      { ok: false, reason: 'invalid_format' },
    ],
    ['ambiguous mixed grouping', '1,000.5', undefined, { ok: false, reason: 'invalid_format' }],
    ['repeated comma grouping', '1,000,000', undefined, { ok: false, reason: 'invalid_format' }],
    ['double decimal dot', '1.2.3', undefined, { ok: false, reason: 'invalid_format' }],
    ['trailing dot', '12.', undefined, { ok: false, reason: 'invalid_format' }],
    ['trailing comma', '12,', undefined, { ok: false, reason: 'invalid_format' }],
    ['plain text', 'abc', undefined, { ok: false, reason: 'invalid_format' }],
  ] as const)('parseNumberInput: %s (%j)', (_label, raw, unit, expected) => {
    expect(parseNumberInput(raw, unit)).toEqual(expected);
  });

  it('normalizeUnit collapses whitespace, ignores a trailing dot, and preserves case', () => {
    expect(normalizeUnit('  млрд\u00a0  грн  ')).toBe('млрд грн');
    expect(normalizeUnit('грн.')).toBe('грн');
    expect(normalizeUnit('грн. ')).toBe('грн');
    expect(normalizeUnit('m')).not.toBe(normalizeUnit('M'));
  });

  it('checkNumberInput reports ambiguous_separator and unexpected_unit verdicts', () => {
    const unitlessTask = numberTask({
      tolerance: 0.1,
      expectedAnswer: { check: 'number', value: 1000 },
    });
    const ambiguous = checkNumberInput(unitlessTask, '1,000');
    assertValidCodeVerdict(ambiguous);
    expect(ambiguous.status).toBe('wrong');
    expect(ambiguous.summary).toContain('Неоднозначний');
    expect(ambiguous.comments?.[0]?.text).toContain('пробіл');
    expect(ambiguous.comments?.[0]?.text).not.toContain('1000');

    const unexpected = checkNumberInput(unitlessTask, '50%');
    assertValidCodeVerdict(unexpected);
    expect(unexpected.status).toBe('wrong');
    expect(unexpected.summary).toContain('Зайві одиниці');

    const uahTask = numberTask({
      unit: 'грн',
      tolerance: 0.01,
      expectedAnswer: { check: 'number', value: 100 },
    });
    const withDot = checkNumberInput(uahTask, '100 грн.');
    assertValidCodeVerdict(withDot);
    expect(withDot.status).toBe('correct');
  });

  it.each([
    ['comma decimal matches', '−1 000,5', 'correct'],
    ['matching unit', '−1 000,5 %', 'correct'],
    ['empty is wrong', '   ', 'wrong'],
    ['NaN is wrong', 'NaN', 'wrong'],
    ['Infinity is wrong', 'Infinity', 'wrong'],
    ['unicode -Infinity is wrong', '−∞', 'wrong'],
    ['unit mismatch is wrong', '−1 000,5 кг', 'wrong'],
    ['garbage text is wrong', 'not a number', 'wrong'],
  ] as const)('checkNumberInput: %s -> %s', (_label, raw, expectedStatus) => {
    const task = numberTask({
      unit: '%',
      tolerance: 0.01,
      expectedAnswer: { check: 'number', value: -1000.5 },
    });
    const verdict = checkNumberInput(task, raw, { frameId: 'answer-1' });
    assertValidCodeVerdict(verdict);
    expect(verdict.frameId).toBe('answer-1');
    expect(verdict.status).toBe(expectedStatus);
  });

  it('truncates excessively long mismatched unit text so Verdict stays valid', () => {
    const task = numberTask({ unit: '%' });
    const verdict = checkNumberInput(task, `10 ${'u'.repeat(1200)}`);
    assertValidCodeVerdict(verdict);
    expect(verdict.status).toBe('wrong');
  });
});

describe('direction checker', () => {
  it.each([
    ['left', 'left', 'correct'],
    ['right', 'right', 'correct'],
    ['up', 'up', 'correct'],
    ['down', 'down', 'correct'],
    ['none', 'none', 'correct'],
    ['left', 'right', 'wrong'],
    ['up', 'down', 'wrong'],
    ['none', 'left', 'wrong'],
    ['right', 'none', 'wrong'],
  ] as const)('expected=%s actual=%s -> %s', (expected, actual, expectedStatus) => {
    const verdict = checkDirection(directionTask(expected), { check: 'direction', value: actual });
    assertValidCodeVerdict(verdict);
    expect(verdict.status).toBe(expectedStatus);
    if (expected === 'none' && actual === 'none') {
      expect(verdict.summary).toContain('не зміщується');
    }
  });

  it('uses one neutral wrong verdict for every direction pair without leaking the answer', () => {
    const allDirections: ShiftDirection[] = ['left', 'right', 'up', 'down', 'none'];
    const labelsUk: Record<ShiftDirection, string> = {
      left: 'ліворуч',
      right: 'праворуч',
      up: 'вгору',
      down: 'вниз',
      none: 'без зміщення',
    };
    const forbiddenFragments = ['зміст', 'має', 'зміщується', 'зміститися', 'зсув'];
    const wrongSummaries = new Set<string>();

    for (const expected of allDirections) {
      for (const actual of allDirections) {
        if (actual === expected) {
          continue;
        }
        const verdict = checkDirection(directionTask(expected, allDirections), {
          check: 'direction',
          value: actual,
        });
        assertValidCodeVerdict(verdict);
        expect(verdict.status).toBe('wrong');
        wrongSummaries.add(verdict.summary);

        const combinedText = [verdict.summary, ...(verdict.comments ?? []).map((c) => c.text)]
          .join(' ')
          .toLowerCase();
        expect(combinedText).not.toContain(expected);
        expect(combinedText).not.toContain(labelsUk[expected]);
        for (const fragment of forbiddenFragments) {
          expect(combinedText).not.toContain(fragment);
        }
      }
    }

    expect(wrongSummaries.size).toBe(1);
  });

  it('marks a valid direction outside offered task.directions as wrong', () => {
    const task = directionTask('right', ['left', 'right', 'none']);
    const verdict = checkDirection(task, { check: 'direction', value: 'up' });
    assertValidCodeVerdict(verdict);
    expect(verdict.status).toBe('wrong');
    expect(verdict.summary).toContain('відсутній');
  });

  it('works with ReviewItem including explicit none', () => {
    const ok = checkDirection(directionReviewItem, { check: 'direction', value: 'none' });
    const wrong = checkDirection(directionReviewItem, { check: 'direction', value: 'left' });
    assertValidCodeVerdict(ok);
    assertValidCodeVerdict(wrong);
    expect(ok.status).toBe('correct');
    expect(wrong.status).toBe('wrong');
  });
});

describe('choice checker', () => {
  it.each([
    ['correct option', 'opt-b', 'correct'],
    ['wrong option', 'opt-a', 'wrong'],
    ['other wrong option', 'opt-c', 'wrong'],
    ['unknown option id', 'opt-z', 'wrong'],
  ] as const)('%s (%s -> %s)', (_label, optionId, expectedStatus) => {
    const verdict = checkChoice(choiceTask, { check: 'choice', optionId });
    assertValidCodeVerdict(verdict);
    expect(verdict.status).toBe(expectedStatus);
    if (optionId === 'opt-z') {
      expect(verdict.summary).toContain('відсутній');
    }
  });

  it('works with ChoiceReviewItem', () => {
    const ok = checkChoice(choiceReviewItem, { check: 'choice', optionId: 'a' });
    const bad = checkChoice(choiceReviewItem, { check: 'choice', optionId: 'b' });
    assertValidCodeVerdict(ok);
    assertValidCodeVerdict(bad);
    expect(ok.status).toBe('correct');
    expect(bad.status).toBe('wrong');
  });
});

describe('freehand routing and checkAnswer dispatcher', () => {
  it('routes freehand MicroTask with rubric to needs_model (not a Verdict)', () => {
    const result = checkAnswer(freehandTask, null, { frameId: 'answer-free' });
    expect(isNeedsModel(result)).toBe(true);
    expect(result).toEqual({
      kind: 'needs_model',
      taskId: 'task-free-1',
      frameId: 'answer-free',
      check: 'freehand',
      reason: 'freehand_requires_model',
      rubric: 'Curves labelled and new equilibrium marked.',
    });
    expect(Verdict.safeParse(result).success).toBe(false);
  });

  it('routes freehand ReviewItem without rubric when answer is omitted', () => {
    const result = checkAnswer(freehandReviewItem);
    expect(result).toEqual({
      kind: 'needs_model',
      taskId: 'rev-free-1',
      check: 'freehand',
      reason: 'freehand_requires_model',
    });
    expect(routeFreehand(freehandReviewItem)).toEqual(result);
  });

  it('dispatches all code-checked types through checkAnswer', () => {
    const num = checkAnswer(numberTask(), { check: 'number', value: 10 });
    const dir = checkAnswer(directionTask('left'), { check: 'direction', value: 'left' });
    const ch = checkAnswer(choiceTask, { check: 'choice', optionId: 'opt-b' });
    for (const res of [num, dir, ch]) {
      expect(isNeedsModel(res)).toBe(false);
      if (res.kind === 'verdict') {
        assertValidCodeVerdict(res.verdict);
        expect(res.verdict.status).toBe('correct');
      }
    }
  });

  it('tracks nextHintAvailable across hintLevel progression', () => {
    const task = numberTask();
    const afterNone = checkAnswer(task, { check: 'number', value: 0 }, { hintLevel: 'none' });
    const afterDirection = checkAnswer(
      task,
      { check: 'number', value: 0 },
      { hintLevel: 'direction' },
    );
    const afterSolved = checkAnswer(
      task,
      { check: 'number', value: 0 },
      { hintLevel: 'solved_step' },
    );
    expect(afterNone.kind === 'verdict' && afterNone.verdict.nextHintAvailable).toBe(true);
    expect(afterDirection.kind === 'verdict' && afterDirection.verdict.nextHintAvailable).toBe(
      true,
    );
    expect(afterSolved.kind === 'verdict' && afterSolved.verdict.nextHintAvailable).toBe(false);
  });

  it('sets nextHintAvailable: false (not absent) when a MicroTask has no hints', () => {
    const taskWithoutHints = numberTask({ hints: undefined });
    delete taskWithoutHints.hints;
    const wrong = checkAnswer(taskWithoutHints, { check: 'number', value: 0 });
    const right = checkAnswer(taskWithoutHints, { check: 'number', value: 10 });
    expect(wrong.kind === 'verdict' && 'nextHintAvailable' in wrong.verdict).toBe(true);
    expect(wrong.kind === 'verdict' && wrong.verdict.nextHintAvailable).toBe(false);
    expect(right.kind === 'verdict' && 'nextHintAvailable' in right.verdict).toBe(true);
    expect(right.kind === 'verdict' && right.verdict.nextHintAvailable).toBe(false);

    const taskEmptyHints = numberTask({ hints: [] });
    const emptyWrong = checkAnswer(taskEmptyHints, { check: 'number', value: 0 });
    expect(emptyWrong.kind === 'verdict' && 'nextHintAvailable' in emptyWrong.verdict).toBe(true);
    expect(emptyWrong.kind === 'verdict' && emptyWrong.verdict.nextHintAvailable).toBe(false);
  });

  it('parseCheckableTask discriminates MicroTask vs ReviewItem via zod safeParse', () => {
    const micro = numberTask({ hints: undefined });
    delete micro.hints;
    const review = numberReviewItem();

    expect(parseCheckableTask(micro)).toEqual(micro);
    expect(parseCheckableTask(review)).toEqual(review);
    expectZodError(() => parseCheckableTask({ ...review, unexpectedKey: 1 }));
    expectZodError(() => parseCheckableTask({ ...micro, tolerance: -1 }));
  });
});

describe('zod boundary validation and mismatched types', () => {
  it.each([
    ['NaN number answer', { check: 'number', value: Number.NaN }],
    ['Infinity number answer', { check: 'number', value: Number.POSITIVE_INFINITY }],
    ['-Infinity number answer', { check: 'number', value: Number.NEGATIVE_INFINITY }],
    ['unknown direction enum', { check: 'direction', value: 'diagonal' }],
    ['empty choice optionId', { check: 'choice', optionId: '' }],
    ['extra field on AnswerValue', { check: 'number', value: 1, extra: true }],
    ['freehand AnswerValue', { check: 'freehand' }],
    ['null answer for code task', null],
    ['undefined answer for code task', undefined],
  ] as const)('rejects invalid answer: %s', (_label, badAnswer) => {
    expectZodError(() =>
      checkAnswer(numberTask(), badAnswer as unknown as { check: 'number'; value: number }),
    );
  });

  it.each([
    ['null task', null],
    ['unknown check type', { id: 't1', conceptId: 'c1', prompt: 'P', check: 'essay' }],
    [
      'number task missing expectedAnswer',
      { id: 't1', conceptId: 'c1', prompt: 'P', check: 'number' },
    ],
    [
      'number task negative tolerance',
      {
        id: 't1',
        conceptId: 'c1',
        prompt: 'P',
        check: 'number',
        tolerance: -0.5,
        expectedAnswer: { check: 'number', value: 1 },
      },
    ],
    [
      'choice task duplicate option ids',
      {
        id: 't1',
        conceptId: 'c1',
        prompt: 'P',
        check: 'choice',
        options: [
          { id: 'a', label: 'A' },
          { id: 'a', label: 'B' },
        ],
        expectedAnswer: { check: 'choice', optionId: 'a' },
      },
    ],
    [
      'direction task answer not in directions',
      {
        id: 't1',
        conceptId: 'c1',
        prompt: 'P',
        check: 'direction',
        directions: ['left', 'right'],
        expectedAnswer: { check: 'direction', value: 'up' },
      },
    ],
    ['review item with unknown extra key', { ...numberReviewItem(), unexpectedKey: 1 }],
  ] as const)('rejects invalid task: %s', (_label, badTask) => {
    expectZodError(() => checkAnswer(badTask as unknown as CheckableTask));
  });

  it('rejects invalid frameId and hintLevel via zod', () => {
    expectZodError(() =>
      checkNumber(numberTask(), { check: 'number', value: 10 }, { frameId: 'invalid frame id' }),
    );
    expectZodError(() => routeFreehand(freehandTask, { frameId: 'invalid frame id' }));
    expectZodError(() =>
      checkNumber(numberTask(), { check: 'number', value: 1 }, { hintLevel: 'unknown' as 'none' }),
    );
  });

  it('throws TypeError when answer check type does not match task', () => {
    expect(() => checkAnswer(numberTask(), { check: 'direction', value: 'left' })).toThrow(
      TypeError,
    );
    expect(() => checkAnswer(freehandTask, { check: 'number', value: 1 })).toThrow(TypeError);
  });
});
