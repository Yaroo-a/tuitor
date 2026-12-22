import { describe, expect, it } from 'vitest';
import {
  AddElementInput,
  AddElementResult,
  AnnotationPrimitive,
  AnswerFramePrimitive,
  AnswerValue,
  Author,
  BOARD_WARNING_CODES,
  BoardElement,
  BoardElementId,
  BoardElementWarning,
  BoardElements,
  BoardPrimitive,
  BoardWarningCode,
  CurvePrimitive,
  DiagramPrimitive,
  FramePrimitive,
  FrameSnapshot,
  ImagePrimitive,
  MAX_BOARD_WARNING_MESSAGE_CHARS,
  MaterialRef,
  PRIMITIVE_KINDS,
  SeriesPrimitive,
  SlidePrimitive,
  TextPrimitive,
  UpdateElementInput,
  UpdateElementResult,
  boardApiSchemas,
  primitiveKind,
} from './board.js';
import { invalidPrimitives, specExamples, validPrimitives } from './fixtures/board.js';
import { MAX_IMAGE_BASE64_CHARS } from './provider.js';

const ownSchema = {
  frame: FramePrimitive,
  text: TextPrimitive,
  curve: CurvePrimitive,
  series: SeriesPrimitive,
  slide: SlidePrimitive,
  image: ImagePrimitive,
  diagram: DiagramPrimitive,
  annotation: AnnotationPrimitive,
} as const;

describe('SPEC examples', () => {
  it('cover all 8 primitives of the SPEC table', () => {
    expect(Object.keys(specExamples)).toHaveLength(8);
  });

  for (const [kind, json] of Object.entries(specExamples)) {
    it(`${kind}: ${json} is valid and keeps its shape`, () => {
      const value: unknown = JSON.parse(json);
      const own = ownSchema[kind as keyof typeof ownSchema].safeParse(value);
      expect(own.error).toBeUndefined();
      const any = BoardPrimitive.parse(value);
      expect(any).toEqual(value);
      expect(primitiveKind(any)).toBe(kind);
    });
  }
});

describe('valid primitives', () => {
  for (const [name, value] of Object.entries(validPrimitives)) {
    it(name, () => {
      expect(BoardPrimitive.safeParse(value).error).toBeUndefined();
    });
  }

  it('every primitive kind is reachable', () => {
    const all = [
      ...Object.values(specExamples).map((j) => JSON.parse(j) as unknown),
      ...Object.values(validPrimitives),
    ];
    const kinds = new Set(all.map((v) => primitiveKind(BoardPrimitive.parse(v))));
    expect([...kinds].sort()).toEqual([...PRIMITIVE_KINDS].sort());
  });
});

describe('invalid primitives are rejected', () => {
  for (const [name, value] of Object.entries(invalidPrimitives)) {
    it(name, () => {
      expect(BoardPrimitive.safeParse(value).success).toBe(false);
    });
  }
});

describe('answer frame (QUESTIONS п.2)', () => {
  it('has a widget for each check type', () => {
    const checks = Object.values(validPrimitives)
      .map((v) => AnswerFramePrimitive.safeParse(v))
      .filter((r) => r.success)
      .map((r) => r.data.check);
    expect(new Set(checks)).toEqual(new Set(['number', 'direction', 'choice', 'freehand']));
  });

  it('structured answer values parse; freehand has no widget value', () => {
    expect(AnswerValue.parse({ check: 'number', value: -1.5 })).toEqual({
      check: 'number',
      value: -1.5,
    });
    expect(
      AnswerValue.parse({ check: 'number', value: 12.5, raw: '  12,5  ', unit: ' % ' }),
    ).toEqual({
      check: 'number',
      value: 12.5,
      raw: '12,5',
      unit: '%',
    });
    expect(AnswerValue.safeParse({ check: 'number', value: 1, raw: 'x'.repeat(64) }).success).toBe(
      true,
    );
    expect(AnswerValue.safeParse({ check: 'number', value: 1, unit: 'u'.repeat(32) }).success).toBe(
      true,
    );
    expect(AnswerValue.safeParse({ check: 'direction', value: 'right' }).success).toBe(true);
    expect(AnswerValue.safeParse({ check: 'choice', optionId: 'b' }).success).toBe(true);
    expect(AnswerValue.safeParse({ check: 'freehand' }).success).toBe(false);
    expect(AnswerValue.safeParse({ check: 'number', value: Number.NaN }).success).toBe(false);
    expect(
      AnswerValue.safeParse({ check: 'number', value: Number.POSITIVE_INFINITY }).success,
    ).toBe(false);
  });

  it('validates optional raw and unit on AnswerValue number variant', () => {
    for (const badRaw of ['', '   ', 'x'.repeat(65), 123]) {
      expect(AnswerValue.safeParse({ check: 'number', value: 1, raw: badRaw }).success).toBe(false);
    }
    for (const badUnit of ['', '   ', 'u'.repeat(33), 42]) {
      expect(AnswerValue.safeParse({ check: 'number', value: 1, unit: badUnit }).success).toBe(
        false,
      );
    }
    expect(AnswerValue.safeParse({ check: 'number', value: 1, extra: true }).success).toBe(false);
    expect(
      AnswerValue.safeParse({ check: 'direction', value: 'right', raw: 'right' }).success,
    ).toBe(false);
    expect(AnswerValue.safeParse({ check: 'choice', optionId: 'b', unit: '%' }).success).toBe(
      false,
    );
  });
});

describe('ids and author', () => {
  it('BoardElementId', () => {
    for (const ok of ['frame-1', 'el_42', 'A', 'x'.repeat(64)])
      expect(BoardElementId.safeParse(ok).success).toBe(true);
    for (const bad of ['', '<id>', '-start', 'with space', 'x'.repeat(65), 'a/b', 42]) {
      expect(BoardElementId.safeParse(bad).success).toBe(false);
    }
  });

  it('author is tutor or student only', () => {
    expect(Author.options).toEqual(['tutor', 'student']);
    expect(Author.safeParse('agent').success).toBe(false);
  });

  it('BoardElement carries author and parent, no geometry', () => {
    const el = {
      id: 'text-1',
      author: 'tutor',
      parentId: 'frame-1',
      primitive: { text: 'Y = C + I + G', latex: true },
    };
    expect(BoardElement.parse(el)).toEqual(el);
    expect(BoardElement.safeParse({ ...el, author: undefined }).success).toBe(false);
    expect(BoardElement.safeParse({ ...el, x: 0, y: 0 }).success).toBe(false);
    expect(
      BoardElement.safeParse({ ...el, parentId: null, primitive: { frame: 'Крок 1' } }).success,
    ).toBe(true);
    // Top-level frame cannot have a parent; answer frame must have a parent; no self-parent.
    expect(
      BoardElement.safeParse({
        id: 'frame-nested',
        author: 'tutor',
        parentId: 'frame-1',
        primitive: { frame: 'Nested' },
      }).success,
    ).toBe(false);
    expect(
      BoardElement.safeParse({
        id: 'answer-1',
        author: 'tutor',
        parentId: null,
        primitive: { answer: 'task-1', check: 'freehand' },
      }).success,
    ).toBe(false);
    expect(
      BoardElement.safeParse({
        id: 'answer-1',
        author: 'tutor',
        parentId: 'frame-1',
        primitive: { answer: 'task-1', check: 'freehand' },
      }).success,
    ).toBe(true);
    expect(
      BoardElement.safeParse({
        id: 'el-1',
        author: 'tutor',
        parentId: 'el-1',
        primitive: { text: 'self' },
      }).success,
    ).toBe(false);
  });

  it('BoardElements enforces answer-frame parent is a tutor frame and answer cannot be a parent', () => {
    const tutorFrame = {
      id: 'frame-1',
      author: 'tutor',
      parentId: null,
      primitive: { frame: 'Крок 1' },
    };
    const textEl = {
      id: 'text-1',
      author: 'tutor',
      parentId: 'frame-1',
      primitive: { text: 'Y = C + I + G', latex: true },
    };
    const answerEl = {
      id: 'answer-1',
      author: 'tutor',
      parentId: 'frame-1',
      primitive: { answer: 'task-1', check: 'freehand' },
    };
    expect(BoardElements.safeParse([tutorFrame, textEl, answerEl]).success).toBe(true);

    // Answer frame pointing to a non-frame element (text) is rejected.
    expect(
      BoardElements.safeParse([tutorFrame, textEl, { ...answerEl, parentId: 'text-1' }]).success,
    ).toBe(false);

    // Answer frame pointing to a student frame is rejected.
    expect(BoardElements.safeParse([{ ...tutorFrame, author: 'student' }, answerEl]).success).toBe(
      false,
    );

    // Answer frame cannot be a parent of another element.
    expect(
      BoardElements.safeParse([tutorFrame, answerEl, { ...textEl, parentId: 'answer-1' }]).success,
    ).toBe(false);

    // Answer frame cannot be a parent of another answer frame.
    expect(
      BoardElements.safeParse([
        tutorFrame,
        answerEl,
        {
          id: 'answer-2',
          author: 'tutor',
          parentId: 'answer-1',
          primitive: { answer: 'task-2', check: 'freehand' },
        },
      ]).success,
    ).toBe(false);

    // Unknown parentId and duplicate ids are rejected.
    expect(BoardElements.safeParse([answerEl]).success).toBe(false);
    expect(BoardElements.safeParse([tutorFrame, tutorFrame]).success).toBe(false);
  });
});

describe('BoardApi inputs', () => {
  it('add: a frame is top-level, everything else names its frame', () => {
    expect(AddElementInput.safeParse({ element: { frame: 'Крок 1' } }).success).toBe(true);
    expect(
      AddElementInput.safeParse({ frameId: 'frame-1', element: { curve: 'demand' } }).success,
    ).toBe(true);
    expect(
      AddElementInput.safeParse({
        frameId: 'frame-1',
        element: { answer: 't1', check: 'freehand' },
      }).success,
    ).toBe(true);
    expect(AddElementInput.safeParse({ element: { curve: 'demand' } }).success).toBe(false);
    expect(
      AddElementInput.safeParse({ frameId: 'frame-1', element: { frame: 'Nested' } }).success,
    ).toBe(false);
  });

  it('add does not take annotations: they go through annotate', () => {
    const annotation = JSON.parse(specExamples.annotation) as unknown;
    expect(AddElementInput.safeParse({ frameId: 'frame-1', element: annotation }).success).toBe(
      false,
    );
    expect(boardApiSchemas.annotate.input.safeParse(annotation).success).toBe(true);
  });

  it('update replaces a primitive by id', () => {
    expect(
      UpdateElementInput.safeParse({
        id: 'curve-1',
        element: { curve: 'demand', shift: { from: 0, to: 5 } },
      }).success,
    ).toBe(true);
    expect(UpdateElementInput.safeParse({ id: 'curve-1' }).success).toBe(false);
  });

  it('snapshotFrame returns a base64 PNG of one frame and the widget value', () => {
    const snap = {
      frameId: 'answer-1',
      image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      answer: null,
    };
    expect(FrameSnapshot.safeParse(snap).success).toBe(true);
    expect(
      FrameSnapshot.safeParse({ ...snap, answer: { check: 'number', value: 3 } }).success,
    ).toBe(true);
    expect(
      FrameSnapshot.safeParse({ ...snap, image: { mimeType: 'image/jpeg', data: 'iVBORw0KGgo=' } })
        .success,
    ).toBe(false);
    expect(
      FrameSnapshot.safeParse({ ...snap, image: { mimeType: 'image/png', data: 'not base64!' } })
        .success,
    ).toBe(false);
    expect(
      FrameSnapshot.safeParse({
        ...snap,
        image: { mimeType: 'image/png', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4) },
      }).success,
    ).toBe(false);
    expect(boardApiSchemas.snapshotFrame.input.safeParse({ frameId: 'answer-1' }).success).toBe(
      true,
    );
  });

  it('BoardApi has exactly add/update/annotate/snapshotFrame', () => {
    expect(Object.keys(boardApiSchemas).sort()).toEqual([
      'add',
      'annotate',
      'snapshotFrame',
      'update',
    ]);
  });

  it('AddElementResult and UpdateElementResult support optional bounded warning', () => {
    expect(BoardWarningCode.options).toEqual(['latex_invalid']);
    expect([...BOARD_WARNING_CODES]).toEqual(['latex_invalid']);

    expect(AddElementResult.parse({ id: 't1' })).toEqual({ id: 't1' });
    expect(UpdateElementResult.parse({ id: 't1' })).toEqual({ id: 't1' });

    const warning = { code: 'latex_invalid' as const, message: 'Shown as marked plain text.' };
    expect(AddElementResult.parse({ id: 't1', warning })).toEqual({ id: 't1', warning });
    expect(
      UpdateElementResult.parse({
        id: 't1',
        warning: { code: 'latex_invalid', message: '  fallback  ' },
      }),
    ).toEqual({
      id: 't1',
      warning: { code: 'latex_invalid', message: 'fallback' },
    });
    expect(
      BoardElementWarning.safeParse({
        code: 'latex_invalid',
        message: 'x'.repeat(MAX_BOARD_WARNING_MESSAGE_CHARS),
      }).success,
    ).toBe(true);

    expect(
      AddElementResult.safeParse({
        id: 't1',
        warning: { code: 'unknown_code', message: 'oops' },
      }).success,
    ).toBe(false);
    expect(
      AddElementResult.safeParse({
        id: 't1',
        warning: { code: 'latex_invalid', message: '   ' },
      }).success,
    ).toBe(false);
    expect(
      UpdateElementResult.safeParse({
        id: 't1',
        warning: {
          code: 'latex_invalid',
          message: 'x'.repeat(MAX_BOARD_WARNING_MESSAGE_CHARS + 1),
        },
      }).success,
    ).toBe(false);
    expect(
      AddElementResult.safeParse({
        id: 't1',
        warning: { code: 'latex_invalid', message: 'msg', extra: true },
      }).success,
    ).toBe(false);
    expect(AddElementResult.safeParse({ id: 't1', extra: 1 }).success).toBe(false);
  });

  it('documents MaterialRef as relative to the course directory', () => {
    expect(MaterialRef.description).toContain('course directory');
    expect(MaterialRef.description).toContain('slides/lecture5.pdf');
  });
});
