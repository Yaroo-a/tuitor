// Order of a lesson (LESSON-02): a template becomes a flat list of tutor turns. Pure data, no model.
//
// One turn is one prompt to the agent, and it ends where the student has to do something. The rules
// are read from the template, never from stage ids:
// - A question moment with `checkTypes` is a micro-task. It ends its turn; the actions after it wait
//   for the answer (predict first, see the animation later).
// - An `ask_micro_task` action starts a turn of its own. So a template chooses whether the theory and
//   the task of a step come together (no such action) or one click apart.
// - `count.min` of the moment is the number of such task turns.
// - In a `repeatable` stage the first action with `repeat` gives the number of steps (`repeat.min`),
//   and all turns of the stage run once per step.
// - An action whose tool the model does not have is left out; a stage with nothing left is skipped.
import { SkippedStage } from '@tutor/contracts';
import type {
  Language,
  LessonStepProgress,
  LessonTemplate,
  LessonTemplateStage,
  McpToolName,
  QuestionMoment,
  StageId,
  TutorAction,
  TutorActionKind,
} from '@tutor/contracts';

export interface LessonTurn {
  readonly stageId: StageId;
  /** `null` when the stage has no steps. */
  readonly step: LessonStepProgress | null;
  readonly actions: readonly TutorAction[];
  /** Moments without a task: the tutor may invite questions. */
  readonly moments: readonly QuestionMoment[];
  /** The micro-task this turn ends with; `null` for a turn that only explains. */
  readonly task: QuestionMoment | null;
}

export interface LessonFlow {
  /** Never empty. Turns of a skipped stage are here too: `nextTurnIndex` passes over them. */
  readonly turns: readonly LessonTurn[];
  readonly skipped: readonly SkippedStage[];
}

/**
 * Tools of the tutor when the caller names none. The app should pass its own list
 * (`LessonPromptContext.availableTools`), so a new tool reaches the prompts without a change here.
 */
export const DEFAULT_TUTOR_TOOLS: readonly McpToolName[] = [
  'board_add_frame',
  'board_add_text',
  'board_add_curve',
  'board_add_answer_frame',
  'lesson_set_micro_task',
  'submit_verdict',
];

const ACTION_TOOL: Partial<Record<TutorActionKind, McpToolName>> = {
  show_live_data: 'board_add_series',
  animate_curve: 'board_add_curve',
};

const SKIP_REASONS: Readonly<Record<'recap' | 'tools', Readonly<Record<Language, string>>>> = {
  recap: { uk: 'Поки немає чого повторювати.', en: 'Nothing to review yet.' },
  tools: { uk: 'Цей етап поки недоступний.', en: 'This stage is not available yet.' },
};

export function buildLessonFlow(
  template: LessonTemplate,
  language: Language,
  tools: readonly string[] = DEFAULT_TUTOR_TOOLS,
  skippedStages: readonly SkippedStage[] = [],
): LessonFlow {
  const skipped = skippedStages.map((entry) => SkippedStage.parse(entry));
  const ids = new Set(skipped.map((entry) => entry.stageId));
  if (
    ids.size !== skipped.length ||
    skipped.some((entry) => !template.stages.some((stage) => stage.id === entry.stageId))
  ) {
    throw new Error('Expected unique skipped stages from the lesson template.');
  }
  const turns = template.stages.flatMap((stage) => {
    const stageTurns = buildStageTurns(stage, tools);
    if (ids.has(stage.id)) return stageTurns;
    if (stageTurns.length === 0) {
      skipped.push({ stageId: stage.id, reason: SKIP_REASONS.tools[language] });
    } else if (stage.actions.some((action) => action.kind === 'recap_tasks')) {
      // The concepts to recall are chosen by code, and nothing chooses them before LESSON-05.
      skipped.push({ stageId: stage.id, reason: SKIP_REASONS.recap[language] });
    }
    return stageTurns;
  });
  if (nextTurnIndex({ turns, skipped }, -1) === null) {
    throw new Error(`Template "${template.id}" has no stage that can run.`);
  }
  return { turns, skipped };
}

/** Index of the turn after `index` (-1: the first of the lesson), or `null` at the end. */
export function nextTurnIndex(flow: LessonFlow, index: number): number | null {
  const skipped = new Set(flow.skipped.map((stage) => stage.stageId));
  const next = flow.turns.findIndex((turn, i) => i > index && !skipped.has(turn.stageId));
  return next === -1 ? null : next;
}

/** Turns of one stage, in order; empty when none of its actions can be done. */
export function buildStageTurns(
  stage: LessonTemplateStage,
  tools: readonly string[] = DEFAULT_TUTOR_TOOLS,
): LessonTurn[] {
  const once = splitAtTasks(stage, tools);
  const total = stage.repeatable
    ? (stage.actions.find((action) => action.repeat)?.repeat?.min ?? 1)
    : null;
  const turns: LessonTurn[] = [];
  for (let current = 1; current <= (total ?? 1); current += 1) {
    const step = total === null ? null : { current, total };
    for (const part of once) turns.push({ stageId: stage.id, step, moments: [], ...part });
  }
  const free = stage.questionMoments.filter((moment) => !isTask(moment));
  return turns.map((turn, i) => ({
    ...turn,
    moments: free.filter(({ trigger }) => {
      if (trigger === 'anytime') return true;
      return trigger === 'stage_start' ? i === 0 : i === turns.length - 1;
    }),
  }));
}

function splitAtTasks(
  stage: LessonTemplateStage,
  tools: readonly string[],
): Pick<LessonTurn, 'actions' | 'task'>[] {
  const canDo = ({ kind }: TutorAction): boolean => {
    const tool = ACTION_TOOL[kind];
    return tool === undefined || tools.includes(tool);
  };
  const parts: Pick<LessonTurn, 'actions' | 'task'>[] = [];
  let actions: TutorAction[] = [];
  const close = (task: QuestionMoment | null): void => {
    if (task !== null || actions.length > 0) parts.push({ actions, task });
    actions = [];
  };
  const closeWithTasks = (position: number): void => {
    for (const moment of stage.questionMoments) {
      if (!isTask(moment) || taskPosition(stage, moment) !== position) continue;
      const asked = actions;
      for (let i = 0; i < (moment.count?.min ?? 1); i += 1) {
        // Each task turn needs the instruction it belongs to.
        actions = asked;
        close(moment);
      }
    }
  };
  closeWithTasks(-1);
  stage.actions.forEach((action, i) => {
    if (action.kind === 'ask_micro_task') close(null);
    if (canDo(action)) actions = [...actions, action];
    closeWithTasks(i);
  });
  close(null);
  return stage.actions.some(canDo) ? parts : [];
}

function isTask(moment: QuestionMoment): boolean {
  return moment.checkTypes !== undefined && moment.checkTypes.length > 0;
}

/** Index of the action the moment follows; -1 is the start of the stage. */
function taskPosition({ actions }: LessonTemplateStage, moment: QuestionMoment): number {
  const lastOf = (kind: TutorActionKind): number => {
    const index = actions.map((action) => action.kind).lastIndexOf(kind);
    return index === -1 ? actions.length - 1 : index;
  };
  switch (moment.trigger) {
    case 'stage_start':
      return -1;
    case 'after_theory':
      return lastOf('present_theory');
    case 'after_example':
      return lastOf('show_example');
    case 'after_nuances':
      return lastOf('highlight_nuances');
    case 'after_action':
      return actions.findIndex((action) => action.id === moment.afterActionId);
    case 'stage_end':
    case 'anytime':
      return actions.length - 1;
  }
}
