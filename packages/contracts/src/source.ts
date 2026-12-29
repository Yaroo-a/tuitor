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

// Not allowed in Windows file names, so not in library paths.
// eslint-disable-next-line no-control-regex
const UNPORTABLE_RE = /[<>:"|?*\u0001-\u001f]/g;
const DRIVE_OR_URL_RE = /^([A-Za-z]:(?=$|[/\\])|[A-Za-z][A-Za-z0-9+.-]*:\/\/)/;

function canonical(path: string): string {
  return path
    .split(/[/\\]/)
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
    .normalize('NFC')
    .replace(UNPORTABLE_RE, '_');
}

/**
 * The one spelling of a course-relative path: `/` separators (backslashes too), no `.` or empty
 * segments, Unicode NFC, characters Windows forbids in names replaced by `_` (so
 * `Lecture: demand.pdf` becomes `Lecture_ demand.pdf`). `./a.pdf`, `a//b.pdf`, `a\b.pdf` and the
 * NFD spelling of a name do not make second materials. Returns `null` for absolute paths, drives,
 * URLs, `..`, NUL and empty or over-long results. Every producer of `materials.rel_path` must pass
 * paths through this function.
 */
export function toMaterialPath(raw: string): string | null {
  if (/^[/\\]/.test(raw) || DRIVE_OR_URL_RE.test(raw) || raw.includes('\0')) return null;
  const path = canonical(raw);
  return SafeMaterialPath.safeParse(path).success ? path : null;
}

/** A course-relative path already in the canonical spelling of `toMaterialPath`. */
export const MaterialPath = SafeMaterialPath.refine(
  (path) => path === canonical(path),
  'expected a normalized material path (see toMaterialPath)',
);
export type MaterialPath = z.infer<typeof MaterialPath>;

const MAX_NAME_CHARS = 260;

/**
 * A file name as it is inside its source, for reports: any characters, but never an absolute path,
 * a drive, `..` or NUL.
 */
export const SourceFileName = z
  .string()
  .min(1)
  .max(MAX_NAME_CHARS)
  .refine(
    (name) =>
      !/^([/\\]|[A-Za-z]:[/\\])/.test(name) &&
      !name.split(/[/\\]/).includes('..') &&
      !name.includes('\0'),
    'expected a name relative to the source',
  );
export type SourceFileName = z.infer<typeof SourceFileName>;

/** Makes any name a valid `SourceFileName`, so that one odd file cannot break a report. */
export function toSourceFileName(raw: string): string {
  const name = raw
    .replaceAll('\0', '')
    .split(/[/\\]/)
    .filter((segment) => segment !== '' && segment !== '..')
    .join('/')
    // After the join: `/C:/x` starts with a drive only now.
    .replace(/^([A-Za-z]):(?=\/)/, '$1_')
    .slice(0, MAX_NAME_CHARS);
  return name === '' ? '_' : name;
}

// ---------------------------------------------------------------------------
// One library path per material
// ---------------------------------------------------------------------------

/** A file of the course library and the source files linked to it. */
export interface LibraryFile {
  readonly path: string;
  readonly sha256: string;
  readonly links: readonly { readonly sourceId: string; readonly externalKey: string }[];
}

/**
 * Library path for one file of a source. A source file is identified by (source id, name inside
 * the source), never by the library path alone:
 * 1. content already in the library keeps its path (same content is one material);
 * 2. a new version of a file that only this source file is linked to replaces it in place;
 * 3. otherwise the wanted path, or `name~<hash>.ext` if another file has it. Paths are compared
 *    ignoring case, as on Windows and macOS.
 */
export function placeMaterial(
  incoming: { sourceId: string; externalKey: string; wanted: string; sha256: string },
  library: readonly LibraryFile[],
): string {
  const same = library.find((file) => file.sha256 === incoming.sha256);
  if (same) return same.path;
  const own = library.find((file) =>
    file.links.some(
      (l) => l.sourceId === incoming.sourceId && l.externalKey === incoming.externalKey,
    ),
  );
  if (own && own.links.length === 1) return own.path;

  const taken = new Set(library.map((file) => file.path.toLowerCase()));
  const { wanted, sha256 } = incoming;
  if (!taken.has(wanted.toLowerCase())) return wanted;
  const dot = wanted.lastIndexOf('.');
  const cut = dot > wanted.lastIndexOf('/') + 1 ? dot : wanted.length;
  const extension = wanted.slice(cut);
  const withSuffix = (suffix: string): string =>
    wanted.slice(0, Math.min(cut, MAX_NAME_CHARS - suffix.length - extension.length)) +
    suffix +
    extension;
  let path = withSuffix(`~${sha256.slice(0, 8)}`);
  for (let n = 2; taken.has(path.toLowerCase()); n++) {
    path = withSuffix(`~${sha256.slice(0, 8)}-${n}`);
  }
  return path;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export const SOURCE_KINDS = ['moodle', 'folder', 'files', 'link'] as const;
export const SourceKind = z.enum(SOURCE_KINDS);
export type SourceKind = z.infer<typeof SourceKind>;

export const SourceId = EntityId.describe('Id of a course source, unique within its course.');
export type SourceId = z.infer<typeof SourceId>;

/**
 * Link added by the student: http or https, never with a login or password inside. Parsing gives
 * the normalized URL (what a browser would open), and the credential check runs on that form.
 */
export const SourceLinkUrl = z
  .url({ protocol: /^https?$/, normalize: true })
  .max(2048)
  // A normalized URL has "@" before the path only when it carries userinfo.
  .refine((url) => !/^https?:\/\/[^/?#]*@/.test(url), 'link must not embed credentials');
export type SourceLinkUrl = z.infer<typeof SourceLinkUrl>;

const sourceBase = {
  id: SourceId,
  autosync: z
    .boolean()
    .default(false)
    .describe('Sync when the app starts (QUESTIONS п.29). Off by default; never calls the model.'),
};

export const MoodleCourseId = z.string().trim().min(1).max(128);
/** Name of a course in Moodle: text of the site, so a label only. */
export const MoodleCourseTitle = z.string().trim().min(1).max(500);

/** One stored source of a course. Folder and file paths come only from main's pick or drop. */
export const CourseSource = z.discriminatedUnion('kind', [
  z.strictObject({
    ...sourceBase,
    kind: z.literal('moodle'),
    moodleCourseId: MoodleCourseId,
    title: MoodleCourseTitle.optional().describe('Absent in sources added before CONTRACT-14.'),
  }),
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

/** Plants that stand for courses (QUESTIONS п.35); the drawings belong to the UI. */
export const COURSE_PLANTS = [
  'apple',
  'pine',
  'sunflower',
  'daisy',
  'tulip',
  'lavender',
  'cactus',
  'fern',
  'wheat',
  'berry',
  'mushroom',
  'ginkgo',
] as const;
export const CoursePlant = z
  .enum(COURSE_PLANTS)
  .describe('Plant the student chose. Absent: the UI gives one by itself.');
export type CoursePlant = z.infer<typeof CoursePlant>;
