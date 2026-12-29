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
import { HintStepLevel, LessonId, SkippedStage, StageId, StageShortTitle } from './lesson.js';
import { CourseId } from './mcp.js';

export const LESSON_STAGE_STATUSES = ['done', 'current', 'upcoming', 'skipped'] as const;
export const LessonStageStatus = z.enum(LESSON_STAGE_STATUSES);
export type LessonStageStatus = z.infer<typeof LessonStageStatus>;

/** A rough estimate made by code; absent when there is nothing to base it on. */
export const MinutesLeft = z.int().min(1).max(600);
export type MinutesLeft = z.infer<typeof MinutesLeft>;

/** One row of the expanded lesson plan. */
export const LessonPlanStage = z
  .strictObject({
    id: StageId,
    title: z.string().trim().min(1).max(200),
    shortTitle: StageShortTitle.optional(),
    status: LessonStageStatus,
    skipReason: SkippedStage.shape.reason.optional(),
    minutesLeft: MinutesLeft.optional().describe('Of a stage that is not over yet.'),
  })
  .refine((stage) => (stage.status === 'skipped') === (stage.skipReason !== undefined), {
    message: 'skipReason belongs to a skipped stage, and only to it',
    path: ['skipReason'],
  })
  .refine(
    ({ status, minutesLeft }) =>
      minutesLeft === undefined || status === 'current' || status === 'upcoming',
    { message: 'a stage that is over has no minutes left', path: ['minutesLeft'] },
  );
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
    waitsForAttempt: z
      .literal(true)
      .optional()
      .describe('The next level opens after one more attempt; the button says so.'),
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

/**
 * The "Now" line. A code, not a text: the renderer has the words in the language of the app. While
 * `pause` is set the renderer says that instead.
 */
export const LESSON_NOW = [
  /** The tutor explains or draws: nothing to do yet. */
  'tutor_works',
  /** The answer is being checked. */
  'checking',
  'read_step',
  'solve_task',
  /** After a wrong answer. */
  'fix_answer',
  /** After `lesson:leave-task`. */
  'read_solution',
  'lesson_ending',
] as const;
export const LessonNow = z.enum(LESSON_NOW);
export type LessonNow = z.infer<typeof LessonNow>;

/**
 * Actions the student can take right now; main decides, the renderer only shows them.
 * `next` -> `lesson:next`, `leave_task` -> `lesson:leave-task`, `skip_known` -> `lesson:skip-known`, `finish` ->
 * `lesson:finish`.
 */
export const LESSON_CONTROLS = ['next', 'leave_task', 'skip_known', 'finish'] as const;
export const LessonControl = z.enum(LESSON_CONTROLS);
export type LessonControl = z.infer<typeof LessonControl>;

/**
 * The tutor waits for `lesson:continue`: `reopened` after `lesson:resume`, `connection_lost` after
 * sleep, lost network or a dead agent process.
 */
export const LESSON_PAUSES = ['reopened', 'connection_lost'] as const;
export const LessonPause = z.enum(LESSON_PAUSES);
export type LessonPause = z.infer<typeof LessonPause>;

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
    now: LessonNow.optional(),
    minutesLeft: MinutesLeft.optional().describe('To the end of the lesson.'),
    controls: z.array(LessonControl).max(LESSON_CONTROLS.length).optional(),
    pause: LessonPause.optional(),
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
    const controls = state.controls ?? [];
    if (new Set(controls).size !== controls.length) {
      ctx.addIssue({ code: 'custom', message: 'controls must be unique', path: ['controls'] });
    }
    if (controls.includes(state.task ? 'skip_known' : 'leave_task')) {
      ctx.addIssue({
        code: 'custom',
        message: 'leave_task needs a task, skip_known needs none',
        path: ['controls'],
      });
    }
  });
export type LessonViewState = z.infer<typeof LessonViewState>;
