// Tutor prompts (LESSON-01). Prompt text lives in `packages/lesson/prompts/*.md`; this module only
// loads and fills placeholders from lesson-template data. Nothing about the teaching method is
// hardcoded here.
//
// Tutor language (LESSON-11, QUESTIONS п.37): one Ukrainian set of instructions for every language
// plus an explicit directive in the tutor language itself. Two translated sets would drift apart in
// rules that have nothing to do with language. The directive is the last thing in each prompt, after
// all data, and `TutorPromptTexts` carries the language, so one lesson cannot mix two.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Language as LanguageSchema,
  MAX_MODEL_RELATIVE_TOLERANCE,
  MAX_MODEL_ZERO_TOLERANCE,
} from '@tutor/contracts';
import type {
  BoardElementId,
  Confidence,
  Language,
  LessonTemplate,
  LessonTemplateStage,
  McpToolName,
  MicroTaskId,
  VerdictStatus,
} from '@tutor/contracts';
import { buildStageTurns, DEFAULT_TUTOR_TOOLS } from './flow.js';
import type { LessonTurn } from './flow.js';

/** Text of one frame (QUESTIONS п.44); a longer line counts as several. */
export const MAX_THEORY_LINES = 3;
export const MAX_THEORY_LINE_CHARS = 80;

export interface TutorPromptTexts {
  /** Tutor language of the lesson: of every prompt built from these texts and of code verdicts. */
  readonly language: Language;
  readonly system: string;
  readonly stage: string;
  readonly check: string;
}

/** Lesson-level data for filling prompt placeholders. */
export interface LessonPromptContext {
  readonly topic: string;
  /** Optional extra context lines (e.g. course name, concept list); already chosen by code. */
  readonly extraContext?: readonly string[];
  /** Names of the tools the model really has. Prompts and turns mention no others. */
  readonly availableTools?: readonly string[];
}

/** How the last task ended. No answer here: the tutor set the task and knows it. */
export interface PreviousTask {
  readonly taskId: MicroTaskId;
  readonly attempts: number;
  /** The last verdict; anything but `correct` means the task is not passed. */
  readonly status: VerdictStatus;
}

/** One turn inside a stage, for `buildStagePrompt`. */
export interface StageTurnContext {
  readonly turn: LessonTurn;
  /** The task the student had just before this turn, solved or given up. */
  readonly previous?: PreviousTask | null;
  /** The same turn was sent before and did not finish. */
  readonly retry?: boolean;
}

/** Text-only inputs for building a freehand model-check prompt (never contains image data). */
export interface CheckPromptInput {
  readonly taskId: MicroTaskId;
  readonly frameId: BoardElementId;
  readonly taskPrompt: string;
  readonly confidence: Confidence;
  readonly rubric?: string;
}

/** Default directory containing shipped prompt markdown files. */
export const DEFAULT_PROMPTS_DIR = fileURLToPath(new URL('../prompts/', import.meta.url));

/** Tutor language when the caller names none. */
export const DEFAULT_TUTOR_LANGUAGE: Language = 'uk';

const LANGUAGE_VALUES: Readonly<
  Record<Language, { readonly tutorLanguage: string; readonly languageDirective: string }>
> = {
  uk: { tutorLanguage: 'українська', languageDirective: 'Відповідай українською мовою.' },
  en: { tutorLanguage: 'англійська', languageDirective: 'Always reply in English.' },
};

const CONFIDENCE_LABELS: Readonly<Record<Confidence, string>> = {
  confident: 'впевнено',
  unsure: 'не дуже',
  guessing: 'вгадую',
};

const DEFAULT_RUBRIC_TEXT =
  'Не задана; оціни правильність, повноту й логіку міркувань за умовою задачі.';

/**
 * Loads prompt files. `promptsDir` comes from config; defaults to the package `prompts/` folder.
 * `language` is the tutor language at the start of the lesson; the result is frozen, so a later
 * change of the setting reaches only the next lesson.
 */
export async function loadTutorPrompts(
  promptsDir: string = DEFAULT_PROMPTS_DIR,
  language: Language = DEFAULT_TUTOR_LANGUAGE,
): Promise<TutorPromptTexts> {
  const lessonLanguage = LanguageSchema.parse(language);
  const [system, stage, check] = await Promise.all([
    readFile(path.join(promptsDir, 'tutor-system.md'), 'utf8'),
    readFile(path.join(promptsDir, 'stage.md'), 'utf8'),
    readFile(path.join(promptsDir, 'check.md'), 'utf8'),
  ]);
  return Object.freeze({
    language: lessonLanguage,
    system: toLf(system),
    stage: toLf(stage),
    check: toLf(check),
  });
}

/** A Windows checkout may have CRLF files; the model must get the same prompt on every OS. */
function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Replaces `{{name}}` placeholders in a single non-recursive pass. Inserted values are never
 * re-scanned, so student or task text cannot trigger placeholder substitution or injection.
 * Unknown placeholders are an error, not silent blanks.
 */
export function renderPromptText(text: string, values: Readonly<Record<string, string>>): string {
  return text
    .replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
      if (!Object.prototype.hasOwnProperty.call(values, name)) {
        throw new Error(`Prompt placeholder "{{${name}}}" has no value.`);
      }
      const value = values[name];
      if (value === undefined) throw new Error(`Prompt placeholder "{{${name}}}" has no value.`);
      return value;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Lines of a prompt file marked `[[name]]` at the start (after `- ` in a list) stay only if `name` is in `on`; the mark itself
 * goes away. Runs on the file text before any data is put in, so data cannot use it.
 */
function keepLines(text: string, on: readonly string[]): string {
  return text
    .split('\n')
    .flatMap((line) => {
      const mark = /^(- )?\[\[(\w+)\]\] /.exec(line);
      if (!mark) return [line];
      return on.includes(mark[2]!) ? [(mark[1] ?? '') + line.slice(mark[0].length)] : [];
    })
    .join('\n');
}

/** Tools that put content into a frame, in the order the prompt names them. */
const CONTENT_TOOLS = [
  'board_add_text',
  'board_add_curve',
  'board_add_series',
  'board_add_slide',
  'board_add_image',
  'board_add_diagram',
] as const satisfies readonly McpToolName[];

/** Untrusted one-line data (topic, course title): it must not open a prompt section of its own. */
function toOneLine(text: string): string {
  return text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

export function buildSystemPrompt(
  texts: TutorPromptTexts,
  template: LessonTemplate,
  context: LessonPromptContext,
): string {
  const extra = (context.extraContext ?? []).map((line) => `- ${toOneLine(line)}`).join('\n');
  const tools = context.availableTools ?? DEFAULT_TUTOR_TOOLS;
  return renderPromptText(keepLines(texts.system, tools), {
    templateId: template.id,
    templateName: template.name,
    templateDescription: template.description,
    mode: template.mode,
    topic: toOneLine(context.topic),
    lessonContext: extra,
    contentTools: CONTENT_TOOLS.filter((tool) => tools.includes(tool))
      .map((tool) => `\`${tool}\``)
      .join(', '),
    stageList: template.stages.map((s) => `${s.id} («${s.title}»)`).join(' → '),
    maxTheoryLines: String(MAX_THEORY_LINES),
    maxTheoryLineChars: String(MAX_THEORY_LINE_CHARS),
    maxRelativeTolerancePercent: String(MAX_MODEL_RELATIVE_TOLERANCE * 100),
    maxZeroTolerance: String(MAX_MODEL_ZERO_TOLERANCE),
    ...LANGUAGE_VALUES[texts.language],
  });
}

/** Without `context` it is the first turn of the stage. */
export function buildStagePrompt(
  texts: TutorPromptTexts,
  template: LessonTemplate,
  stage: LessonTemplateStage,
  context?: StageTurnContext,
): string {
  const turn = context?.turn ?? buildStageTurns(stage)[0];
  if (!turn) throw new Error(`Stage "${stage.id}" has nothing to do.`);
  const { step, task } = turn;
  const previous = context?.previous ?? null;
  const actions = turn.actions.map((a, i) => `${i + 1}. [${a.id}] ${a.instruction}`).join('\n');
  const moments = [...turn.moments, ...(task ? [task] : [])].map((m) => {
    const parts = [`[${m.id}]`];
    if (m.checkTypes) parts.push(`мікрозадача, типи перевірки: ${m.checkTypes.join(', ')}.`);
    if (m.promptHint) parts.push(m.promptHint);
    return `- ${parts.join(' ')}`;
  });
  const flags = [
    task ? 'task' : 'no_task',
    ...(step ? [stage.repeatable ? 'step' : 'part'] : []),
    ...(stage.repeatable && step && step.total > 1 && step.current === step.total
      ? ['last_step']
      : []),
    ...(previous ? [previous.status === 'correct' ? 'solved' : 'unsolved'] : []),
    ...(context?.retry ? ['retry'] : []),
  ];
  return renderPromptText(keepLines(texts.stage, flags), {
    stageIndex: String(template.stages.indexOf(stage) + 1),
    stageCount: String(template.stages.length),
    stageTitle: stage.title,
    stageGoal: stage.goal,
    stepCurrent: String(step?.current ?? ''),
    stepTotal: String(step?.total ?? ''),
    previousTaskId: previous?.taskId ?? '',
    previousAttempts: String(previous?.attempts ?? ''),
    previousStatus: previous?.status ?? '',
    actions: actions || '- Лише мікрозадача, без нових пояснень.',
    questionMoments:
      moments.join('\n') || '- Немає окремих моментів, відповідай на питання студента за потреби.',
    ...LANGUAGE_VALUES[texts.language],
  });
}

/**
 * Builds the text-only prompt for grading a `freehand` answer-frame snapshot.
 * Never handles images; main attaches the single frame PNG separately.
 */
export function buildCheckPrompt(texts: TutorPromptTexts, input: CheckPromptInput): string {
  const rubric =
    input.rubric !== undefined && input.rubric.trim().length > 0
      ? input.rubric
      : DEFAULT_RUBRIC_TEXT;
  const confidenceText = `${CONFIDENCE_LABELS[input.confidence]} (${input.confidence})`;
  return renderPromptText(texts.check, {
    taskId: input.taskId,
    frameId: input.frameId,
    taskPrompt: input.taskPrompt,
    rubric,
    confidence: confidenceText,
    ...LANGUAGE_VALUES[texts.language],
  });
}
