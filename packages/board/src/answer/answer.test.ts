import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnswerFramePrimitive, BoardElement, Confidence } from '@tutor/contracts';
import type { BoardController } from '../controller';
import {
  AnswerFramesOverlay,
  DEFAULT_ANSWER_FRAME_LABELS,
  bboxOverlapsRect,
  buildCheckPayload,
  buildNumberAnswerValue,
  canSubmitAnswer,
  canSubmitAnswerWithoutConfidence,
  closedShapeOutlineInRect,
  createEmptyAnswerState,
  frameHitsClosedLineInterior,
  getCornerRadius,
  isClosedLine,
  isElementInFrameSnapshot,
  isFillVisible,
  isStrokeVisible,
  isStudentAnswerContentInFrame,
  isStudentAnswerMarkInFrame,
  isStudentStrokeInFrame,
  parseAnswerNumber,
  reconcileAnswerStates,
  resolveAnswerFrameLabels,
  sceneRectToContainerRect,
  strokeInkInRect,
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

describe('visibility and closed-shape geometry (BOARD-16)', () => {
  const frame = { id: 'target', x: 100, y: 100, width: 200, height: 100 };

  it('checks opacity and colour visibility (undefined stroke/opacity count as visible, undefined fill does not)', () => {
    expect(isStrokeVisible({})).toBe(true);
    expect(isStrokeVisible({ opacity: 100, strokeColor: '#1e1e1e' })).toBe(true);
    expect(isStrokeVisible({ opacity: 50, strokeColor: '#1e1e1e80' })).toBe(true);
    expect(isStrokeVisible({ opacity: 0, strokeColor: '#1e1e1e' })).toBe(false);
    expect(isStrokeVisible({ opacity: 100, strokeColor: 'transparent' })).toBe(false);
    expect(isStrokeVisible({ opacity: 100, strokeColor: ' TRANSPARENT ' })).toBe(false);
    expect(isStrokeVisible({ opacity: 100, strokeColor: '' })).toBe(false);
    expect(isStrokeVisible({ opacity: 100, strokeColor: '#1e1e1e00' })).toBe(false);
    expect(isStrokeVisible({ opacity: 100, strokeColor: '#f000' })).toBe(false);

    expect(isFillVisible({})).toBe(false);
    expect(isFillVisible({ backgroundColor: 'transparent' })).toBe(false);
    expect(isFillVisible({ backgroundColor: '#a5d8ff00' })).toBe(false);
    expect(isFillVisible({ backgroundColor: '' })).toBe(false);
    expect(isFillVisible({ backgroundColor: '#a5d8ff', opacity: 0 })).toBe(false);
    expect(isFillVisible({ backgroundColor: '#a5d8ff', opacity: 100 })).toBe(true);
  });

  it('rejects transparent rectangles around the frame and accepts filled or crossing rectangles', () => {
    const around = {
      id: 'r-around',
      type: 'rectangle',
      frameId: null,
      x: 50,
      y: 50,
      width: 300,
      height: 200,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      opacity: 100,
    };
    expect(isStudentAnswerMarkInFrame(around, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...around, backgroundColor: '#a5d8ff' }, frame)).toBe(true);
    expect(
      isStudentAnswerMarkInFrame(
        { ...around, strokeColor: 'transparent', backgroundColor: '#a5d8ff' },
        frame,
      ),
    ).toBe(true);

    // Outline crossing the left edge of the frame counts even with transparent background.
    expect(
      isStudentAnswerMarkInFrame({ ...around, x: 50, y: 120, width: 100, height: 50 }, frame),
    ).toBe(true);

    // Transparent stroke and no fill inside the frame do not count.
    expect(
      isStudentAnswerMarkInFrame(
        {
          ...around,
          frameId: 'target',
          x: 120,
          y: 120,
          width: 60,
          height: 30,
          strokeColor: 'transparent',
          backgroundColor: 'transparent',
        },
        frame,
      ),
    ).toBe(false);
    // Zero opacity disables even a filled shape inside the frame.
    expect(
      isStudentAnswerMarkInFrame(
        {
          ...around,
          frameId: 'target',
          x: 120,
          y: 120,
          width: 60,
          height: 30,
          backgroundColor: '#a5d8ff',
          opacity: 0,
        },
        frame,
      ),
    ).toBe(false);
  });

  it('respects rotation for closed shapes (outline and fill)', () => {
    // Thin bar centered at (80, 80), tilted -45 deg: AABB overlaps (100, 100), shape misses it.
    const missingBar = {
      id: 'rot-miss',
      type: 'rectangle',
      frameId: null,
      x: 30,
      y: 75,
      width: 100,
      height: 10,
      angle: -Math.PI / 4,
      strokeColor: '#1e1e1e',
      backgroundColor: '#a5d8ff',
    };
    expect(bboxOverlapsRect(missingBar, frame)).toBe(true);
    expect(closedShapeOutlineInRect(missingBar, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(missingBar, frame)).toBe(false);

    // Horizontal bar above the frame enters when rotated 90 deg.
    const enteringBar = {
      id: 'rot-hit',
      type: 'rectangle',
      frameId: null,
      x: 150,
      y: 70,
      width: 100,
      height: 10,
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
    };
    expect(isStudentAnswerMarkInFrame(enteringBar, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...enteringBar, angle: Math.PI / 2 }, frame)).toBe(true);
  });

  it('rejects ellipses and diamonds whose bbox only touches the frame corner', () => {
    // Circle centered at (55, 55), r = 55: bbox [0..110, 0..110] overlaps corner, distance to (100, 100) is 63.6 > 55.
    const cornerEllipse = {
      id: 'el-corner',
      type: 'ellipse',
      frameId: null,
      x: 0,
      y: 0,
      width: 110,
      height: 110,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
    };
    expect(bboxOverlapsRect(cornerEllipse, frame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(cornerEllipse, frame)).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...cornerEllipse, backgroundColor: '#ffec99' }, frame),
    ).toBe(false);

    // Diamond centered at (60, 60), hw = hh = 60: bbox [0..120, 0..120] overlaps corner, x+y <= 180 < 200.
    const cornerDiamond = {
      id: 'dia-corner',
      type: 'diamond',
      frameId: null,
      x: 0,
      y: 0,
      width: 120,
      height: 120,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
    };
    expect(bboxOverlapsRect(cornerDiamond, frame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(cornerDiamond, frame)).toBe(false);
    expect(
      isStudentAnswerMarkInFrame({ ...cornerDiamond, backgroundColor: '#ffec99' }, frame),
    ).toBe(false);

    // Larger filled ellipse/diamond containing the whole frame counts; transparent ones around it do not.
    const bigEllipse = {
      ...cornerEllipse,
      x: -50,
      y: -50,
      width: 500,
      height: 400,
    };
    expect(isStudentAnswerMarkInFrame(bigEllipse, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame({ ...bigEllipse, backgroundColor: '#d0bfff' }, frame)).toBe(
      true,
    );
  });

  it('requires visible opacity and stroke colour for freedraw, text, line, and arrow', () => {
    const common = {
      id: 'vis',
      frameId: 'target' as string | null,
      x: 120,
      y: 120,
      width: 60,
      height: 20,
    };
    expect(
      isStudentAnswerMarkInFrame(
        {
          ...common,
          type: 'freedraw',
          points: [
            [0, 0],
            [40, 10],
          ],
          opacity: 0,
        },
        frame,
      ),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        { ...common, type: 'text', text: 'Answer', strokeColor: 'transparent' },
        frame,
      ),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        {
          ...common,
          type: 'line',
          points: [
            [0, 0],
            [50, 0],
          ],
          strokeColor: '#00000000',
        },
        frame,
      ),
    ).toBe(false);
    expect(
      isStudentAnswerMarkInFrame(
        {
          ...common,
          type: 'arrow',
          points: [
            [0, 0],
            [50, 10],
          ],
          strokeColor: '',
        },
        frame,
      ),
    ).toBe(false);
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

describe('BOARD-15 host check mode and overlay rendering', () => {
  const numPrimitive: AnswerFramePrimitive = { answer: 'mt-num', check: 'number', unit: 'грн' };
  const dirPrimitive: AnswerFramePrimitive = {
    answer: 'mt-dir',
    check: 'direction',
    directions: ['left', 'right'],
  };
  const choicePrimitive: AnswerFramePrimitive = {
    answer: 'mt-ch',
    check: 'choice',
    options: [
      { id: 'a', label: 'Зросте' },
      { id: 'b', label: 'Зменшиться' },
    ],
  };

  it('checks readiness without confidence while keeping confidence mandatory for payloads', () => {
    const noConfValidNumber: AnswerFrameState = {
      confidence: null,
      rawNumber: '12',
      numberStatus: 'valid',
      numberError: null,
      value: { check: 'number', value: 12 },
    };
    const ctx = {
      primitive: numPrimitive,
      state: noConfValidNumber,
      answerMarkCount: 0,
      pending: false,
    };
    expect(canSubmitAnswer(ctx)).toBe(false);
    expect(canSubmitAnswerWithoutConfidence(ctx)).toBe(true);
    expect(buildCheckPayload('a1', ctx)).toBeNull();
    expect(buildCheckPayload('a1', ctx, { confidence: 'unsure' })).toEqual({
      frameId: 'a1',
      taskId: 'mt-num',
      confidence: 'unsure',
      answer: { check: 'number', value: 12 },
    });
    expect(canSubmitAnswerWithoutConfidence({ ...ctx, pending: true })).toBe(false);
    expect(
      buildCheckPayload('a1', { ...ctx, pending: true }, { confidence: 'confident' }),
    ).toBeNull();
    expect(
      canSubmitAnswerWithoutConfidence({
        primitive: { answer: 'mt-f', check: 'freehand' },
        state: createEmptyAnswerState(),
        answerMarkCount: 2,
        isEditingText: true,
        pending: false,
      }),
    ).toBe(false);
  });

  function mockOverlayController(
    primitives: readonly { id: string; primitive: AnswerFramePrimitive }[],
  ) {
    const docs: BoardElement[] = primitives.map((item) => ({
      id: item.id,
      author: 'tutor',
      parentId: 'f1',
      primitive: item.primitive,
    }));
    const frames: Record<string, { x: number; y: number; w: number; h: number }> = {};
    primitives.forEach((item, idx) => {
      frames[item.id] = { x: 40, y: 40 + idx * 240, w: 320, h: 180 };
    });
    return {
      subscribeAnswers: () => () => {},
      tryScene: () => ({ frames }),
      documentElements: () => docs,
      answerState: () => createEmptyAnswerState(),
      canSubmitAnswer: () => false,
      isCheckPending: () => false,
      isCheckInFlight: () => false,
      markInteraction: () => {},
      setAnswerRawNumber: () => {},
      setAnswerDirection: () => {},
      setAnswerChoice: () => {},
      setAnswerConfidence: () => {},
      submitCheck: () => false,
    } as unknown as BoardController;
  }

  it('keeps «Перевір», confidence radios, and «Твоя відповідь» label in default frame mode', () => {
    const controller = mockOverlayController([{ id: 'a1', primitive: numPrimitive }]);
    const html = renderToStaticMarkup(
      createElement(AnswerFramesOverlay, {
        controller,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        offset: { x: 0, y: 0 },
      }),
    );
    expect(html).toContain('data-check-controls="frame"');
    expect(html).toContain('tutor-answer-frame-label');
    expect(html).toContain(DEFAULT_ANSWER_FRAME_LABELS.answerFrameAria);
    expect(html).toContain(DEFAULT_ANSWER_FRAME_LABELS.checkButton);
    expect(html).toContain('tutor-answer-confidence');
    expect(html).toContain('tutor-answer-footer');
    expect(html).toContain('tutor-answer-input');
  });

  it('omits «Перевір», confidence radios, and footer in host mode while keeping answer inputs', () => {
    const controller = mockOverlayController([
      { id: 'a1', primitive: numPrimitive },
      { id: 'a2', primitive: dirPrimitive },
      { id: 'a3', primitive: choicePrimitive },
    ]);
    const html = renderToStaticMarkup(
      createElement(AnswerFramesOverlay, {
        controller,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        offset: { x: 0, y: 0 },
        checkControls: 'host',
      }),
    );
    expect(html).toContain('data-check-controls="host"');
    expect(html).toContain('tutor-answer-frame-label');
    expect(html).not.toContain(DEFAULT_ANSWER_FRAME_LABELS.checkButton);
    expect(html).not.toContain('tutor-answer-confidence');
    expect(html).not.toContain('tutor-answer-footer');
    expect(html).not.toContain('data-submit-frame-id');
    expect(html).toContain('tutor-answer-input');
    expect(html).toContain('data-direction="left"');
    expect(html).toContain('data-direction="right"');
    expect(html).toContain('tutor-answer-choice-option');
  });
});

describe('BOARD-15 geometry follow-ups (roundness and closed filled line)', () => {
  it('computes Excalidraw 0.18 corner radii for proportional (1/2) and adaptive (3) roundness', () => {
    expect(getCornerRadius(200, {})).toBe(0);
    expect(getCornerRadius(200, { roundness: null })).toBe(0);
    expect(getCornerRadius(200, { roundness: { type: 1 } })).toBe(50);
    expect(getCornerRadius(200, { roundness: { type: 2 } })).toBe(50);
    // Adaptive cutoff = 32 / 0.25 = 128
    expect(getCornerRadius(100, { roundness: { type: 3 } })).toBe(25);
    expect(getCornerRadius(128, { roundness: { type: 3 } })).toBe(32);
    expect(getCornerRadius(200, { roundness: { type: 3 } })).toBe(32);
    expect(getCornerRadius(200, { roundness: { type: 3, value: 20 } })).toBe(20);
    expect(getCornerRadius(60, { roundness: { type: 3, value: 20 } })).toBe(15);
  });

  it('excludes bare rounded-rectangle corners entering the frame by a few pixels', () => {
    // 200x200 rect at (0, 0): corner at (200, 200). Excalidraw draws a quadratic curve through the
    // corner; with adaptive r = 32 its middle is at (192, 192).
    const cornerFrame = { id: 'f', x: 196, y: 196, width: 100, height: 100 };
    const sharp = {
      id: 'rect-sharp',
      type: 'rectangle',
      frameId: null,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      strokeColor: '#2B568F',
      backgroundColor: '#DCE6F0',
    };
    const roundedAdaptive = { ...sharp, roundness: { type: 3 } };
    const roundedProp = { ...sharp, roundness: { type: 2 } };

    expect(closedShapeOutlineInRect(sharp, cornerFrame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(sharp, cornerFrame)).toBe(true);

    expect(closedShapeOutlineInRect(roundedAdaptive, cornerFrame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(roundedAdaptive, cornerFrame)).toBe(false);
    expect(closedShapeOutlineInRect(roundedProp, cornerFrame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(roundedProp, cornerFrame)).toBe(false);

    // A frame reaching past the arc IS counted.
    const hittingFrame = { id: 'f', x: 185, y: 185, width: 100, height: 100 };
    expect(closedShapeOutlineInRect(roundedAdaptive, hittingFrame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(roundedAdaptive, hittingFrame)).toBe(true);
  });

  it('excludes bare rounded-diamond tips entering the frame while keeping real hits', () => {
    // 200x200 diamond at (0, 0): top tip at (100, 0).
    // Both roundness types give a radius of 25.25 for a half-width of 101 (below the adaptive
    // cutoff of 128), so the middle of the cubic top arc sits about 6 px under the tip.
    const tipFrame = { id: 'f', x: 95, y: -20, width: 10, height: 25 };
    const sharp = {
      id: 'dia-sharp',
      type: 'diamond',
      frameId: null,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      strokeColor: '#2B568F',
      backgroundColor: '#DCE6F0',
    };
    const roundedProp = { ...sharp, roundness: { type: 2 } };
    const roundedAdaptive = { ...sharp, roundness: { type: 3 } };

    expect(closedShapeOutlineInRect(sharp, tipFrame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(sharp, tipFrame)).toBe(true);

    expect(closedShapeOutlineInRect(roundedProp, tipFrame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(roundedProp, tipFrame)).toBe(false);

    expect(closedShapeOutlineInRect(roundedAdaptive, tipFrame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(roundedAdaptive, tipFrame)).toBe(false);

    const deeperFrame = { id: 'f', x: 95, y: -20, width: 10, height: 35 };
    expect(closedShapeOutlineInRect(roundedProp, deeperFrame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(roundedProp, deeperFrame)).toBe(true);
  });

  it('follows the drawn curves: quadratic rectangle corners, per-axis diamond radii', () => {
    const base = {
      id: 'r',
      type: 'rectangle',
      frameId: null,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      strokeColor: '#2B568F',
      roundness: { type: 3 },
    };
    // A circular arc of radius 32 would stop at 190.6; the quadratic corner reaches 192.
    expect(closedShapeOutlineInRect(base, { x: 191, y: 191, width: 40, height: 40 })).toBe(true);
    expect(closedShapeOutlineInRect(base, { x: 193, y: 193, width: 40, height: 40 })).toBe(false);

    // 800x100 diamond: the horizontal radius is 32 (half-width 401), the vertical one 12.75, so
    // the right tip is cut by only about 8 px, not by a quarter of the smaller side.
    const wide = { ...base, type: 'diamond', width: 800, height: 100 };
    expect(closedShapeOutlineInRect(wide, { x: 790, y: 41, width: 40, height: 20 })).toBe(true);
    expect(closedShapeOutlineInRect(wide, { x: 794, y: 41, width: 40, height: 20 })).toBe(false);
  });

  it('closes a line by the same distance Excalidraw fills it (8 px)', () => {
    const line = (gap: number) => ({
      type: 'line',
      points: [
        [0, 0],
        [100, 0],
        [50, 80],
        [gap, 0],
      ] as const,
    });
    expect(isClosedLine(line(8))).toBe(true);
    expect(isClosedLine(line(9))).toBe(false);
  });

  it('counts closed filled lines with transparent stroke around the frame and rejects unfilled/open ones', () => {
    const frame = { id: 'target', x: 100, y: 100, width: 200, height: 100 };
    const loopPoints = [
      [0, 0],
      [320, 0],
      [320, 220],
      [0, 220],
      [0, 0],
    ] as const;
    const closedFilled = {
      id: 'l-filled',
      type: 'line',
      frameId: null,
      x: 40,
      y: 40,
      width: 320,
      height: 220,
      points: loopPoints,
      strokeColor: 'transparent',
      backgroundColor: '#DCE6F0',
      opacity: 100,
    };

    expect(isClosedLine(closedFilled)).toBe(true);
    expect(frameHitsClosedLineInterior(closedFilled, frame)).toBe(true);
    expect(isStudentAnswerMarkInFrame(closedFilled, frame)).toBe(true);

    // Unfilled closed line around the frame does NOT count.
    expect(
      isStudentAnswerMarkInFrame(
        { ...closedFilled, strokeColor: '#2B568F', backgroundColor: 'transparent' },
        frame,
      ),
    ).toBe(false);

    // Open loop (missing closing segment) does NOT count.
    const openLoop = {
      ...closedFilled,
      points: [
        [0, 0],
        [320, 0],
        [320, 220],
        [0, 220],
      ] as const,
    };
    expect(isClosedLine(openLoop)).toBe(false);
    expect(isStudentAnswerMarkInFrame(openLoop, frame)).toBe(false);

    // Zero opacity disables even a closed filled line.
    expect(isStudentAnswerMarkInFrame({ ...closedFilled, opacity: 0 }, frame)).toBe(false);

    // Small closed filled line wholly inside the frame with transparent stroke counts.
    const smallFilled = {
      ...closedFilled,
      x: 120,
      y: 120,
      width: 40,
      height: 30,
      points: [
        [0, 0],
        [40, 0],
        [20, 30],
        [0, 0],
      ] as const,
    };
    expect(isStudentAnswerMarkInFrame(smallFilled, frame)).toBe(true);

    // Degenerate collinear closed line with transparent stroke has zero area and does NOT count.
    const degenerate = {
      ...closedFilled,
      x: 120,
      y: 120,
      width: 40,
      height: 0,
      points: [
        [0, 0],
        [40, 0],
        [20, 0],
        [0, 0],
      ] as const,
    };
    expect(frameHitsClosedLineInterior(degenerate, frame)).toBe(false);
    expect(isStudentAnswerMarkInFrame(degenerate, frame)).toBe(false);
  });
});
