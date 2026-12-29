// What the student decides during a lesson (CONTRACT-25, ADR 0025; QUESTIONS п.44).
//
// - Every request names what the student saw, so a stale or second click cannot act on the next task
//   or step.
// - A refusal is part of the response, not an IPC error code: the lesson goes on as it was.
// - The reference answer leaves main in one case only: `lesson:leave-task`, after an attempt.
// - `lesson:resume` starts no model turn. Only a click of the student does: `lesson:continue`.
import { z } from 'zod';
import { BoardElementId, ChoiceOption, MicroTaskId, NumberUnit, ShiftDirection } from './board.js';
import { IsoTimestamp } from './db/rows.js';
import { LocalId } from './ids.js';
import { IpcCorrelationId, LessonStartResponse } from './lesson-session.js';
import {
  HintLevel,
  LessonId,
  LessonMode,
  LessonTemplateId,
  MicroTask,
  SkippedStage,
  StageId,
  Verdict,
} from './lesson.js';
import { LessonStepProgress } from './lesson-view.js';
import { CourseId } from './mcp.js';

// ---------------------------------------------------------------------------
// «Покажи розвʼязок і далі»
// ---------------------------------------------------------------------------

export const LessonLeaveTaskRequest = z.strictObject({
  lessonId: LessonId,
  taskId: MicroTaskId,
  frameId: BoardElementId,
});
export type LessonLeaveTaskRequest = z.infer<typeof LessonLeaveTaskRequest>;

/** The right answer in a form that can be shown without the task itself. */
export const LessonSolutionAnswer = z.discriminatedUnion('check', [
  z.strictObject({
    check: z.literal('number'),
    value: z.number(),
    unit: NumberUnit.optional(),
  }),
  z.strictObject({ check: z.literal('direction'), value: ShiftDirection }),
  z.strictObject({
    check: z.literal('choice'),
    optionId: LocalId,
    label: ChoiceOption.shape.label,
  }),
]);
export type LessonSolutionAnswer = z.infer<typeof LessonSolutionAnswer>;

export const LessonSolution = z.strictObject({
  answer: LessonSolutionAnswer.nullable().describe('null for `freehand`: it has no reference.'),
  steps: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .nullable()
    .describe('Text of the `solved_step` hint; null when the task has none.'),
});
export type LessonSolution = z.infer<typeof LessonSolution>;

export const LEAVE_TASK_REFUSALS = [
  'no_lesson',
  /** `lesson:state.pause` is set: the student answers it with `lesson:continue` first. */
  'lesson_paused',
  'no_task',
  'task_mismatch',
  'frame_mismatch',
  /** The solution is shown only after the student has tried. */
  'no_attempt_yet',
  'check_in_progress',
  'task_already_correct',
] as const;
export const LeaveTaskRefusal = z.enum(LEAVE_TASK_REFUSALS);
export type LeaveTaskRefusal = z.infer<typeof LeaveTaskRefusal>;

export const LessonLeaveTaskResponse = z.discriminatedUnion('left', [
  z.strictObject({ left: z.literal(true), taskId: MicroTaskId, solution: LessonSolution }),
  z.strictObject({ left: z.literal(false), reason: LeaveTaskRefusal }),
]);
export type LessonLeaveTaskResponse = z.infer<typeof LessonLeaveTaskResponse>;

// ---------------------------------------------------------------------------
// «Далі» and «Це знаю, одразу задачу»
// ---------------------------------------------------------------------------

/** The step on the screen; `lesson:next` and `lesson:skip-known` act on it only. */
const CurrentStep = z.strictObject({
  lessonId: LessonId,
  stageId: StageId.describe('The current stage of `lesson:state`.'),
  step: z
    .int()
    .min(1)
    .max(50)
    .nullable()
    .describe('`step.current` of `lesson:state`; null when the stage has no steps.'),
});

export const LessonNextRequest = CurrentStep;
export type LessonNextRequest = z.infer<typeof LessonNextRequest>;

export const NEXT_REFUSALS = [
  'no_lesson',
  /** `lesson:state.pause` is set: the student answers it with `lesson:continue` first. */
  'lesson_paused',
  /** The lesson has moved to another stage or step since the click. */
  'step_mismatch',
  /** A task is open: it is solved or left first. */
  'task_open',
  /** The tutor is still writing this step. */
  'tutor_busy',
] as const;
export const NextRefusal = z.enum(NEXT_REFUSALS);
export type NextRefusal = z.infer<typeof NextRefusal>;

/** `moved: true`: the tutor goes on after a step the student has read, or after a solution. */
export const LessonNextResponse = z.discriminatedUnion('moved', [
  z.strictObject({ moved: z.literal(true) }),
  z.strictObject({ moved: z.literal(false), reason: NextRefusal }),
]);
export type LessonNextResponse = z.infer<typeof LessonNextResponse>;

export const LessonSkipKnownRequest = CurrentStep;
export type LessonSkipKnownRequest = z.infer<typeof LessonSkipKnownRequest>;

export const SKIP_KNOWN_REFUSALS = [
  'no_lesson',
  /** `lesson:state.pause` is set: the student answers it with `lesson:continue` first. */
  'lesson_paused',
  /** The lesson has moved to another stage or step since the click. */
  'step_mismatch',
  /** The task is already there. */
  'task_open',
  /** This stage has no task to go to. */
  'no_task_ahead',
  /** The tutor is still writing this step. */
  'tutor_busy',
] as const;
export const SkipKnownRefusal = z.enum(SKIP_KNOWN_REFUSALS);
export type SkipKnownRefusal = z.infer<typeof SkipKnownRefusal>;

export const LessonSkipKnownResponse = z.discriminatedUnion('skipped', [
  z.strictObject({ skipped: z.literal(true) }),
  z.strictObject({ skipped: z.literal(false), reason: SkipKnownRefusal }),
]);
export type LessonSkipKnownResponse = z.infer<typeof LessonSkipKnownResponse>;

// ---------------------------------------------------------------------------
// «Досить на сьогодні» with a summary. Without one the app calls `lesson:stop`: no model turn, and
// the lesson stays interrupted, so it can be resumed.
// ---------------------------------------------------------------------------

export const LessonFinishRequest = z.strictObject({ lessonId: LessonId });
export type LessonFinishRequest = z.infer<typeof LessonFinishRequest>;

export const FINISH_REFUSALS = ['no_lesson', 'already_finishing'] as const;
export const FinishRefusal = z.enum(FINISH_REFUSALS);
export type FinishRefusal = z.infer<typeof FinishRefusal>;

/** `finishing: true`: the lesson goes to its short summary; what was done is counted. */
export const LessonFinishResponse = z.discriminatedUnion('finishing', [
  z.strictObject({ finishing: z.literal(true) }),
  z.strictObject({ finishing: z.literal(false), reason: FinishRefusal }),
]);
export type LessonFinishResponse = z.infer<typeof LessonFinishResponse>;

// ---------------------------------------------------------------------------
// An interrupted lesson: open it again, then let the tutor go on
// ---------------------------------------------------------------------------

export const LessonResumeRequest = z.strictObject({ lessonId: LessonId });
export type LessonResumeRequest = z.infer<typeof LessonResumeRequest>;

export const RESUME_REFUSALS = [
  'unknown_lesson',
  /** A lesson is already running, this one or another. */
  'lesson_active',
  'already_finished',
  /** Nothing to resume from: the lesson is older than resuming, or its record cannot be read. */
  'not_resumable',
  'session_failed',
] as const;
export const ResumeRefusal = z.enum(RESUME_REFUSALS);
export type ResumeRefusal = z.infer<typeof ResumeRefusal>;

/**
 * `resumed: true`: the lesson runs again from the same stage. `lesson:state` follows with `pause`
 * set, and nothing is sent to the model until the student acts.
 */
export const LessonResumeResponse = z.discriminatedUnion('resumed', [
  z.strictObject({ resumed: z.literal(true), lesson: LessonStartResponse }),
  z.strictObject({ resumed: z.literal(false), reason: ResumeRefusal }),
]);
export type LessonResumeResponse = z.infer<typeof LessonResumeResponse>;

export const LessonContinueRequest = z.strictObject({ lessonId: LessonId });
export type LessonContinueRequest = z.infer<typeof LessonContinueRequest>;

export const CONTINUE_REFUSALS = [
  'no_lesson',
  /** The tutor is not waiting: `lesson:state.pause` is absent. */
  'not_paused',
  /** Still no connection: the pause stays, and the student may try again. */
  'session_failed',
] as const;
export const ContinueRefusal = z.enum(CONTINUE_REFUSALS);
export type ContinueRefusal = z.infer<typeof ContinueRefusal>;

export const LessonContinueResponse = z.discriminatedUnion('continued', [
  z.strictObject({
    continued: z.literal(true),
    sessionId: IpcCorrelationId.describe(
      'Session of the lesson from now on: it is a new one when the old one was lost.',
    ),
  }),
  z.strictObject({ continued: z.literal(false), reason: ContinueRefusal }),
]);
export type LessonContinueResponse = z.infer<typeof LessonContinueResponse>;

// ---------------------------------------------------------------------------
// Record of a running lesson: written and read by main only
// ---------------------------------------------------------------------------

const TaskRecord = z.strictObject({
  taskId: MicroTaskId,
  attempts: z.int().min(0),
  left: z.literal(true).optional().describe('The student took the solution: never passed.'),
});

/**
 * Everything needed to resume a lesson. NEVER sent to the renderer, the model or a log: `current`
 * holds the whole task with its reference answer.
 */
export const LessonResumeRecord = z
  .strictObject({
    schemaVersion: z.literal(1),
    savedAt: IsoTimestamp,
    lessonId: LessonId,
    courseId: CourseId,
    templateId: LessonTemplateId,
    mode: LessonMode,
    title: z.string().trim().min(1).max(300).optional(),
    stageId: StageId,
    step: LessonStepProgress.nullable(),
    skippedStages: z.array(SkippedStage).max(20),
    stageSummaries: z
      .array(z.strictObject({ stageId: StageId, summary: z.string().trim().min(1).max(4000) }))
      .max(20)
      .describe('Given to the tutor when a new session is opened.'),
    tasks: z.array(TaskRecord).max(500).describe('Tasks of this lesson the student has met.'),
    current: z
      .strictObject({
        task: MicroTask,
        frameId: BoardElementId,
        hintLevel: HintLevel,
        lastVerdict: Verdict.nullable(),
      })
      .nullable(),
  })
  .superRefine((record, ctx) => {
    const ids = new Set(record.tasks.map((task) => task.taskId));
    if (ids.size !== record.tasks.length) {
      ctx.addIssue({ code: 'custom', message: 'task ids must be unique', path: ['tasks'] });
    }
    if (record.current && !ids.has(record.current.task.id)) {
      ctx.addIssue({
        code: 'custom',
        message: 'the current task must be listed in tasks',
        path: ['current', 'task', 'id'],
      });
    }
  });
export type LessonResumeRecord = z.infer<typeof LessonResumeRecord>;
