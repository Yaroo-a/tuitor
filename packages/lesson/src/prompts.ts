// Tutor prompts (LESSON-01). Prompt text lives in `packages/lesson/prompts/*.md`; this module only
// loads and fills placeholders from lesson-template data. Nothing about the teaching method is
// hardcoded here.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MODEL_RELATIVE_TOLERANCE, MAX_MODEL_ZERO_TOLERANCE } from '@tutor/contracts';
import type {
  BoardElementId,
  Confidence,
  LessonTemplate,
  LessonTemplateStage,
  MicroTaskId,
} from '@tutor/contracts';

export interface TutorPromptTexts {
  readonly system: string;
  readonly stage: string;
  readonly check: string;
}

/** Lesson-level data for filling prompt placeholders. */
export interface LessonPromptContext {
  readonly topic: string;
  /** Optional extra context lines (e.g. course name, concept list); already chosen by code. */
  readonly extraContext?: readonly string[];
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

const CONFIDENCE_LABELS: Readonly<Record<Confidence, string>> = {
  confident: 'впевнено',
  unsure: 'не дуже',
  guessing: 'вгадую',
};

const DEFAULT_RUBRIC_TEXT =
  'Не задана; оціни правильність, повноту й логіку міркувань за умовою задачі.';

/** Loads prompt files. `promptsDir` comes from config; defaults to the package `prompts/` folder. */
export async function loadTutorPrompts(
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): Promise<TutorPromptTexts> {
  const [system, stage, check] = await Promise.all([
    readFile(path.join(promptsDir, 'tutor-system.md'), 'utf8'),
    readFile(path.join(promptsDir, 'stage.md'), 'utf8'),
    readFile(path.join(promptsDir, 'check.md'), 'utf8'),
  ]);
  return { system: toLf(system), stage: toLf(stage), check: toLf(check) };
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

export function buildSystemPrompt(
  texts: TutorPromptTexts,
  template: LessonTemplate,
  context: LessonPromptContext,
): string {
  const extra = (context.extraContext ?? []).map((line) => `- ${line}`).join('\n');
  return renderPromptText(texts.system, {
    templateId: template.id,
    templateName: template.name,
    templateDescription: template.description,
    mode: template.mode,
    topic: context.topic,
    lessonContext: extra,
    stageList: template.stages.map((s) => `${s.id} («${s.title}»)`).join(' → '),
    maxRelativeTolerancePercent: String(MAX_MODEL_RELATIVE_TOLERANCE * 100),
    maxZeroTolerance: String(MAX_MODEL_ZERO_TOLERANCE),
  });
}

function rangeText(range: { min: number; max: number }): string {
  return range.min === range.max ? `${range.min}` : `${range.min}–${range.max}`;
}

export function buildStagePrompt(
  texts: TutorPromptTexts,
  template: LessonTemplate,
  stage: LessonTemplateStage,
): string {
  const actions = stage.actions
    .map((a, i) => {
      const repeat = a.repeat ? ` (повторів: ${rangeText(a.repeat)})` : '';
      return `${i + 1}. [${a.id}] ${a.instruction}${repeat}`;
    })
    .join('\n');
  const moments =
    stage.questionMoments.length === 0
      ? '- Немає окремих моментів, відповідай на питання студента за потреби.'
      : stage.questionMoments
          .map((m) => {
            const when = m.trigger === 'after_action' ? `після дії ${m.afterActionId}` : m.trigger;
            const parts = [`[${m.id}] коли: ${when}`];
            if (m.checkTypes) parts.push(`типи перевірки: ${m.checkTypes.join(', ')}`);
            if (m.count) parts.push(`кількість задач: ${rangeText(m.count)}`);
            if (m.promptHint) parts.push(m.promptHint);
            return `- ${parts.join('; ')}`;
          })
          .join('\n');
  return renderPromptText(texts.stage, {
    stageIndex: String(template.stages.indexOf(stage) + 1),
    stageCount: String(template.stages.length),
    stageTitle: stage.title,
    stageGoal: stage.goal,
    repeatNote: stage.repeatable
      ? 'Етап повторюваний: його кроки можна проходити серією, по одній мікрозадачі на крок.'
      : '',
    actions,
    questionMoments: moments,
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
  });
}
