// Courses, sources, sync and materials over IPC (CONTRACT-11, ADR 0017; QUESTIONS п.29, 30).
//
// Rules:
// - The renderer never sends a file system path. It sends a grant id that main issued after the
//   system dialog or a drag and drop.
// - Views for the renderer carry no paths: a folder or file source is named by its `label`, sync
//   items by their course-relative path or their name inside the source.
// - Sync errors and skip reasons are codes, never free text (it could quote a path).
import { z } from 'zod';
import { ManualDeadlineConfig } from './config.js';
import { IsoTimestamp } from './db/rows.js';
import { EntityId } from './ids.js';
import { PlanDeadlineKind } from './learning.js';
import { MaterialKind } from './material.js';
import { CourseId, IsoDate, SafeMaterialPath } from './mcp.js';
import { AbsolutePath } from './provider.js';
import {
  CourseColor,
  CoursePlant,
  MaterialPath,
  MoodleCourseId,
  MoodleCourseTitle,
  SourceFileName,
  SourceId,
  SourceKind,
  SourceLinkUrl,
  toSourceFileName,
} from './source.js';

const CourseTitle = z.string().trim().min(1).max(200);

// ---------------------------------------------------------------------------
// Sync state and report
// ---------------------------------------------------------------------------

export const SOURCE_STATUSES = ['never', 'syncing', 'ok', 'error'] as const;
export const SourceStatus = z.enum(SOURCE_STATUSES);
export type SourceStatus = z.infer<typeof SourceStatus>;

export const SOURCE_ERROR_CODES = ['needs_login', 'not_found', 'unreachable', 'failed'] as const;
export const SourceErrorCode = z.enum(SOURCE_ERROR_CODES);
export type SourceErrorCode = z.infer<typeof SourceErrorCode>;

export const SKIP_REASONS = [
  'unsupported_format',
  'duplicate',
  'unreadable',
  'outside_source',
  'download_failed',
  'unsupported_name',
] as const;
export const SkipReason = z.enum(SKIP_REASONS);
export type SkipReason = z.infer<typeof SkipReason>;

export const SyncedItem = z.strictObject({ path: MaterialPath, kind: MaterialKind });
export type SyncedItem = z.infer<typeof SyncedItem>;

export const SkippedItem = z.strictObject({
  name: SourceFileName.describe('Name relative to the source, never an absolute path.'),
  reason: SkipReason,
});
export type SkippedItem = z.infer<typeof SkippedItem>;

export const MAX_REPORT_ITEMS = 2000;

const reportList = <T extends z.ZodType>(item: T) => z.array(item).max(MAX_REPORT_ITEMS);
const omittedCount = z.int().min(0);

/**
 * What the last finished sync of one source did. Lists are cut to `MAX_REPORT_ITEMS`; `omitted`
 * counts what did not fit. Build it with `capSyncReport`.
 */
export const SyncReport = z.strictObject({
  finishedAt: IsoTimestamp,
  added: reportList(SyncedItem),
  updated: reportList(SyncedItem),
  removed: reportList(SyncedItem),
  skipped: reportList(SkippedItem),
  omitted: z.strictObject({
    added: omittedCount,
    updated: omittedCount,
    removed: omittedCount,
    skipped: omittedCount,
  }),
});
export type SyncReport = z.infer<typeof SyncReport>;

/**
 * A valid report from the full lists of a sync: cuts each list, counts the rest (items with an
 * unusable path too) and makes skipped names safe.
 */
export function capSyncReport(full: Omit<SyncReport, 'omitted'>): SyncReport {
  const cut = <T>(items: readonly T[], valid: (item: T) => boolean) => {
    const list = items.filter(valid).slice(0, MAX_REPORT_ITEMS);
    return { list, omitted: items.length - list.length };
  };
  const synced = (item: SyncedItem): boolean => SyncedItem.safeParse(item).success;
  const added = cut(full.added, synced);
  const updated = cut(full.updated, synced);
  const removed = cut(full.removed, synced);
  const skipped = cut(
    full.skipped.map((item) => ({ ...item, name: toSourceFileName(item.name) })),
    () => true,
  );
  return {
    finishedAt: full.finishedAt,
    added: added.list,
    updated: updated.list,
    removed: removed.list,
    skipped: skipped.list,
    omitted: {
      added: added.omitted,
      updated: updated.omitted,
      removed: removed.omitted,
      skipped: skipped.omitted,
    },
  };
}

export const SourceSyncProgress = z
  .strictObject({
    done: z.int().min(0),
    total: z.int().min(0),
  })
  .refine((p) => p.done <= p.total, 'done must be <= total');
export type SourceSyncProgress = z.infer<typeof SourceSyncProgress>;

const syncStateShape = {
  status: SourceStatus,
  lastSyncedAt: IsoTimestamp.optional(),
  errorCode: SourceErrorCode.optional(),
  report: SyncReport.optional(),
  progress: SourceSyncProgress.optional(),
  downloadedCount: z
    .int()
    .min(0)
    .optional()
    .describe(
      'Only with status "error": files the stopped sync had already put into the library. `report` stays that of the last finished sync.',
    ),
};

/** `downloadedCount` goes with status "error" only. */
const countFits = (s: { status: SourceStatus; downloadedCount?: number | undefined }): boolean =>
  s.downloadedCount === undefined || s.status === 'error';
const countIssue = {
  message: 'downloadedCount goes with status "error" only',
  path: ['downloadedCount'],
};

// ---------------------------------------------------------------------------
// Views for the renderer
// ---------------------------------------------------------------------------

export const SourceView = z
  .strictObject({
    id: SourceId,
    kind: SourceKind,
    label: z
      .string()
      .min(1)
      .max(2048)
      .describe('Folder or file name, link URL or Moodle course id. Never a file system path.'),
    title: MoodleCourseTitle.optional().describe(
      'Name of the Moodle course; show it instead of `label` when it is there.',
    ),
    autosync: z.boolean(),
    ...syncStateShape,
  })
  .refine(
    (s) => (s.kind !== 'folder' && s.kind !== 'files') || !/[/\\]/.test(s.label),
    'label of a folder or file source must be a name, not a path',
  )
  .refine((s) => s.title === undefined || s.kind === 'moodle', {
    message: 'only a Moodle source has a title',
    path: ['title'],
  })
  .refine((s) => (s.status === 'error') === (s.errorCode !== undefined), {
    message: 'errorCode goes with status "error" only',
    path: ['errorCode'],
  })
  .refine(countFits, countIssue);
export type SourceView = z.infer<typeof SourceView>;

export const CourseDeadlineView = z.strictObject({
  id: EntityId,
  title: z.string().trim().min(1).max(200),
  kind: PlanDeadlineKind,
  dueDate: IsoDate,
  source: z.enum(['moodle', 'manual']),
});
export type CourseDeadlineView = z.infer<typeof CourseDeadlineView>;

export const CourseView = z.strictObject({
  id: CourseId,
  title: CourseTitle,
  color: CourseColor.optional(),
  plant: CoursePlant.optional(),
  archived: z.boolean(),
  syllabusPath: SafeMaterialPath.optional(),
  deadlines: z.array(CourseDeadlineView).max(200),
  sources: z.array(SourceView).max(50),
});
export type CourseView = z.infer<typeof CourseView>;

/** Refusals of the course, source and material channels; SHELL-10 sends them as `[code]`. */
export const COURSE_ERROR_CODES = [
  'unknown_course',
  'unknown_source',
  'unknown_material',
  'invalid_grant',
  'course_limit',
  /** `source:sync` of a kind of source the app cannot sync (no adapter). */
  'sync_not_supported',
  /** `course:delete` while a lesson of the course starts or runs. */
  'lesson_active',
] as const;
export const CourseErrorCode = z.enum(COURSE_ERROR_CODES);
export type CourseErrorCode = z.infer<typeof CourseErrorCode>;

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

export const CourseListRequest = z.strictObject({});
export const CourseListResponse = z.strictObject({ courses: z.array(CourseView).max(50) });
export type CourseListResponse = z.infer<typeof CourseListResponse>;

export const CourseResponse = z.strictObject({ course: CourseView });
export type CourseResponse = z.infer<typeof CourseResponse>;

/** After the "name" step (QUESTIONS п.30). Main makes the id. */
export const CourseCreateRequest = z.strictObject({
  title: CourseTitle,
  color: CourseColor.optional(),
  plant: CoursePlant.optional(),
});
export type CourseCreateRequest = z.infer<typeof CourseCreateRequest>;

/** Only the given fields change; `syllabusPath: null` clears it. */
export const CourseUpdateRequest = z.strictObject({
  courseId: CourseId,
  title: CourseTitle.optional(),
  color: CourseColor.optional(),
  plant: CoursePlant.nullable().optional().describe('null: back to the automatic one.'),
  syllabusPath: MaterialPath.nullable().optional(),
  manualDeadlines: z.array(ManualDeadlineConfig).max(100).optional(),
});
export type CourseUpdateRequest = z.infer<typeof CourseUpdateRequest>;

/** Archiving hides the course and keeps its data; `archived: false` brings it back. */
export const CourseArchiveRequest = z.strictObject({ courseId: CourseId, archived: z.boolean() });
export type CourseArchiveRequest = z.infer<typeof CourseArchiveRequest>;

/**
 * Deletes the course and its DB data. `keepFiles` has no default: the app asks whether library
 * files stay or go to trash. Refused with `unknown_course`, or `lesson_active` during its lesson.
 */
export const CourseDeleteRequest = z.strictObject({
  courseId: CourseId,
  keepFiles: z.boolean(),
});
export type CourseDeleteRequest = z.infer<typeof CourseDeleteRequest>;

export const CourseDeleteResponse = z.strictObject({ deleted: z.literal(true) });
export type CourseDeleteResponse = z.infer<typeof CourseDeleteResponse>;

// ---------------------------------------------------------------------------
// Picking files: grants
// ---------------------------------------------------------------------------

export const GrantId = EntityId.describe('One-time id main issued for a picked or dropped path.');
export type GrantId = z.infer<typeof GrantId>;

export const SourceGrant = z.strictObject({
  grantId: GrantId,
  kind: z.enum(['folder', 'files']),
  label: z
    .string()
    .min(1)
    .max(255)
    .refine((label) => !/[/\\]/.test(label), 'label must be a name, not a path'),
});
export type SourceGrant = z.infer<typeof SourceGrant>;

export const SourcePickRequest = z.strictObject({ kind: z.enum(['folder', 'files']) });
/** Empty when the student closed the dialog. */
export const SourcePickResponse = z.strictObject({ grants: z.array(SourceGrant).max(500) });
export type SourcePickResponse = z.infer<typeof SourcePickResponse>;

/**
 * Private channel of drag and drop, preload -> main. Deliberately NOT in `ipcChannels`: it is the
 * only message with paths, and `window.tutor.invoke` cannot reach it. Preload takes `File`
 * objects, reads each path with `webUtils.getPathForFile` (empty for a `File` made by a script)
 * and returns only the grants to the page.
 */
export const DROP_GRANT_CHANNEL = 'source:grant-drop';
export const DropGrantRequest = z.strictObject({ paths: z.array(AbsolutePath).min(1).max(500) });
export type DropGrantRequest = z.infer<typeof DropGrantRequest>;
export const DropGrantResponse = SourcePickResponse;

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export const NewSource = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('moodle'),
    moodleCourseId: MoodleCourseId,
    title: MoodleCourseTitle.optional().describe('`fullName` from `moodle:courses`.'),
  }),
  z.strictObject({ kind: z.literal('folder'), grantId: GrantId }),
  z.strictObject({ kind: z.literal('files'), grantIds: z.array(GrantId).min(1).max(500) }),
  z.strictObject({ kind: z.literal('link'), url: SourceLinkUrl }),
]);
export type NewSource = z.infer<typeof NewSource>;

export const SourceAddRequest = z.strictObject({ courseId: CourseId, source: NewSource });
export type SourceAddRequest = z.infer<typeof SourceAddRequest>;

export const SourceUpdateRequest = z.strictObject({
  courseId: CourseId,
  sourceId: SourceId,
  autosync: z.boolean(),
});
export type SourceUpdateRequest = z.infer<typeof SourceUpdateRequest>;

/** `files` says what happens to the copies already in the library. No default: the app asks. */
export const SourceRemoveRequest = z.strictObject({
  courseId: CourseId,
  sourceId: SourceId,
  files: z.enum(['keep', 'delete']),
});
export type SourceRemoveRequest = z.infer<typeof SourceRemoveRequest>;

/** Without `sourceIds`: all sources of the course. */
export const SourceSyncRequest = z.strictObject({
  courseId: CourseId,
  sourceIds: z.array(SourceId).min(1).max(50).optional(),
});
export type SourceSyncRequest = z.infer<typeof SourceSyncRequest>;

/** The sync is queued; progress comes on `source:state`. */
export const SourceSyncResponse = z.strictObject({ accepted: z.boolean() });

export const SourceStatePayload = z
  .strictObject({ courseId: CourseId, sourceId: SourceId, ...syncStateShape })
  .refine((s) => (s.status === 'error') === (s.errorCode !== undefined), {
    message: 'errorCode goes with status "error" only',
    path: ['errorCode'],
  })
  .refine(countFits, countIssue);
export type SourceStatePayload = z.infer<typeof SourceStatePayload>;

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

export const MaterialEntry = z.strictObject({
  path: MaterialPath,
  kind: MaterialKind.describe('Effective kind: the student choice, else the detected one.'),
  kindChanged: z.boolean().describe('True when the student set the kind.'),
  hidden: z.boolean().describe('Hidden from lists and from material search of the tutor.'),
  sourceIds: z.array(SourceId).max(50),
});
export type MaterialEntry = z.infer<typeof MaterialEntry>;

export const MaterialListRequest = z.strictObject({ courseId: CourseId });
export const MaterialListResponse = z.strictObject({
  materials: z.array(MaterialEntry).max(10_000),
});
export type MaterialListResponse = z.infer<typeof MaterialListResponse>;

/** `kind: null` returns to the detected kind. */
export const MaterialUpdateRequest = z.strictObject({
  courseId: CourseId,
  path: MaterialPath,
  kind: MaterialKind.nullable().optional(),
  hidden: z.boolean().optional(),
});
export type MaterialUpdateRequest = z.infer<typeof MaterialUpdateRequest>;

export const MaterialResponse = z.strictObject({ material: MaterialEntry });
