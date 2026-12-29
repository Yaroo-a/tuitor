// Lesson history and read-only summary channels (CONTRACT-17, ADR 0021; QUESTIONS п.40).
//
// Fields without a backing column in the `lessons` table (`currentStage.index`/`count`,
// `solvedTasksCount`, `hasSavedBoard`, `boardThumbnail`) are optional rather than promised.
import { z } from 'zod';
import { IsoTimestamp } from './db/rows.js';
import { LessonId, StageId, StageShortTitle, type LessonStatus } from './lesson.js';
import { LessonStepProgress } from './lesson-view.js';
import { CourseId } from './mcp.js';

export const DEFAULT_LESSON_LIST_LIMIT = 20;
export const MAX_LESSON_LIST_LIMIT = 100;

/** Base64 length of a board thumbnail (about 384 KiB of PNG). */
export const MAX_BOARD_THUMBNAIL_BASE64_CHARS = 512 * 1024;

export const LESSON_HISTORY_STATES = ['unfinished', 'finished'] as const;
export const LessonHistoryState = z.enum(LESSON_HISTORY_STATES);
export type LessonHistoryState = z.infer<typeof LessonHistoryState>;

/**
 * State shown for `lessons.status`. A lesson the student stopped is `paused`, so it can be
 * continued: there is no separate "stopped" state.
 */
export function lessonHistoryState(status: LessonStatus): LessonHistoryState {
  return status === 'completed' ? 'finished' : 'unfinished';
}

/** Current stage of an unfinished lesson; `index`/`count` come from the template, not the DB. */
export const LessonSummaryStage = z
  .strictObject({
    id: StageId,
    index: z.int().min(0).optional(),
    count: z.int().min(1).optional(),
    title: StageShortTitle.optional().describe('Name for "Case, step 3 of 6".'),
    step: LessonStepProgress.optional(),
  })
  .superRefine((stage, ctx) => {
    if ((stage.index !== undefined) !== (stage.count !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'index and count must be provided together',
        path: ['index'],
      });
    }
    if (stage.index !== undefined && stage.count !== undefined && stage.index >= stage.count) {
      ctx.addIssue({
        code: 'custom',
        message: 'index must be < count',
        path: ['index'],
      });
    }
  });
export type LessonSummaryStage = z.infer<typeof LessonSummaryStage>;

/** Summary row of a course lesson, ordered newest first in `lesson:list`. */
export const LessonSummary = z
  .strictObject({
    lessonId: LessonId,
    courseId: CourseId,
    title: z.string().min(1).max(300),
    startedAt: IsoTimestamp,
    endedAt: IsoTimestamp.nullable(),
    state: LessonHistoryState,
    currentStage: LessonSummaryStage.optional(),
    solvedTasksCount: z.int().min(0).optional(),
    hasSavedBoard: z.boolean().optional(),
    canResume: z
      .boolean()
      .optional()
      .describe('`lesson:resume` can continue it. Absent or false for lessons without a record.'),
  })
  .superRefine((summary, ctx) => {
    if (summary.state !== 'unfinished' && summary.currentStage !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'currentStage is allowed only when state is "unfinished"',
        path: ['currentStage'],
      });
    }
    if (summary.state !== 'unfinished' && summary.canResume) {
      ctx.addIssue({
        code: 'custom',
        message: 'only an unfinished lesson can be resumed',
        path: ['canResume'],
      });
    }
  });
export type LessonSummary = z.infer<typeof LessonSummary>;

export const LessonListRequest = z.strictObject({
  courseId: CourseId,
  limit: z.int().min(1).max(MAX_LESSON_LIST_LIMIT).default(DEFAULT_LESSON_LIST_LIMIT),
});
export type LessonListRequest = z.infer<typeof LessonListRequest>;

export const LessonListResponse = z.strictObject({
  lessons: z.array(LessonSummary).max(MAX_LESSON_LIST_LIMIT),
});
export type LessonListResponse = z.infer<typeof LessonListResponse>;

export const LessonOpenRequest = z.strictObject({
  lessonId: LessonId,
});
export type LessonOpenRequest = z.infer<typeof LessonOpenRequest>;

/** Base64 of the PNG signature and the `IHDR` header that always follows it. */
const PNG_BASE64_PREFIX = 'iVBORw0KGgoAAAANSUhEU';

/** Small picture of the saved board, for the student only: it never goes to the model. */
export const BoardThumbnail = z.strictObject({
  mimeType: z.literal('image/png'),
  data: z
    .base64()
    .min(1)
    .max(MAX_BOARD_THUMBNAIL_BASE64_CHARS)
    .refine((data) => data.startsWith(PNG_BASE64_PREFIX), 'expected a PNG image'),
});
export type BoardThumbnail = z.infer<typeof BoardThumbnail>;

/** Read-only summary of a single lesson; `summaryText` mirrors `lessons.summary_text`. */
export const LessonOpenResponse = z.strictObject({
  lesson: LessonSummary,
  summaryText: z.string().min(1).max(8000).optional(),
  boardThumbnail: BoardThumbnail.optional().describe('Absent: no saved board or no picture.'),
});
export type LessonOpenResponse = z.infer<typeof LessonOpenResponse>;
