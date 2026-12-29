// Lesson contract: lesson template as data, micro-tasks, verdicts, and hint ladder.
//
// Rules enforced here (docs/SPEC.md, docs/QUESTIONS.md п.2 and п.18, ADR 0004/0006/0008):
// - Lesson teaching method is data (`LessonTemplate`), not hardcoded in prompts.
// - Chat stays open at every stage (`allowQuestionsAnytime: true`).
// - `MicroTask` reuses `CheckType`, `MicroTaskId`, `ShiftDirection`, `ChoiceOption` from `board.ts`.
//   Code-checked tasks (`number`, `direction`, `choice`) carry `expectedAnswer` for local checking;
//   `freehand` tasks forbid `expectedAnswer` and are graded by the model from the answer-frame PNG.
// - `VerdictComment.region` (decision 18) is a normalized `[0..1]` rectangle on the answer-frame
//   snapshot image the model received — allowed ONLY for verdict comments, never for board layout.
//   If omitted, the comment applies to the whole frame.
// - All objects are `strictObject` so unknown keys fail validation at boundaries.
import { z } from 'zod';
import {
  BoardElementId,
  CheckType,
  ChoiceOption,
  MicroTaskId,
  NumberTolerance,
  NumberUnit,
  ShiftDirection,
} from './board.js';
import { EntityId, LocalId, SlugId } from './ids.js';

// ---------------------------------------------------------------------------
// Identifiers and shared atoms
// ---------------------------------------------------------------------------

const MinMaxRange = z
  .strictObject({
    min: z.int().min(1).max(10),
    max: z.int().min(1).max(10),
  })
  .refine((r) => r.min <= r.max, 'min must be <= max');

/** Unique id of a lesson instance. */
export const LessonId = EntityId.describe('Id of a lesson instance.');
export type LessonId = z.infer<typeof LessonId>;

/** Stage slug inside a lesson template, e.g. `recap`, `overview`, `case`. */
export const StageId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'expected a lowercase stage id slug')
  .describe('Stage id from the active lesson template, e.g. "recap", "overview", "case".');
export type StageId = z.infer<typeof StageId>;

/** Lesson template identifier, e.g. `default`, `exam-prep`. */
export const LessonTemplateId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,127}$/, 'expected a lowercase template id slug')
  .describe('Identifier of a lesson template file, e.g. "default" or "exam-prep".');
export type LessonTemplateId = z.infer<typeof LessonTemplateId>;

/** Short stage name for the compact plan button, e.g. "Кейс" in "Кейс 3/6". */
export const StageShortTitle = z.string().trim().min(1).max(24);
export type StageShortTitle = z.infer<typeof StageShortTitle>;

/** A stage left out because it does not fit the topic, and why, for the student. */
export const SkippedStage = z.strictObject({
  stageId: StageId,
  reason: z.string().trim().min(1).max(200).describe('Shown to the student in the lesson plan.'),
});
export type SkippedStage = z.infer<typeof SkippedStage>;

export const LESSON_MODES = ['standard', 'exam_prep'] as const;
export const LessonMode = z.enum(LESSON_MODES);
export type LessonMode = z.infer<typeof LessonMode>;

export const LESSON_STATUSES = ['active', 'paused', 'completed'] as const;
export const LessonStatus = z.enum(LESSON_STATUSES);
export type LessonStatus = z.infer<typeof LessonStatus>;

// ---------------------------------------------------------------------------
// Hint ladder (SPEC «Практика і перевірка», LESSON-03)
// ---------------------------------------------------------------------------

/** Ordered hint ladder depth recorded as evidence. */
export const HINT_LEVELS = ['none', 'hint', 'direction', 'solved_step'] as const;
export const HintLevel = z.enum(HINT_LEVELS);
export type HintLevel = z.infer<typeof HintLevel>;

/** Non-empty hint steps provided for a micro-task, strictly ordered from lightest to deepest. */
export const HintStepLevel = z.enum(['hint', 'direction', 'solved_step']);
export type HintStepLevel = z.infer<typeof HintStepLevel>;

const HINT_STEP_RANK: Record<HintStepLevel, number> = {
  hint: 1,
  direction: 2,
  solved_step: 3,
};

export const HintStep = z.strictObject({
  level: HintStepLevel,
  text: z.string().trim().min(1).max(2000),
});
export type HintStep = z.infer<typeof HintStep>;

// ---------------------------------------------------------------------------
// Verdict (SPEC «Практика і перевірка», QUESTIONS п.18)
// ---------------------------------------------------------------------------

export const VERDICT_STATUSES = ['correct', 'partial', 'wrong'] as const;
export const VerdictStatus = z.enum(VERDICT_STATUSES);
export type VerdictStatus = z.infer<typeof VerdictStatus>;

/**
 * Normalized `[0..1]` rectangle inside the answer-frame snapshot image the model received
 * (decision 18). Allowed ONLY for verdict comments; never used to place board elements.
 */
export const VerdictRegion = z
  .strictObject({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
  })
  .refine(
    (r) => r.x + r.width <= 1.0001 && r.y + r.height <= 1.0001,
    'region must fit within [0,1]',
  )
  .describe(
    'Normalized [0..1] rectangle inside the answer-frame snapshot image the model received. Allowed only for verdict comments; never used to place board elements.',
  );
export type VerdictRegion = z.infer<typeof VerdictRegion>;

/** Short "why not yet" explanation of a wrong answer. It must not name the right one. */
export const WhyNotText = z.string().trim().min(1).max(300);
export type WhyNotText = z.infer<typeof WhyNotText>;

/** Feedback comment anchored either to a normalized snapshot region or to the whole frame. */
export const VerdictComment = z.strictObject({
  text: z.string().trim().min(1).max(1000).describe('Short feedback comment.'),
  targetId: BoardElementId.optional().describe('Optional element id inside the answer frame.'),
  region: VerdictRegion.optional().describe(
    'Optional normalized [0..1] rectangle on the answer-frame snapshot image the model received (allowed only for verdict comments; never used to place board elements). If omitted, the comment applies to the whole frame.',
  ),
});
export type VerdictComment = z.infer<typeof VerdictComment>;

/** Full grading verdict consumed by the board overlay and learning model. */
export const Verdict = z
  .strictObject({
    taskId: MicroTaskId,
    frameId: BoardElementId.optional().describe('Answer frame id being graded, if present.'),
    status: VerdictStatus,
    summary: z.string().trim().min(1).max(1000).describe('Short feedback shown to the student.'),
    comments: z.array(VerdictComment).max(20).optional(),
    checkedBy: z.enum(['code', 'model']),
    nextHintAvailable: z.boolean().optional(),
    whyNot: WhyNotText.optional().describe(
      'Why the answer the student gave is not right yet: the one text of the task written for it. Never the texts for other answers.',
    ),
  })
  .refine((verdict) => verdict.whyNot === undefined || verdict.status !== 'correct', {
    message: 'whyNot is allowed only when the answer is not correct',
    path: ['whyNot'],
  });
export type Verdict = z.infer<typeof Verdict>;

// ---------------------------------------------------------------------------
// Micro-task (reusing CheckType, MicroTaskId, ShiftDirection, ChoiceOption from board.ts)
// ---------------------------------------------------------------------------

const microTaskBase = {
  id: MicroTaskId,
  conceptId: SlugId.describe('Stable id of the course concept practiced by this task.'),
  prompt: z.string().trim().min(1).max(4000).describe('Task statement shown to the student.'),
  hints: z
    .array(HintStep)
    .max(3)
    .optional()
    .describe('Optional ordered hint ladder (hint -> direction -> solved_step).'),
};

const WRONG_ANSWERS_DESCRIPTION =
  'Private: a short "why not yet" text for every wrong answer; it must not reveal the right one. The app shows only the text for the answer the student gave. Leave out unless your instructions ask for it.';

export const NumberMicroTask = z.strictObject({
  ...microTaskBase,
  check: z.literal('number'),
  unit: NumberUnit.optional(),
  /** Optional absolute tolerance; when absent, `@tutor/checkers` applies its documented default. */
  tolerance: NumberTolerance.optional(),
  expectedAnswer: z.strictObject({
    check: z.literal('number'),
    value: z.number(),
  }),
  wrongAnswers: z
    .array(
      z.strictObject({
        value: z
          .number()
          .optional()
          .describe('A typical wrong number; exactly one entry has none: any other number.'),
        text: WhyNotText,
      }),
    )
    .min(1)
    .max(8)
    .optional()
    .describe(WRONG_ANSWERS_DESCRIPTION),
});
export type NumberMicroTask = z.infer<typeof NumberMicroTask>;

export const DirectionMicroTask = z.strictObject({
  ...microTaskBase,
  check: z.literal('direction'),
  directions: z.array(ShiftDirection).min(2).describe('Direction buttons offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('direction'),
    value: ShiftDirection,
  }),
  wrongAnswers: z
    .array(z.strictObject({ value: ShiftDirection, text: WhyNotText }))
    .min(1)
    .max(8)
    .optional()
    .describe(WRONG_ANSWERS_DESCRIPTION),
});
export type DirectionMicroTask = z.infer<typeof DirectionMicroTask>;

export const ChoiceMicroTask = z.strictObject({
  ...microTaskBase,
  check: z.literal('choice'),
  options: z.array(ChoiceOption).min(2).max(8).describe('Options offered to the student.'),
  expectedAnswer: z.strictObject({
    check: z.literal('choice'),
    optionId: LocalId,
  }),
  wrongAnswers: z
    .array(z.strictObject({ optionId: LocalId, text: WhyNotText }))
    .min(1)
    .max(8)
    .optional()
    .describe(WRONG_ANSWERS_DESCRIPTION),
});
export type ChoiceMicroTask = z.infer<typeof ChoiceMicroTask>;

export const FreehandMicroTask = z.strictObject({
  ...microTaskBase,
  check: z.literal('freehand'),
  rubric: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe('Optional grading guidance used by the model when checking the snapshot.'),
});
export type FreehandMicroTask = z.infer<typeof FreehandMicroTask>;

/** What is wrong with `wrongAnswers` of a task; the message never names an answer. */
function wrongAnswersProblem(
  task: NumberMicroTask | DirectionMicroTask | ChoiceMicroTask | FreehandMicroTask,
): string | null {
  if (task.check === 'freehand' || !task.wrongAnswers) return null;
  if (task.check === 'number') {
    const values = task.wrongAnswers.map((wrong) => wrong.value);
    if (new Set(values).size !== values.length) return 'wrongAnswers must be unique';
    if (values.includes(task.expectedAnswer.value)) return 'wrongAnswers must all be wrong';
    return values.includes(undefined) ? null : 'wrongAnswers need one entry without value';
  }
  const [right, all, given] =
    task.check === 'direction'
      ? [task.expectedAnswer.value, task.directions, task.wrongAnswers.map((w) => w.value)]
      : [
          task.expectedAnswer.optionId,
          task.options.map((option) => option.id),
          task.wrongAnswers.map((w) => w.optionId),
        ];
  const ids = new Set<string>(given);
  if (ids.size !== given.length) return 'wrongAnswers must be unique';
  if (ids.has(right)) return 'wrongAnswers must all be wrong';
  const wrong = all.filter((id) => id !== right);
  return ids.size === wrong.length && wrong.every((id) => ids.has(id))
    ? null
    : 'wrongAnswers must cover every wrong answer of the task and nothing else';
}

/**
 * Practice micro-task embedded inside a lesson step. Code-checked variants (`number`,
 * `direction`, `choice`) require `expectedAnswer`; `freehand` forbids it.
 */
export const MicroTask = z
  .discriminatedUnion('check', [
    NumberMicroTask,
    DirectionMicroTask,
    ChoiceMicroTask,
    FreehandMicroTask,
  ])
  .superRefine((task, ctx) => {
    if (task.hints) {
      let prevRank = 0;
      for (const [i, step] of task.hints.entries()) {
        const rank = HINT_STEP_RANK[step.level];
        if (rank <= prevRank) {
          ctx.addIssue({
            code: 'custom',
            message: 'hints must be unique and ordered: hint -> direction -> solved_step',
            path: ['hints', i, 'level'],
          });
        }
        prevRank = rank;
      }
    }
    if (task.check === 'direction') {
      if (new Set(task.directions).size !== task.directions.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'directions must be unique',
          path: ['directions'],
        });
      }
      if (!task.directions.includes(task.expectedAnswer.value)) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedAnswer.value must be one of directions',
          path: ['expectedAnswer', 'value'],
        });
      }
    } else if (task.check === 'choice') {
      const optionIds = task.options.map((o) => o.id);
      if (new Set(optionIds).size !== optionIds.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'option ids must be unique',
          path: ['options'],
        });
      }
      if (!optionIds.includes(task.expectedAnswer.optionId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'expectedAnswer.optionId must be one of options[].id',
          path: ['expectedAnswer', 'optionId'],
        });
      }
    }
    const problem = wrongAnswersProblem(task);
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['wrongAnswers'] });
  });
export type MicroTask = z.infer<typeof MicroTask>;

// ---------------------------------------------------------------------------
// Student-safe micro-task projection (IPC / renderer allowlist)
// ---------------------------------------------------------------------------

const publicMicroTaskBasePick = {
  id: true,
  conceptId: true,
  prompt: true,
} as const;

export const PublicNumberMicroTask = NumberMicroTask.pick({
  ...publicMicroTaskBasePick,
  check: true,
  unit: true,
});
export type PublicNumberMicroTask = z.infer<typeof PublicNumberMicroTask>;

export const PublicDirectionMicroTask = DirectionMicroTask.pick({
  ...publicMicroTaskBasePick,
  check: true,
  directions: true,
});
export type PublicDirectionMicroTask = z.infer<typeof PublicDirectionMicroTask>;

export const PublicChoiceMicroTask = ChoiceMicroTask.pick({
  ...publicMicroTaskBasePick,
  check: true,
  options: true,
});
export type PublicChoiceMicroTask = z.infer<typeof PublicChoiceMicroTask>;

export const PublicFreehandMicroTask = FreehandMicroTask.pick({
  ...publicMicroTaskBasePick,
  check: true,
});
export type PublicFreehandMicroTask = z.infer<typeof PublicFreehandMicroTask>;

/**
 * Student-safe micro-task projection derived from `MicroTask` via strict `.pick()` allowlists.
 * Excludes `expectedAnswer`, `tolerance`, `hints`, `wrongAnswers`, and `rubric` (plus any future field added
 * to `MicroTask`). This is the ONLY micro-task shape allowed over IPC and in the renderer.
 */
export const PublicMicroTask = z
  .discriminatedUnion('check', [
    PublicNumberMicroTask,
    PublicDirectionMicroTask,
    PublicChoiceMicroTask,
    PublicFreehandMicroTask,
  ])
  .superRefine((task, ctx) => {
    if (task.check === 'direction') {
      if (new Set(task.directions).size !== task.directions.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'directions must be unique',
          path: ['directions'],
        });
      }
    } else if (task.check === 'choice') {
      const optionIds = task.options.map((o) => o.id);
      if (new Set(optionIds).size !== optionIds.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'option ids must be unique',
          path: ['options'],
        });
      }
    }
  })
  .describe(
    'Student-safe micro-task projection without expectedAnswer, tolerance, hints, or rubric. The only micro-task shape allowed over IPC and in the renderer.',
  );
export type PublicMicroTask = z.infer<typeof PublicMicroTask>;

/**
 * Pure strict-allowlist projection from `MicroTask` to `PublicMicroTask`.
 * Never uses object rest/spread so future fields added to `MicroTask` cannot leak by accident.
 * Output is re-validated with `PublicMicroTask.parse` before returning.
 */
export function toPublicMicroTask(task: MicroTask): PublicMicroTask {
  switch (task.check) {
    case 'number':
      return PublicMicroTask.parse({
        id: task.id,
        conceptId: task.conceptId,
        prompt: task.prompt,
        check: 'number',
        ...(task.unit === undefined ? {} : { unit: task.unit }),
      });
    case 'direction':
      return PublicMicroTask.parse({
        id: task.id,
        conceptId: task.conceptId,
        prompt: task.prompt,
        check: 'direction',
        directions: [...task.directions],
      });
    case 'choice':
      return PublicMicroTask.parse({
        id: task.id,
        conceptId: task.conceptId,
        prompt: task.prompt,
        check: 'choice',
        options: task.options.map((o) => ({ id: o.id, label: o.label })),
      });
    case 'freehand':
      return PublicMicroTask.parse({
        id: task.id,
        conceptId: task.conceptId,
        prompt: task.prompt,
        check: 'freehand',
      });
  }
}

// ---------------------------------------------------------------------------
// Lesson template as data (SPEC «Сценарій уроку і шаблони методу»)
// ---------------------------------------------------------------------------

export const TUTOR_ACTION_KINDS = [
  'recap_tasks',
  'bridge_to_topic',
  'explain_overview',
  'present_theory',
  'show_example',
  'highlight_nuances',
  'ask_micro_task',
  'show_live_data',
  'animate_curve',
  'summarize',
  'preview_next',
  'drill_weak_concepts',
  'review_misconceptions',
] as const;
export const TutorActionKind = z.enum(TUTOR_ACTION_KINDS);
export type TutorActionKind = z.infer<typeof TutorActionKind>;

export const TutorAction = z.strictObject({
  id: LocalId,
  kind: TutorActionKind,
  instruction: z.string().trim().min(1).max(1000),
  repeat: MinMaxRange.optional().describe('Optional [min, max] repetition range for this action.'),
});
export type TutorAction = z.infer<typeof TutorAction>;

export const QUESTION_TRIGGERS = [
  'stage_start',
  'after_theory',
  'after_example',
  'after_nuances',
  'after_action',
  'stage_end',
  'anytime',
] as const;
export const QuestionTrigger = z.enum(QUESTION_TRIGGERS);
export type QuestionTrigger = z.infer<typeof QuestionTrigger>;

/** Point within a lesson stage where the tutor checks understanding or invites questions. */
export const QuestionMoment = z.strictObject({
  id: LocalId,
  trigger: QuestionTrigger,
  afterActionId: LocalId.optional().describe('Action id when trigger is "after_action".'),
  promptHint: z.string().trim().min(1).max(500).optional(),
  checkTypes: z
    .array(CheckType)
    .min(1)
    .max(4)
    .optional()
    .describe('Preferred micro-task check types at this moment.'),
  count: MinMaxRange.optional().describe('Optional [min, max] number of micro-tasks.'),
});
export type QuestionMoment = z.infer<typeof QuestionMoment>;

export const LessonTemplateStage = z
  .strictObject({
    id: StageId,
    title: z.string().trim().min(1).max(200),
    shortTitle: StageShortTitle.optional(),
    goal: z.string().trim().min(1).max(1000),
    repeatable: z.boolean().optional(),
    actions: z.array(TutorAction).min(1).max(20),
    questionMoments: z.array(QuestionMoment).max(10),
  })
  .superRefine((stage, ctx) => {
    const actionIds = new Set<string>();
    for (const [i, action] of stage.actions.entries()) {
      if (actionIds.has(action.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate action id "${action.id}"`,
          path: ['actions', i, 'id'],
        });
      }
      actionIds.add(action.id);
    }

    const momentIds = new Set<string>();
    for (const [i, moment] of stage.questionMoments.entries()) {
      if (momentIds.has(moment.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate question moment id "${moment.id}"`,
          path: ['questionMoments', i, 'id'],
        });
      }
      momentIds.add(moment.id);

      if (moment.trigger === 'after_action' && !moment.afterActionId) {
        ctx.addIssue({
          code: 'custom',
          message: 'afterActionId is required when trigger is "after_action"',
          path: ['questionMoments', i, 'afterActionId'],
        });
      }
      if (moment.afterActionId && !actionIds.has(moment.afterActionId)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown action id "${moment.afterActionId}"`,
          path: ['questionMoments', i, 'afterActionId'],
        });
      }
      if (moment.checkTypes && new Set(moment.checkTypes).size !== moment.checkTypes.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'checkTypes must be unique',
          path: ['questionMoments', i, 'checkTypes'],
        });
      }
    }
  });
export type LessonTemplateStage = z.infer<typeof LessonTemplateStage>;

/** Declarative lesson method template (e.g. `templates/lessons/default.json`). */
export const LessonTemplate = z
  .strictObject({
    schemaVersion: z.literal(1),
    id: LessonTemplateId,
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(2000),
    mode: LessonMode,
    allowQuestionsAnytime: z
      .literal(true)
      .describe('Chat stays open during every lesson stage (SPEC).'),
    stages: z.array(LessonTemplateStage).min(1).max(20),
  })
  .superRefine((template, ctx) => {
    const stageIds = new Set<string>();
    for (const [i, stage] of template.stages.entries()) {
      if (stageIds.has(stage.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate stage id "${stage.id}"`,
          path: ['stages', i, 'id'],
        });
      }
      stageIds.add(stage.id);
    }
  });
export type LessonTemplate = z.infer<typeof LessonTemplate>;
