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
  isStudentStrokeInFrame,
  parseNumberInput,
  reconcileAnswerStates,
  resolveAnswerFrameLabels,
  sceneRectToContainerRect,
  type AnswerFrameState,
} from './index';

describe('parseNumberInput', () => {
  it.each([
    { raw: '', expected: { status: 'empty', value: null } },
    { raw: '   \t\n ', expected: { status: 'empty', value: null } },
    { raw: '0', expected: { status: 'valid', value: 0 } },
    { raw: '-0', expected: { status: 'valid', value: 0 } },
    { raw: '−0', expected: { status: 'valid', value: 0 } },
    { raw: '42', expected: { status: 'valid', value: 42 } },
    { raw: '+42', expected: { status: 'valid', value: 42 } },
    { raw: '-2', expected: { status: 'valid', value: -2 } },
    { raw: '−2', expected: { status: 'valid', value: -2 } },
    { raw: '3,5', expected: { status: 'valid', value: 3.5 } },
    { raw: '3.5', expected: { status: 'valid', value: 3.5 } },
    { raw: '  −12,75  ', expected: { status: 'valid', value: -12.75 } },
    { raw: '+0,025', expected: { status: 'valid', value: 0.025 } },
    { raw: '0.125', expected: { status: 'valid', value: 0.125 } },
    { raw: '0,000', expected: { status: 'valid', value: 0 } },
    { raw: '.5', expected: { status: 'valid', value: 0.5 } },
    { raw: ',5', expected: { status: 'valid', value: 0.5 } },
    { raw: '1000,5', expected: { status: 'valid', value: 1000.5 } },
    { raw: '1000.500', expected: { status: 'valid', value: 1000.5 } },
    { raw: '3,1415', expected: { status: 'valid', value: 3.1415 } },
    // Ambiguous thousands vs decimal separators — never silently guessed
    { raw: '1,000', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '1.000', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '−1,000', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '12,345', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '999.999', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '1,234.56', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '1.234,56', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '1,234,567', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    { raw: '1.2.3', expected: { status: 'invalid', value: null, reason: 'ambiguous' } },
    // Invalid formats
    { raw: 'abc', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '12abc', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '1 000', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '5.', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '5,', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '-', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '−', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '+', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '.', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: ',', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: '1e3', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: 'NaN', expected: { status: 'invalid', value: null, reason: 'format' } },
    { raw: 'Infinity', expected: { status: 'invalid', value: null, reason: 'format' } },
    // Overflow
    { raw: '9'.repeat(400), expected: { status: 'invalid', value: null, reason: 'non_finite' } },
  ])('parses "$raw"', ({ raw, expected }) => {
    expect(parseNumberInput(raw)).toEqual(expected);
  });

  it('converts only valid parses to AnswerValue', () => {
    expect(buildNumberAnswerValue(parseNumberInput('3,5'), '3,5', 'грн')).toEqual({
      check: 'number',
      value: 3.5,
    });
    expect(buildNumberAnswerValue(parseNumberInput('1,000'), '1,000', 'грн')).toBeNull();
    expect(buildNumberAnswerValue(parseNumberInput(''), '')).toBeNull();
    expect(buildNumberAnswerValue(parseNumberInput('abc'), 'abc')).toBeNull();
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
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: invalidState,
        strokeCount: 2,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: validState,
        strokeCount: 0,
        pending: true,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: numPrimitive,
        state: validState,
        strokeCount: 0,
        pending: false,
        inFlight: true,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a1', {
        primitive: numPrimitive,
        state: validState,
        strokeCount: 0,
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
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: dirPrimitive,
        state: disallowedState,
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a2', {
        primitive: dirPrimitive,
        state: validState,
        strokeCount: 0,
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
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: choicePrimitive,
        state: unknownOptState,
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a3', {
        primitive: choicePrimitive,
        state: validState,
        strokeCount: 0,
        pending: false,
      }),
    ).toEqual({
      frameId: 'a3',
      taskId: 'mt-ch',
      confidence: 'guessing',
      answer: { check: 'choice', optionId: 'b' },
    });
  });

  it('enforces confidence + at least one student stroke for freehand checks', () => {
    const withConf: AnswerFrameState = { ...createEmptyAnswerState(), confidence: 'confident' };

    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: createEmptyAnswerState(),
        strokeCount: 3,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: withConf,
        strokeCount: 0,
        pending: false,
      }),
    ).toBe(false);
    expect(
      canSubmitAnswer({
        primitive: freePrimitive,
        state: withConf,
        strokeCount: 1,
        pending: true,
      }),
    ).toBe(false);
    expect(
      buildCheckPayload('a4', {
        primitive: freePrimitive,
        state: withConf,
        strokeCount: 1,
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
  it('deletes removed frames, keeps matching frames, and clears incompatible values', () => {
    const states = new Map<string, AnswerFrameState>([
      [
        'a1',
        {
          confidence: 'confident',
          rawNumber: '3,5',
          numberStatus: 'valid',
          numberError: null,
          value: { check: 'number', value: 3.5 },
        },
      ],
      [
        'a2',
        {
          ...createEmptyAnswerState(),
          confidence: 'unsure',
          value: { check: 'direction', value: 'up' },
        },
      ],
      [
        'gone',
        {
          ...createEmptyAnswerState(),
          confidence: 'guessing',
          value: { check: 'choice', optionId: 'x' },
        },
      ],
    ]);

    const elements: BoardElement[] = [
      { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'Step 1' } },
      {
        id: 'a1',
        author: 'tutor',
        parentId: 'f1',
        primitive: { answer: 'mt-1', check: 'number' },
      },
      {
        id: 'a2',
        author: 'tutor',
        parentId: 'f1',
        // `up` is no longer offered
        primitive: { answer: 'mt-2', check: 'direction', directions: ['left', 'right'] },
      },
    ];

    expect(reconcileAnswerStates(states, elements)).toBe(true);
    expect(states.has('gone')).toBe(false);
    expect(states.get('a1')?.value).toEqual({ check: 'number', value: 3.5 });
    expect(states.get('a1')?.confidence).toBe('confident');
    expect(states.get('a2')?.value).toBeNull();
    expect(states.get('a2')?.confidence).toBe('unsure');
    // Second run is a no-op
    expect(reconcileAnswerStates(states, elements)).toBe(false);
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
