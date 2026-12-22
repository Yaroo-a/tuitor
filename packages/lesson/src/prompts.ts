// Tutor prompts (LESSON-01). Prompt text lives in `packages/lesson/prompts/*.md`; this module only
// loads and fills placeholders from lesson-template data. Nothing about the teaching method is
// hardcoded here.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MODEL_RELATIVE_TOLERANCE, MAX_MODEL_ZERO_TOLERANCE } from '@tutor/contracts';
import type { LessonTemplate, LessonTemplateStage } from '@tutor/contracts';

export interface TutorPromptTexts {
  readonly system: string;
  readonly stage: string;
}

/** Lesson-level data for filling prompt placeholders. */
export interface LessonPromptContext {
  readonly topic: string;
  /** Optional extra context lines (e.g. course name, concept list); already chosen by code. */
  readonly extraContext?: readonly string[];
}

const DEFAULT_PROMPTS_DIR = fileURLToPath(new URL('../prompts/', import.meta.url));

/** Loads prompt files. `promptsDir` comes from config; defaults to the package `prompts/` folder. */
export async function loadTutorPrompts(
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): Promise<TutorPromptTexts> {
  const [system, stage] = await Promise.all([
    readFile(path.join(promptsDir, 'tutor-system.md'), 'utf8'),
    readFile(path.join(promptsDir, 'stage.md'), 'utf8'),
  ]);
  return { system: toLf(system), stage: toLf(stage) };
}

/** A Windows checkout may have CRLF files; the model must get the same prompt on every OS. */
function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** Replaces `{{name}}` placeholders. Unknown placeholders are an error, not silent blanks. */
export function renderPromptText(text: string, values: Readonly<Record<string, string>>): string {
  return text
    .replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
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
