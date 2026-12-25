import { describe, expect, it } from 'vitest';
import type { AnswerFramePrimitive, BoardElement, Confidence } from '@tutor/contracts';
import {
  DEFAULT_ANSWER_FRAME_LABELS,
  bboxOverlapsRect,
  buildCheckPayload,
  buildNumberAnswerValue,
  canSubmitAnswer,
  createEmptyAnswerState,
  isElementInFrameSnapshot,
  isStudentAnswerContentInFrame,
  isStudentAnswerMarkInFrame,
  isStudentStrokeInFrame,
  parseAnswerNumber,
  strokeInkInRect,
  reconcileAnswerStates,
  resolveAnswerFrameLabels,
  sceneRectToContainerRect,
  type AnswerFrameState,
} from './index';

describe('parseAnswerNumber (adapter over @tutor/checkers)', () => {
  const valid = (value: number) => ({ status: 'valid', value });
  const invalid = (reason: string) => ({ status: 'invalid', value: null, reason });

  it.each([
    { raw: '', expected: { status: 'empty', value: null } },
    { raw: '   \t\n ', expected: { status: 'empty', value: null } },
    { raw: '0', expected: valid(0) },
    { raw: '−0', expected: valid(0) },
    { raw: '+42', expected: valid(42) },
    { raw: '−2', expected: valid(-2) },
    { raw: '- 2', expected: valid(-2) },
    { raw: '3,5', expected: valid(3.5) },
    { raw: '  −12,75  ', expected: valid(-12.75) },
    { raw: '0.125', expected: valid(0.125) },
    { raw: ',5', expected: valid(0.5) },
    { raw: '1000.500', expected: valid(1000.5) },
    { raw: '1 000', expected: valid(1000) },
    { raw: '1 000,5', expected: valid(1000.5) },
    { raw: '1e3', expected: valid(1000) },
    { raw: '1,000', expected: invalid('ambiguous') },
    { raw: '1.000', expected: invalid('ambiguous') },
    { raw: '−1,000', expected: invalid('ambiguous') },
    { raw: '999.999', expected: invalid('ambiguous') },
    { raw: '1,234.56', expected: invalid('format') },
    { raw: '1.2.3', expected: invalid('format') },
    { raw: 'abc', expected: invalid('format') },
    { raw: '12abc', expected: invalid('format') },
    { raw: '5.', expected: invalid('format') },
    { raw: '-', expected: invalid('format') },
    { raw: ',', expected: invalid('format') },
    { raw: 'NaN', expected: invalid('non_finite') },
    { raw: 'Infinity', expected: invalid('non_finite') },
    { raw: '9'.repeat(400), expected: invalid('non_finite') },
  ])('parses "$raw"', ({ raw, expected }) => {
    expect(parseAnswerNumber(raw)).toMatchObject(expected);
  });

  it('accepts only the unit of the frame', () => {
    expect(parseAnswerNumber('5 грн', 'грн')).toEqual({ ...valid(5), unit: 'грн' });
    expect(parseAnswerNumber('5 %', 'грн')).toMatchObject(invalid('format'));
    expect(parseAnswerNumber('5 грн')).toMatchObject(invalid('format'));
  });

  it('keeps the typed text as raw and the typed unit, within the contract bounds', () => {
    const build = (raw: string, unit?: string) =>
      buildNumberAnswerValue(parseAnswerNumber(raw, unit), raw);
    expect(build('  1 000,5 ', 'грн')).toEqual({ check: 'number', value: 1000.5, raw: '1 000,5' });
    expect(build('3,5 грн', 'грн')).toEqual({
      check: 'number',
      value: 3.5,
      raw: '3,5 грн',
      unit: 'грн',
    });
    const long = `0,${'1'.repeat(70)}`;
    expect(build(long)).toEqual({ check: 'number', value: Number(long.replace(',', '.')) });
    expect(buildNumberAnswerValue(parseAnswerNumber('1'), '   ')).toEqual({
      check: 'number',
      value: 1,
    });
    expect(build('1,000', 'грн')).toBeNull();
    expect(build('')).toBeNull();
    expect(build('abc')).toBeNull();
  });
});

describe('canSubmitAnswer and buildCheckPayload', () => {
  const numPrimitive: AnswerFramePrimitive = { answer: 'mt-num', check: 'number', unit: '%' };
  const dirPrimitive: AnswerFramePrimitive = {
    answer: 'mt-dir',
    check: 'direction',
    directions: ['left', 'right'],
  };
  const choicePrimitive: AnswerFramePrimitive = {
    answer: 'mt-ch',
    check: 'choice',
    options: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
  };
  const freePrimitive: AnswerFramePrimitive = { answer: 'mt-free', check: 'freehand' };

  const conf: Confidence = 'confident';

  it('enforces the enabled rule for number checks', () => {
    const validState: AnswerFrameState = {
      confidence: conf,
      rawNumber: '3,5',
      numberStatus: 'valid',
      numberError: null,
      value: { check: 'number', value: 3.5 },
    };
    const invalidState: AnswerFrameState = {
      confidence: conf,
      rawNumber: '1,000',
      numberStatus: 'invalid',
      numberError: 'ambiguous',
      value: null,
    };

    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: { ...validState, confidence: null },
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: invalidState,
        answerMarkCount: 2,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: validState,
        answerMarkCount: 0,
        pending: true,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: validState,
        answerMarkCount: 0,
        pending: false,
        inFlight: true,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a1', {
        primitive: numPrimitive,
        state: validState,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toEqual({
      frameId: 'a1',
      taskId: 'mt-num',
      confidence: 'confident',
      answer: { check: 'number', value: 3.5 },
    });
  });

  it('enforces the enabled rule for direction checks', () => {
    const validState: AnswerFrameState = {
      ...createEmptyAnswerState(),
      confidence: 'unsure',
      value: { check: 'direction', value: 'right' },
    };
    const disallowedState: AnswerFrameState = {
      ...createEmptyAnswerState(),
      confidence: 'unsure',
      value: { check: 'direction', value: 'up' },
    };

    expect(
      canSubmitAnswer({
        primitive: dirPrimitive,
        state: { ...validState, confidence: null },
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: dirPrimitive,
        state: disallowedState,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a2', {
        primitive: dirPrimitive,
        state: validState,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toEqual({
      frameId: 'a2',
      taskId: 'mt-dir',
      confidence: 'unsure',
      answer: { check: 'direction', value: 'right' },
    });
  });

  it('enforces the enabled rule for choice checks', () => {
    const validState: AnswerFrameState = {
      ...createEmptyAnswerState(),
      confidence: 'guessing',
      value: { check: 'choice', optionId: 'b' },
    };
    const unknownOptState: AnswerFrameState = {
      ...createEmptyAnswerState(),
      confidence: 'guessing',
      value: { check: 'choice', optionId: 'z' },
    };

    expect(
      canSubmitAnswer({
        primitive: choicePrimitive,
        state: { ...validState, confidence: null },
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: choicePrimitive,
        state: unknownOptState,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a3', {
        primitive: choicePrimitive,
        state: validState,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toEqual({
      frameId: 'a3',
      taskId: 'mt-ch',
      confidence: 'guessing',
      answer: { check: 'choice', optionId: 'b' },
    });
  });

  it('enforces confidence + at least one student answer mark for freehand checks', () => {
    const withConf: AnswerFrameState = { ...createEmptyAnswerState(), confidence: 'confident' };

    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: createEmptyAnswerState(),
        answerMarkCount: 3,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: withConf,
        answerMarkCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: withConf,
        answerMarkCount: 1,
        isEditingText: true,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: withConf,
        answerMarkCount: 1,
        pending: true,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a4', {
        primitive: freePrimitive,
        state: withConf,
        answerMarkCount: 1,
        pending: false,
      }),
    ).toEqual({
      frameId: 'a4',
      taskId: 'mt-free',
      confidence: 'confident',
      answer: null,
    });
  });
});

describe('reconcileAnswerStates', () => {
  const answered: AnswerFrameState = {
    ...createEmptyAnswerState(),
    confidence: 'confident',
    value: { check: 'direction', value: 'left' },
  };
  const doc = (primitive: AnswerFramePrimitive | null): BoardElement[] => [
    { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'Step 1' } },
    ...(primitive ? [{ id: 'a1', author: 'tutor' as const, parentId: 'f1', primitive }] : []),
  ];
  const direction: AnswerFramePrimitive = {
    answer: 'mt-1',
    check: 'direction',
    directions: ['left', 'right'],
  };

  function reconciled(next: AnswerFramePrimitive | null) {
    const states = new Map<string, AnswerFrameState>();
    const keys = new Map<string, string>();
    expect(reconcileAnswerStates(states, keys, doc(direction))).toEqual({
      added: ['a1'],
      reset: [],
    });
    states.set('a1', answered);
    const result = reconcileAnswerStates(states, keys, doc(next));
    return { states, keys, result };
  }

  it('keeps the answer while the question is the same', () => {
    const { states, result } = reconciled({ ...direction });
    expect(states.get('a1')).toBe(answered);
    expect(result).toEqual({ added: [], reset: [] });
  });

  it.each<{ change: string; next: AnswerFramePrimitive }>([
    { change: 'taskId', next: { ...direction, answer: 'mt-2' } },
    { change: 'directions', next: { ...direction, directions: ['left', 'up'] } },
    { change: 'check type', next: { answer: 'mt-1', check: 'freehand' } },
    { change: 'unit', next: { answer: 'mt-1', check: 'number', unit: 'грн' } },
  ])('drops answer and confidence when the $change changes', ({ next }) => {
    const { states, result } = reconciled(next);
    expect(states.has('a1')).toBe(false);
    expect(result).toEqual({ added: [], reset: ['a1'] });
  });

  it('removes the state of a removed frame', () => {
    const { states, keys } = reconciled(null);
    expect(states.size).toBe(0);
    expect(keys.size).toBe(0);
  });
});

describe('strokeInkInRect', () => {
  const rect = { x: 100, y: 100, width: 200, height: 100 };
  const stroke = (
    x: number,
    y: number,
    points: readonly (readonly [number, number])[],
    angle = 0,
  ) => ({ x, y, width: 0, height: 0, angle, points });

  it.each([
    { name: 'a point inside', s: stroke(150, 150, [[0, 0]]), ink: true },
    {
      name: 'a segment passing through',
      s: stroke(50, 150, [
        [0, 0],
        [300, 0],
      ]),
      ink: true,
    },
    {
      name: 'a diagonal cutting a corner',
      s: stroke(80, 130, [
        [0, 0],
        [60, -60],
      ]),
      ink: true,
    },
    {
      name: 'a diagonal missing the corner',
      s: stroke(60, 120, [
        [0, 0],
        [50, -50],
      ]),
      ink: false,
    },
    {
      name: 'an L shape around the corner',
      s: stroke(50, 150, [
        [0, 0],
        [0, -100],
        [200, -100],
      ]),
      ink: false,
    },
    {
      name: 'a loop around the frame',
      s: stroke(50, 50, [
        [0, 0],
        [300, 0],
        [300, 200],
        [0, 200],
        [0, 0],
      ]),
      ink: false,
    },
    {
      name: 'a rotated stroke entering',
      s: stroke(
        150,
        70,
        [
          [0, 0],
          [100, 0],
        ],
        Math.PI / 2,
      ),
      ink: true,
    },
  ])('$name', ({ s, ink }) => {
    expect(strokeInkInRect(s, rect)).toBe(ink);
  });
});

describe('frame isolation and viewport geometry', () => {
  const frame = { id: 'target', x: 100, y: 100, width: 200, height: 150 };

  it('includes only target-frame elements and overlapping free-canvas student ink', () => {
    const inside = {
      id: 's1',
      type: 'freedraw',
      frameId: 'target',
      x: 120,
      y: 120,
      width: 50,
      height: 20,
    };
    const otherFrameOverlapping = {
      id: 's2',
      type: 'freedraw',
      frameId: 'other',
      x: 110,
      y: 110,
      width: 80,
      height: 40,
    };
    const freeOutside = {
      id: 's3',
      type: 'freedraw',
      frameId: null,
      x: 400,
      y: 400,
      width: 60,
      height: 30,
    };
    const freeCrossing = {
      id: 's4',
      type: 'freedraw',
      frameId: null,
      x: 50,
      y: 120,
      width: 100,
      height: 20,
    };
    const deletedInside = {
      id: 's5',
      type: 'freedraw',
      frameId: 'target',
      isDeleted: true,
      x: 120,
      y: 120,
      width: 50,
      height: 20,
    };
    const tutorOther = {
      id: 't9',
      type: 'text',
      frameId: 'other',
      x: 110,
      y: 110,
      width: 40,
      height: 20,
      customData: { author: 'tutor' },
    };

    expect(isElementInFrameSnapshot(inside, frame)).toBe(true);
    expect(isElementInFrameSnapshot(otherFrameOverlapping, frame)).toBe(false);
    expect(isElementInFrameSnapshot(freeOutside, frame)).toBe(false);
    expect(isElementInFrameSnapshot(freeCrossing, frame)).toBe(true);
    expect(isElementInFrameSnapshot(deletedInside, frame)).toBe(false);
    expect(isElementInFrameSnapshot(tutorOther, frame)).toBe(false);

    expect(isStudentStrokeInFrame(inside, frame)).toBe(true);
    expect(isStudentStrokeInFrame(otherFrameOverlapping, frame)).toBe(false);
    expect(isStudentStrokeInFrame(freeOutside, frame)).toBe(false);
    expect(isStudentStrokeInFrame(freeCrossing, frame)).toBe(true);
    expect(isStudentStrokeInFrame(deletedInside, frame)).toBe(false);
    expect(isStudentStrokeInFrame({ ...inside, type: 'rectangle' }, frame)).toBe(false);
  });

  it('counts freedraw, text, line, arrow, rectangle, ellipse, and diamond inside the frame', () => {
    const base = {
      id: 'm1',
      frameId: 'target' as string | null,
      x: 120,
      y: 120,
      width: 60,
      height: 30,
    };
    const linear = (type: 'line' | 'arrow', points: readonly (readonly [number, number])[]) => ({
      ...base,
      type,
      points,
    });

    // Counted element types
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'freedraw', width: 0, height: 0 }, frame),
    ).toBe(true);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'text', text: 'P = 10' }, frame)).toBe(true);
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'text', text: 'x', width: 0, height: 0 }, frame),
    ).toBe(true);
    expect(
      isStudentAnswerMarkInFrame(
        linear('line', [
          [0, 0],
          [50, 0],
        ]),
        frame,
      ),
    ).toBe(true);
    expect(
      isStudentAnswerMarkInFrame(
        linear('arrow', [
          [0, 0],
          [50, 20],
        ]),
        frame,
      ),
    ).toBe(true);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'rectangle' }, frame)).toBe(true);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'ellipse' }, frame)).toBe(true);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'diamond' }, frame)).toBe(true);

    // Excluded text & bound text
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'text', text: '' }, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'text', text: '   \n\t ' }, frame)).toBe(
      false,
    );
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'text' }, frame)).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        { ...base, type: 'text', text: 'label', containerId: 'rect-1' },
        frame,
      ),
    ).toBe(false);
    expect(
      isStudentAnswerContentInFrame(
        { ...base, type: 'text', text: 'label', containerId: 'rect-1' },
        frame,
      ),
    ).toBe(true);

    // Zero-size elements (click without drag)
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'rectangle', width: 0, height: 0 }, frame),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'rectangle', width: 40, height: 0 }, frame),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'ellipse', width: 0, height: 0 }, frame),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'diamond', width: 0, height: 0 }, frame),
    ).toBe(false);
    expect(isStudentAnswerMarkInFrame(linear('line', [[0, 0]]), frame)).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        linear('arrow', [
          [0, 0],
          [0, 0],
        ]),
        frame,
      ),
    ).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'arrow', width: 0, height: 0 }, frame)).toBe(
      false,
    );

    // L-shaped arrow around the frame corner does not enter the frame
    expect(
      isStudentAnswerMarkInFrame(
        {
          id: 'l-arrow',
          type: 'arrow',
          frameId: null,
          x: 50,
          y: 150,
          width: 200,
          height: 100,
          points: [
            [0, 0],
            [0, -100],
            [200, -100],
          ],
        },
        frame,
      ),
    ).toBe(false);

    // Non-answer element types, deleted, tutor, other frame, outside
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'image' }, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'frame' }, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'embeddable' }, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...base, type: 'rectangle', isDeleted: true }, frame)).toBe(
      false,
    );
    expect(
      isStudentAnswerMarkInFrame(
        { ...base, type: 'text', text: 'Tutor', customData: { author: 'tutor' } },
        frame,
      ),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...base, type: 'rectangle', frameId: 'other' }, frame),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        { ...base, type: 'rectangle', frameId: null, x: 500, y: 500 },
        frame,
      ),
    ).toBe(false);
  });

  it('handles negative dimensions and zero-thickness strokes in bboxOverlapsRect', () => {
    expect(bboxOverlapsRect({ x: 150, y: 150, width: -100, height: -20 }, frame)).toBe(true);
    expect(bboxOverlapsRect({ x: 120, y: 120, width: 40, height: 0 }, frame)).toBe(true);
    expect(bboxOverlapsRect({ x: 120, y: 120, width: 0, height: 0 }, frame)).toBe(true);
    expect(bboxOverlapsRect({ x: 50, y: 50, width: 0, height: 0 }, frame)).toBe(false);
  });

  it('uses stroke points: x/y is the stroke start, not the top-left corner', () => {
    // Starts right of the frame and runs leftwards into it (width is positive in Excalidraw).
    const leftwards = {
      x: frame.x + frame.width + 50,
      y: frame.y + 20,
      width: 100,
      height: 0,
      points: [
        [0, 0],
        [-100, 0],
      ] as const,
    };
    expect(bboxOverlapsRect(leftwards, frame)).toBe(true);
    // Starts just inside the left edge and runs leftwards, away from the frame interior.
    const upwardsOutside = {
      x: frame.x + 10,
      y: frame.y - 10,
      width: 0,
      height: 100,
      points: [
        [0, 0],
        [0, -100],
      ] as const,
    };
    expect(bboxOverlapsRect(upwardsOutside, frame)).toBe(false);
  });

  it('applies rotation around the bbox center', () => {
    // A horizontal stroke above the frame, rotated 90 degrees, reaches down into it.
    const stroke = {
      x: frame.x + 20,
      y: frame.y - 30,
      width: 100,
      height: 0,
      points: [
        [0, 0],
        [100, 0],
      ] as const,
    };
    expect(bboxOverlapsRect(stroke, frame)).toBe(false);
    expect(bboxOverlapsRect({ ...stroke, angle: Math.PI / 2 }, frame)).toBe(true);
  });

  it('maps scene rects to container CSS rects across scroll and zoom', () => {
    expect(
      sceneRectToContainerRect(
        { x: 100, y: 200, w: 400, h: 300 },
        { scrollX: -20, scrollY: 10, zoom: 1.5 },
      ),
    ).toEqual({ x: 120, y: 315, w: 600, h: 450 });
  });
});

describe('resolveAnswerFrameLabels', () => {
  it('merges partial overrides without dropping default nested labels', () => {
    const labels = resolveAnswerFrameLabels({
      checkButton: 'Submit',
      confidence: { confident: 'Sure' },
      directions: { left: 'Left' },
    });
    expect(labels.checkButton).toBe('Submit');
    expect(labels.confidence).toEqual({
      ...DEFAULT_ANSWER_FRAME_LABELS.confidence,
      confident: 'Sure',
    });
    expect(labels.directions).toEqual({
      ...DEFAULT_ANSWER_FRAME_LABELS.directions,
      left: 'Left',
    });
  });
});
