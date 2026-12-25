// Lesson history and read-only summary channels (CONTRACT-17, ADR 0021; QUESTIONS п.40).
//
// Fields without a backing column in the `lessons` table (`currentStage.index`/`count`,
// `solvedTasksCount`, `hasSavedBoard`) are optional rather than promised. Board thumbnails are
// omitted until a safe local image mechanism exists (never raw file paths).
import { z } from 'zod';
import { IsoTimestamp } from './db/rows.js';
import { LessonId, StageId } from './lesson.js';
import { CourseId } from './mcp.js';

export const DEFAULT_LESSON_LIST_LIMIT = 20;
export const MAX_LESSON_LIST_LIMIT = 100;

export const LESSON_HISTORY_STATES = ['unfinished', 'finished', 'stopped'] as const;
export const LessonHistoryState = z.enum(LESSON_HISTORY_STATES);
export type LessonHistoryState = z.infer<typeof LessonHistoryState>;

/** Current stage of an unfinished lesson; `index`/`count` come from the template, not the DB. */
export const LessonSummaryStage = z
  .strictObject({
    id: StageId,
    index: z.int().min(0).optional(),
    count: z.int().min(1).optional(),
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
    title: z.string().trim().min(1).max(300),
    startedAt: IsoTimestamp,
    endedAt: IsoTimestamp.nullable(),
    state: LessonHistoryState,
    currentStage: LessonSummaryStage.optional(),
    solvedTasksCount: z.int().min(0).optional(),
    hasSavedBoard: z.boolean().optional(),
  })
  .superRefine((summary, ctx) => {
    if (summary.state !== 'unfinished' && summary.currentStage !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'currentStage is allowed only when state is "unfinished"',
        path: ['currentStage'],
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

/** Read-only summary of a single lesson; `summaryText` mirrors `lessons.summary_text`. */
export const LessonOpenResponse = z.strictObject({
  lesson: LessonSummary,
  summaryText: z.string().trim().min(1).max(8000).nullable().optional(),
});
export type LessonOpenResponse = z.infer<typeof LessonOpenResponse>;
