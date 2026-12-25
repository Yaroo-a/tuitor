// Lesson screen state pushed from main to renderer (CONTRACT-10, ADR 0016; QUESTIONS п.25, 26, 31, 32).
//
// Rules enforced here:
// - Allowlist only: every object is strict and none has a field for `expectedAnswer`, `tolerance`,
//   hint texts or `rubric`. The task is a reference (ids and type), not the micro-task itself.
// - `state.task` is the only target of "Check" (chat button and hotkey). Confidence is not part of
//   this state: the app asks for it after "Check", and that click sends `lesson:check` with
//   `LessonCheckRequest` (`confidence` stays required).
// - Every push is the full snapshot and replaces the previous one.
import { z } from 'zod';
import { BoardElementId, CheckType, MicroTaskId } from './board.js';
import { HintStepLevel, LessonId, StageId, StageShortTitle } from './lesson.js';
import { CourseId } from './mcp.js';

export const LESSON_STAGE_STATUSES = ['done', 'current', 'upcoming'] as const;
export const LessonStageStatus = z.enum(LESSON_STAGE_STATUSES);
export type LessonStageStatus = z.infer<typeof LessonStageStatus>;

/** One row of the expanded lesson plan. */
export const LessonPlanStage = z.strictObject({
  id: StageId,
  title: z.string().trim().min(1).max(200),
  shortTitle: StageShortTitle.optional(),
  status: LessonStageStatus,
});
export type LessonPlanStage = z.infer<typeof LessonPlanStage>;

/** "Step N of M" inside the current stage (`current` is 1-based). */
export const LessonStepProgress = z
  .strictObject({
    current: z.int().min(1).max(50),
    total: z.int().min(1).max(50),
  })
  .refine((s) => s.current <= s.total, 'current must be <= total');
export type LessonStepProgress = z.infer<typeof LessonStepProgress>;

/** Position on the hint ladder of the current task: levels only, never the texts. */
export const LessonHintProgress = z
  .strictObject({
    levels: z
      .array(HintStepLevel)
      .max(3)
      .describe('Levels this task has, in ladder order. Empty when it has no hints.'),
    opened: z.int().min(0).max(3).describe('How many of `levels` the student has opened.'),
  })
  .superRefine((hints, ctx) => {
    const ranks = hints.levels.map((level) => HintStepLevel.options.indexOf(level));
    if (ranks.some((rank, i) => i > 0 && rank <= (ranks[i - 1] ?? -1))) {
      ctx.addIssue({
        code: 'custom',
        message: 'levels must be unique and ordered: hint -> direction -> solved_step',
        path: ['levels'],
      });
    }
    if (hints.opened > hints.levels.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'opened must be <= the number of levels',
        path: ['opened'],
      });
    }
  });
export type LessonHintProgress = z.infer<typeof LessonHintProgress>;

/**
 * The task "Check" is about. Set only when both the micro-task and its answer frame are
 * registered. `check` tells whether the answer is read from a frame field or is `null`
 * (`freehand`).
 */
export const LessonCurrentTask = z.strictObject({
  taskId: MicroTaskId,
  frameId: BoardElementId,
  check: CheckType,
  hints: LessonHintProgress,
});
export type LessonCurrentTask = z.infer<typeof LessonCurrentTask>;

/** Full payload of the `lesson:state` push channel. */
export const LessonViewState = z
  .strictObject({
    lessonId: LessonId,
    courseId: CourseId,
    stages: z.array(LessonPlanStage).min(1).max(20),
    step: LessonStepProgress.nullable().describe(
      'Step of the current stage; null when the stage has no steps.',
    ),
    task: LessonCurrentTask.nullable(),
  })
  .superRefine((state, ctx) => {
    const ids = new Set<string>();
    let currentCount = 0;
    for (const [i, stage] of state.stages.entries()) {
      if (ids.has(stage.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate stage id "${stage.id}"`,
          path: ['stages', i, 'id'],
        });
      }
      ids.add(stage.id);
      if (stage.status === 'current') currentCount += 1;
    }
    if (currentCount > 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'at most one stage can be current',
        path: ['stages'],
      });
    }
    if (state.step !== null && currentCount === 0) {
      ctx.addIssue({ code: 'custom', message: 'step needs a current stage', path: ['step'] });
    }
  });
export type LessonViewState = z.infer<typeof LessonViewState>;
