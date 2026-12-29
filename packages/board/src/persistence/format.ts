// Versioned format of a saved lesson board (BOARD-12). Pure: no DOM, no Excalidraw runtime.
//
// The tutor layer is stored as its contract document only; everything derived from it (geometry,
// curves, formula SVGs) is rebuilt on restore. The student layer has no other source, so its
// Excalidraw elements are stored as they are. `parseSavedBoard` is the only way in: whatever
// passes it can be handed to Excalidraw without further checks.
import {
  AnswerValue,
  BoardElementId,
  BoardElements,
  Confidence,
  Language,
  Verdict,
} from '@tutor/contracts';
import { z } from 'zod';
import { isTutor } from '../tutor/guard';
import { BoardSaveError } from './errors';

export const SAVED_BOARD_FORMAT = 'tutor-board';
/** Bump on any incompatible change and add the step to `MIGRATIONS`. */
export const SAVED_BOARD_VERSION = 4;

// Limits. They only stop damaged or made-up files: a long lesson is about 12 MB, and what
// `serialize` writes always stays within them (it refuses with `too_large` rather than write a
// file that cannot be read back).
export const MAX_SAVE_LENGTH = 128 * 1024 * 1024;
export const MAX_STUDENT_ELEMENTS = 100_000;
const MAX_POINTS = 1_000_000;
export const MAX_COORDINATE = 1e9;
const MAX_SEQ = 1e9;
export const MAX_SPACE_BELOW = 100_000;

// --- Student elements -------------------------------------------------------------------------
// Loose objects: fields we do not check are kept. Checked is what Excalidraw reads without a
// fallback, except the bookkeeping it renews on every load (`RENEWED_FIELDS` in layers.ts). Points are checked by hand: a lesson has hundreds of thousands of numbers.

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Math.abs(v) <= MAX_COORDINATE;
const isPoint = (v: unknown) =>
  Array.isArray(v) && v.length === 2 && isFiniteNumber(v[0]) && isFiniteNumber(v[1]);

const points = (min: number) =>
  z.custom<[number, number][]>(
    (v) => Array.isArray(v) && v.length >= min && v.length <= MAX_POINTS && v.every(isPoint),
    `expected ${min} to ${MAX_POINTS} finite [x, y] points`,
  );
const pressures = z.custom<number[]>(
  (v) => Array.isArray(v) && v.length <= MAX_POINTS && v.every(isFiniteNumber),
  'expected finite pressures',
);

const ElementId = z.string().min(1);
const Size = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE);
/**
 * Ids the tutor layer uses or will use: `t7` and its scene parts `t7::…`. A stroke with the next
 * free one would silently be replaced by the next tutor element.
 */
const TUTOR_ID = /^t\d+(::|$)/;
const base = {
  id: ElementId.refine((id) => !TUTOR_ID.test(id), 'a student element cannot have a tutor id'),
  x: Size,
  y: Size,
  width: Size,
  height: Size,
  angle: Size,
  strokeColor: z.string(),
  backgroundColor: z.string(),
  fillStyle: z.string(),
  strokeWidth: Size,
  strokeStyle: z.string(),
  roughness: Size,
  opacity: Size,
  roundness: z.looseObject({ type: z.number(), value: z.number().optional() }).nullable(),
  seed: z.number(),
  isDeleted: z.literal(false),
  locked: z.boolean(),
  groupIds: z.array(z.string()),
  frameId: z.string().nullable(),
  boundElements: z.array(z.looseObject({ id: ElementId, type: z.string() })).nullable(),
  link: z.string().nullable(),
  customData: z.record(z.string(), z.unknown()).optional(),
};
const Binding = z.looseObject({ elementId: ElementId }).nullable();
const linear = {
  ...base,
  points: points(2),
  startBinding: Binding,
  endBinding: Binding,
  startArrowhead: z.string().nullable(),
  endArrowhead: z.string().nullable(),
};
const frame = { ...base, name: z.string().nullable() };

/** Kinds the student can put on the board. Web embeds are off (QUESTIONS п.19) and not saved. */
export const StudentElement = z
  .discriminatedUnion('type', [
    z.looseObject({
      ...base,
      type: z.literal('freedraw'),
      points: points(1),
      pressures,
      simulatePressure: z.boolean(),
    }),
    z.looseObject({ ...linear, type: z.literal('line') }),
    z.looseObject({ ...linear, type: z.literal('arrow') }),
    z.looseObject({ ...base, type: z.literal('rectangle') }),
    z.looseObject({ ...base, type: z.literal('ellipse') }),
    z.looseObject({ ...base, type: z.literal('diamond') }),
    z.looseObject({
      ...base,
      type: z.literal('text'),
      text: z.string().min(1),
      originalText: z.string(),
      fontSize: Size.positive(),
      fontFamily: z.number(),
      textAlign: z.string(),
      verticalAlign: z.string(),
      containerId: z.string().nullable(),
      autoResize: z.boolean(),
      lineHeight: Size.positive(),
    }),
    z.looseObject({
      ...base,
      type: z.literal('image'),
      fileId: z.string().min(1),
      status: z.string(),
      scale: z.tuple([Size, Size]),
      crop: z.looseObject({}).nullable(),
    }),
    z.looseObject({ ...frame, type: z.literal('frame') }),
    z.looseObject({ ...frame, type: z.literal('magicframe') }),
  ])
  .refine((e) => !isTutor(e), 'a student element cannot claim the tutor as its author');
export type StudentElement = z.infer<typeof StudentElement>;

/** Image inserted by the student. Formula SVGs of the tutor are never stored. */
export const StudentFile = z.looseObject({
  id: z.string().min(1),
  mimeType: z.string().startsWith('image/'),
  dataURL: z.string().startsWith('data:image/'),
  created: z.number(),
});
export type StudentFile = z.infer<typeof StudentFile>;

// --- Board ------------------------------------------------------------------------------------

export const SavedAnswer = z.strictObject({
  frameId: BoardElementId,
  confidence: Confidence.nullable(),
  value: AnswerValue.nullable(),
  /** Text of the number field when `value` does not already carry it (e.g. it does not parse). */
  rawNumber: z.string().optional(),
  /** Submitted and not touched since. A check still running at save time does not count. */
  sent: z.boolean(),
  /** Student elements left over from an earlier question of this frame: not part of the answer. */
  excluded: z.array(ElementId).optional(),
});
export type SavedAnswer = z.infer<typeof SavedAnswer>;

export const SavedBoard = z
  .strictObject({
    format: z.literal(SAVED_BOARD_FORMAT),
    version: z.literal(SAVED_BOARD_VERSION),
    tutor: z.strictObject({
      elements: BoardElements,
      /** Language the lesson was started in: names on the board stay in it (BOARD-30). */
      language: Language,
      /** Last assigned id number, so ids of removed elements are never given out again. */
      seq: z.int().min(0).max(MAX_SEQ),
      /** Width the layout was frozen at: the same width gives the same places. */
      layoutWidth: Size.positive().nullable(),
      /**
       * Sizes of the Mermaid pictures by element id. If one cannot be drawn again, a note of this
       * size takes its place and the ink further down stays on its frames.
       */
      pictures: z
        .record(BoardElementId, z.strictObject({ w: Size.positive(), h: Size.positive() }))
        .optional(),
      /** Room kept for verdict cards (BOARD-29): answer frame id → scene px. Absent if none. */
      spaceBelow: z.record(BoardElementId, z.number().min(0).max(MAX_SPACE_BELOW)).optional(),
    }),
    student: z.strictObject({
      elements: z.array(StudentElement).max(MAX_STUDENT_ELEMENTS),
      files: z.array(StudentFile),
    }),
    /**
     * Bottom-to-top order of both layers: a tutor scene element id, or a number — that many next
     * elements of `student.elements`.
     */
    order: z.array(z.union([ElementId, z.int().positive()])),
    answers: z.array(SavedAnswer),
    /** The answer frame the student worked in last. */
    activeAnswer: BoardElementId.nullable(),
    verdicts: z.array(
      z.strictObject({ frameId: BoardElementId, verdict: Verdict, stale: z.boolean() }),
    ),
    view: z.strictObject({
      scrollX: Size,
      scrollY: Size,
      // Excalidraw itself stays between 0.1 and 30.
      zoom: z.number().min(0.01).max(100),
      background: z.string().min(1),
    }),
  })
  .superRefine((board, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const tutor = new Map(board.tutor.elements.map((e) => [e.id, e]));
    for (const [i, el] of board.tutor.elements.entries()) {
      const at = ['tutor', 'elements', i];
      const n = /^t(\d+)$/.exec(el.id)?.[1];
      if (n === undefined || Number(n) > board.tutor.seq) {
        issue([...at, 'id'], 'not an id this board has given out');
      }
      if (el.author !== 'tutor') issue([...at, 'author'], 'expected a tutor element');
      const parent = el.parentId === null ? null : tutor.get(el.parentId);
      if (parent === undefined || (parent && !('frame' in parent.primitive))) {
        issue([...at, 'parentId'], 'parent is not a tutor frame');
      }
    }
    if (board.tutor.elements.length > 0 && board.tutor.layoutWidth === null) {
      issue(['tutor', 'layoutWidth'], 'missing layout width');
    }

    const named = board.order.filter((o) => typeof o === 'string');
    const ids = [...named, ...board.student.elements.map((e) => e.id)];
    if (new Set(ids).size !== ids.length) issue(['order'], 'duplicate element ids');
    const counted = board.order.reduce<number>((n, o) => n + (typeof o === 'number' ? o : 0), 0);
    if (counted !== board.student.elements.length) {
      issue(['order'], 'order does not match the student elements');
    }

    const answerOf = (id: string) => {
      const p = tutor.get(id)?.primitive;
      return p && 'answer' in p ? p.answer : undefined;
    };
    const unique = (path: string, list: readonly { frameId: string }[]) => {
      if (new Set(list.map((x) => x.frameId)).size !== list.length) {
        issue([path], 'duplicate answer frame');
      }
      for (const [i, x] of list.entries()) {
        if (answerOf(x.frameId) === undefined) issue([path, i, 'frameId'], 'not an answer frame');
      }
    };
    unique('answers', board.answers);
    unique('verdicts', board.verdicts);
    for (const [i, v] of board.verdicts.entries()) {
      if (answerOf(v.frameId) !== v.verdict.taskId) {
        issue(['verdicts', i, 'verdict', 'taskId'], 'verdict belongs to another task');
      }
    }
    if (board.activeAnswer !== null && answerOf(board.activeAnswer) === undefined) {
      issue(['activeAnswer'], 'not an answer frame');
    }
  });
export type SavedBoard = z.infer<typeof SavedBoard>;

/** `MIGRATIONS[n]` turns a save of version n into version n + 1. */
const MIGRATIONS: Readonly<Record<number, (save: unknown) => unknown>> = {
  // 2 adds `tutor.spaceBelow`. Without it nothing is kept free, as version 1 did.
  1: (save) => ({ ...(save as object), version: 2 }),
  // 3 adds Mermaid diagrams and `tutor.pictures`. Neither can be in an older save.
  2: (save) => ({ ...(save as object), version: 3 }),
  // 4 adds `tutor.language`. Until then every curve had a Ukrainian name.
  3: (save) => {
    const { tutor, ...rest } = save as { tutor?: object };
    return { ...rest, version: 4, tutor: { ...tutor, language: 'uk' } };
  },
};

const Header = z.looseObject({ format: z.literal(SAVED_BOARD_FORMAT), version: z.int().min(1) });

function check<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 5).map((i) => ({
    path: i.path.join('.'),
    message: i.message,
  }));
  throw new BoardSaveError(
    'corrupt',
    `board save is damaged: ${issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ')}`,
    issues,
  );
}

/**
 * Validate a save read from disk: its JSON text or the parsed value. Throws `BoardSaveError`
 * (`corrupt`, `too_large` or `unsupported_version`), never returns a partly usable board.
 */
export function parseSavedBoard(input: unknown): SavedBoard {
  let data = input;
  if (typeof data === 'string') {
    if (data.length > MAX_SAVE_LENGTH) {
      throw new BoardSaveError('too_large', 'board save is larger than any lesson can be');
    }
    try {
      data = JSON.parse(data) as unknown;
    } catch {
      throw new BoardSaveError('corrupt', 'board save is not valid JSON');
    }
  }
  const { version } = check(Header, data);
  if (version > SAVED_BOARD_VERSION) {
    throw new BoardSaveError(
      'unsupported_version',
      `board save has version ${version}, this application reads up to ${SAVED_BOARD_VERSION}`,
      { version, supported: SAVED_BOARD_VERSION },
    );
  }
  for (let v = version; v < SAVED_BOARD_VERSION; v++) data = MIGRATIONS[v]?.(data);
  return check(SavedBoard, data);
}
