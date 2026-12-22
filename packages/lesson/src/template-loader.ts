// Lesson template loader (LESSON-01). The teaching method is data: a JSON file validated by the
// `LessonTemplate` contract. The directory is always a parameter (from app config), never a
// hardcoded path, so replacing a file changes the lesson without touching code.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LessonTemplate, LessonTemplateId } from '@tutor/contracts';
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

/**
 * Loads `<templatesDir>/<id>.json` and validates it. The file's own `id` must match the file name
 * so that a template cannot silently masquerade as another one.
 */
export async function loadLessonTemplate(
  templatesDir: string,
  templateId: string,
): Promise<LessonTemplate> {
  const idResult = LessonTemplateId.safeParse(templateId);
  if (!idResult.success) {
    throw new LessonTemplateError('invalid_id', templateId, 'not a valid template id slug.');
  }
  const file = path.join(templatesDir, `${idResult.data}.json`);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    throw new LessonTemplateError(
      code === 'ENOENT' ? 'not_found' : 'read_failed',
      file,
      code === 'ENOENT' ? 'file does not exist.' : `cannot read file (${String(code)}).`,
      { cause },
    );
  }
  const template = parseLessonTemplate(text, file);
  if (template.id !== idResult.data) {
    throw new LessonTemplateError(
      'id_mismatch',
      file,
      `file id "${idResult.data}" does not match template id "${template.id}".`,
    );
  }
  return template;
}

/** Ids of all `*.json` templates in a directory (file names without extension), sorted. */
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
