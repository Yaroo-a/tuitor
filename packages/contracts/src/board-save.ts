// Saving and reopening the lesson board (CONTRACT-21, ADR 0024).
//
// - `json` is the text of `BoardHandle.serialize()`. Main never looks inside: it stores the text,
//   and only the board can tell whether it can be restored.
// - Every refusal that the app must tell apart is part of the response, not an IPC error code.
// - No file system paths, neither in responses nor in errors.
import { z } from 'zod';
import { LessonId } from './lesson.js';

/** Longest save that main writes or reads, in UTF-16 code units (`json.length`). */
export const MAX_BOARD_SAVE_CHARS = 128 * 1024 * 1024;

export const LessonBoardSaveRequest = z.strictObject({
  lessonId: LessonId,
  json: z
    .string()
    .min(1)
    .describe(
      'JSON text of the board, opaque for main. Longer than MAX_BOARD_SAVE_CHARS is answered with `too_large`, not with an invalid request.',
    ),
  skippedCount: z
    .int()
    .min(0)
    .describe('Student elements the board left out because they cannot be read back; logged.'),
});
export type LessonBoardSaveRequest = z.infer<typeof LessonBoardSaveRequest>;

export const BOARD_SAVE_REFUSALS = [
  /** Neither the running lesson nor one in the lesson history. */
  'unknown_lesson',
  'too_large',
  /**
   * The lesson has a saved board that this page has not loaded, so the board on screen does not
   * continue it. Nothing is overwritten: load it first.
   */
  'not_opened',
  /** The disk refused (full, read-only, ...). The last good save is intact; try again later. */
  'write_failed',
] as const;
export const BoardSaveRefusal = z.enum(BOARD_SAVE_REFUSALS);
export type BoardSaveRefusal = z.infer<typeof BoardSaveRefusal>;

/** `saved: true`: this save, or a newer one of the same lesson sent after it, is on disk. */
export const LessonBoardSaveResponse = z.discriminatedUnion('saved', [
  z.strictObject({ saved: z.literal(true) }),
  z.strictObject({ saved: z.literal(false), reason: BoardSaveRefusal }),
]);
export type LessonBoardSaveResponse = z.infer<typeof LessonBoardSaveResponse>;

export const BOARD_COPIES = ['current', 'previous'] as const;
export const BoardCopy = z.enum(BOARD_COPIES);
export type BoardCopy = z.infer<typeof BoardCopy>;

export const LessonBoardLoadRequest = z.strictObject({
  lessonId: LessonId,
  copy: BoardCopy.optional().describe(
    'Absent: `current`. Ask for `previous` when the current copy is unreadable or the board refused to restore it; later saves then keep the refused file aside.',
  ),
});
export type LessonBoardLoadRequest = z.infer<typeof LessonBoardLoadRequest>;

const HasPrevious = z
  .boolean()
  .describe('Whether an older copy can be asked for; `false` in the answer about `previous`.');

export const LessonBoardLoadResponse = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('loaded'),
    json: z.string().min(1).max(MAX_BOARD_SAVE_CHARS),
    hasPrevious: HasPrevious,
  }),
  /** The lesson has no board yet: start with an empty one. */
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('unknown_lesson') }),
  /** Empty, not text, or missing although an older copy is there. */
  z.strictObject({ state: z.literal('damaged'), hasPrevious: HasPrevious }),
  z.strictObject({ state: z.literal('too_large'), hasPrevious: HasPrevious }),
  /** The disk refused; the file may be fine, so try again before asking for the older copy. */
  z.strictObject({ state: z.literal('read_failed'), hasPrevious: HasPrevious }),
]);
export type LessonBoardLoadResponse = z.infer<typeof LessonBoardLoadResponse>;

const FlushId = z.string().min(1).max(128).describe('Id of this request, made by main.');

/** Main is about to close the window (or quit) and waits, for a limited time, for the answer. */
export const LessonBoardFlushPayload = z.strictObject({ requestId: FlushId });
export type LessonBoardFlushPayload = z.infer<typeof LessonBoardFlushPayload>;

export const LessonBoardFlushedRequest = z.strictObject({
  requestId: FlushId,
  unsaved: z
    .boolean()
    .describe('Whether changes of the board are still not on disk, e.g. the save was refused.'),
});
export type LessonBoardFlushedRequest = z.infer<typeof LessonBoardFlushedRequest>;

export const LessonBoardFlushedResponse = z.strictObject({
  accepted: z.boolean().describe('`false`: main no longer waits for this request.'),
});
export type LessonBoardFlushedResponse = z.infer<typeof LessonBoardFlushedResponse>;
