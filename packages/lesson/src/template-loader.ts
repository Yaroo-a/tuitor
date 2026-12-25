// Lesson template loader (LESSON-01). The teaching method is data: a JSON file validated by the
// `LessonTemplate` contract. The directory is always a parameter (from app config), never a
// hardcoded path, so replacing a file changes the lesson without touching code.
//
// Languages (LESSON-11): `<id>.json` is the base file, `<id>.<language>.json` (e.g.
// `default.en.json`) its translation with the same ids and structure and the same `id` field. A
// template without a translation is used as is: the tutor language is set by the prompts, not by it.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Language, LessonTemplate, LessonTemplateId } from '@tutor/contracts';
import type { LessonTemplateStage } from '@tutor/contracts';

/** Default directory containing shipped lesson template JSON files. */
export const DEFAULT_TEMPLATES_DIR = fileURLToPath(
  new URL('../../../templates/lessons/', import.meta.url),
);

export type LessonTemplateErrorCode =
  | 'invalid_id'
  | 'not_found'
  | 'read_failed'
  | 'invalid_json'
  | 'invalid_template'
  | 'id_mismatch'
  | 'no_practical_stage';

/** Human-readable template loading error that always names the offending file. */
export class LessonTemplateError extends Error {
  override readonly name = 'LessonTemplateError';
  constructor(
    readonly code: LessonTemplateErrorCode,
    readonly source: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`Lesson template "${source}": ${message}`, options);
  }
}

function describeIssues(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): string {
  return error.issues
    .slice(0, 10)
    .map(
      (issue) =>
        `${issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)'}: ${issue.message}`,
    )
    .join('; ');
}

/** Parses already-read JSON text into a validated template. `source` is used in error messages. */
export function parseLessonTemplate(jsonText: string, source: string): LessonTemplate {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (cause) {
    throw new LessonTemplateError('invalid_json', source, 'file is not valid JSON.', { cause });
  }
  const result = LessonTemplate.safeParse(raw);
  if (!result.success) {
    throw new LessonTemplateError('invalid_template', source, describeIssues(result.error), {
      cause: result.error,
    });
  }
  return result.data;
}

/** Text of a template file, or `null` if there is no such file. */
async function readTemplateFile(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw new LessonTemplateError('read_failed', file, `cannot read file (${String(code)}).`, {
      cause,
    });
  }
}

/**
 * Loads and validates `<templatesDir>/<id>.<language>.json` if `language` is given and the file
 * exists, otherwise `<templatesDir>/<id>.json`. The file's own `id` must match the requested id so
 * that a template cannot silently masquerade as another one.
 */
export async function loadLessonTemplate(
  templatesDir: string,
  templateId: string,
  language?: Language,
): Promise<LessonTemplate> {
  const idResult = LessonTemplateId.safeParse(templateId);
  if (!idResult.success) {
    throw new LessonTemplateError('invalid_id', templateId, 'not a valid template id slug.');
  }
  const id = idResult.data;
  let file = path.join(templatesDir, `${id}.json`);
  let text: string | null = null;
  if (language !== undefined) {
    const translated = path.join(templatesDir, `${id}.${Language.parse(language)}.json`);
    text = await readTemplateFile(translated);
    if (text !== null) file = translated;
  }
  text ??= await readTemplateFile(file);
  if (text === null) throw new LessonTemplateError('not_found', file, 'file does not exist.');
  const template = parseLessonTemplate(text, file);
  if (template.id !== id) {
    throw new LessonTemplateError(
      'id_mismatch',
      file,
      `file id "${id}" does not match template id "${template.id}".`,
    );
  }
  return template;
}

/** Sorted ids of the templates in a directory: `<id>.json` files, without their translations. */
export async function listLessonTemplateIds(templatesDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(templatesDir);
  } catch (cause) {
    throw new LessonTemplateError('read_failed', templatesDir, 'cannot read templates directory.', {
      cause,
    });
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -'.json'.length))
    .filter((id) => LessonTemplateId.safeParse(id).success)
    .sort();
}

/**
 * Picks the M1 practical stage strictly from template data (never by hardcoded stage id):
 * the first stage that has a `present_theory` action and a question moment with `checkTypes`.
 */
export function selectPracticalStage(template: LessonTemplate): LessonTemplateStage {
  const stage = template.stages.find(
    (s) =>
      s.actions.some((a) => a.kind === 'present_theory') &&
      s.questionMoments.some((m) => m.checkTypes !== undefined && m.checkTypes.length > 0),
  );
  if (!stage) {
    throw new LessonTemplateError(
      'no_practical_stage',
      template.id,
      'template has no stage that presents theory and has a question moment with checkTypes.',
    );
  }
  return stage;
}
