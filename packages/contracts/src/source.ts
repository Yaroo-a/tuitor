// Course sources and material paths (CONTRACT-11, ADR 0017; QUESTIONS п.29).
//
// Rules:
// - Source locations (folder and file paths) live only in the app config in main. They never go to
//   the model, the renderer, logs or error texts.
// - A material is identified by (course id, `MaterialPath`), whatever source it came from.
import { z } from 'zod';
import { EntityId } from './ids.js';
import { SafeMaterialPath } from './mcp.js';
import { AbsolutePath } from './provider.js';

// ---------------------------------------------------------------------------
// Material paths
// ---------------------------------------------------------------------------

function canonical(path: string): string {
  return path
    .split(/[/\\]/)
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
    .normalize('NFC');
}

/**
 * The one spelling of a course-relative path: `/` separators (backslashes too), no `.` or empty
 * segments, Unicode NFC. So `./a.pdf`, `a//b.pdf`, `a\b.pdf` and the NFD spelling of a name do not
 * make second materials. Returns `null` for absolute paths, `..`, URL schemes and empty results.
 * Every producer of `materials.rel_path` must pass paths through this function.
 */
export function toMaterialPath(raw: string): string | null {
  if (!SafeMaterialPath.safeParse(raw).success) return null;
  const path = canonical(raw);
  return SafeMaterialPath.safeParse(path).success ? path : null;
}

/** A course-relative path already in the canonical spelling of `toMaterialPath`. */
export const MaterialPath = SafeMaterialPath.refine(
  (path) => path === canonical(path),
  'expected a normalized material path (see toMaterialPath)',
);
export type MaterialPath = z.infer<typeof MaterialPath>;

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export const SOURCE_KINDS = ['moodle', 'folder', 'files', 'link'] as const;
export const SourceKind = z.enum(SOURCE_KINDS);
export type SourceKind = z.infer<typeof SourceKind>;

export const SourceId = EntityId.describe('Id of a course source, unique within its course.');
export type SourceId = z.infer<typeof SourceId>;

/** Link added by the student: http or https, never with a login or password inside. */
export const SourceLinkUrl = z
  .url()
  .max(2048)
  .refine((raw) => /^https?:\/\//i.test(raw), 'link must use http or https')
  // Backslashes end the authority too in http(s) URLs.
  .refine((raw) => !/^https?:\/\/[^/?#\\]*@/i.test(raw), 'link must not embed credentials');
export type SourceLinkUrl = z.infer<typeof SourceLinkUrl>;

const sourceBase = {
  id: SourceId,
  autosync: z
    .boolean()
    .default(false)
    .describe('Sync when the app starts (QUESTIONS п.29). Off by default; never calls the model.'),
};

export const MoodleCourseId = z.string().trim().min(1).max(128);

/** One stored source of a course. Folder and file paths come only from main's pick or drop. */
export const CourseSource = z.discriminatedUnion('kind', [
  z.strictObject({ ...sourceBase, kind: z.literal('moodle'), moodleCourseId: MoodleCourseId }),
  z.strictObject({ ...sourceBase, kind: z.literal('folder'), path: AbsolutePath }),
  z.strictObject({
    ...sourceBase,
    kind: z.literal('files'),
    paths: z.array(AbsolutePath).min(1).max(500),
  }),
  z.strictObject({ ...sourceBase, kind: z.literal('link'), url: SourceLinkUrl }),
]);
export type CourseSource = z.infer<typeof CourseSource>;

/** Display colour of a course. The palette itself belongs to the UI. */
export const CourseColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a #rrggbb colour');
export type CourseColor = z.infer<typeof CourseColor>;
