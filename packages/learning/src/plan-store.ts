// Loading, syncing to SQLite, and atomically updating `<library>/<course>/plan.json` (PLAN-01).
// Error messages never contain absolute paths. Upserts always use `ON CONFLICT DO UPDATE`.
import { isDeepStrictEqual } from 'node:util';
import {
  CoursePlanFile,
  type PlanDeadlineKind,
  type PlanDeadlineLink,
  type PlanDeadlineSource,
  type PlanLesson,
  type PlanTopic,
} from '@tutor/contracts';
import {
  mapZodIssues,
  readFileBounded,
  readFileBoundedSync,
  removeFileSync,
  resolveMaxBytes,
  safeFileLabel,
  writeFileAtomicBytesSync,
  writeFileExclusiveAtomicBytesSync,
} from './file-io.internal.js';
import { PlanError, type PlanNormalization } from './plan-types.js';
import type { SqlValue } from './sync.js';
import { formatValidationIssues } from './types.js';

/** Default maximum allowed size for `plan.json` (5 MiB). */
export const DEFAULT_MAX_PLAN_FILE_BYTES = 5 * 1024 * 1024;

/** Structural slice of a prepared statement used by `syncPlan` and `applyPlanOperation`. */
export interface PlanStatement {
  run(...params: SqlValue[]): { changes: number | bigint };
  get(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
}

/**
 * Transaction function returned by `PlanDb.transaction`.
 * Uses `.immediate()` when provided (as on `better-sqlite3`), otherwise calls the function directly.
 */
export interface PlanTransaction<TResult> {
  (): TResult;
  immediate?: (() => TResult) | undefined;
}

/**
 * Structural slice of a synchronous SQLite database (compatible with `better-sqlite3` `Db`
 * from `@tutor/storage`). Callers must open the database with `PRAGMA foreign_keys = ON`.
 */
export interface PlanDb {
  prepare(sql: string): PlanStatement;
  transaction<TResult>(fn: () => TResult): PlanTransaction<TResult>;
}

export interface LoadPlanOptions {
  /** Expected course id; when provided and different, loading fails with `course_mismatch`. */
  readonly courseId?: string | undefined;
  /** Maximum file size in bytes. Defaults to `DEFAULT_MAX_PLAN_FILE_BYTES` (5 MiB). */
  readonly maxBytes?: number | undefined;
}

export type LoadPlanResult =
  | {
      readonly ok: true;
      readonly plan: CoursePlanFile;
      readonly normalizations: readonly PlanNormalization[];
    }
  | {
      readonly ok: false;
      readonly error: PlanError;
    };

export interface SyncPlanOptions {
  /** Timestamp for `created_at` / `updated_at` / `last_synced_at`. Defaults to `new Date()`. */
  readonly now?: Date | undefined;
  /** Optional relative path stored in `course_plan.plan_rel_path`. */
  readonly planRelPath?: string | undefined;
  /** Optional expected course id guard; throws `course_mismatch` when different. */
  readonly expectedCourseId?: string | undefined;
}

/** Outcome of syncing a `CoursePlanFile` into SQLite for one course. */
export interface PlanSyncReport {
  readonly deadlinesAdded: readonly string[];
  readonly deadlinesUpdated: readonly string[];
  readonly deadlinesRemoved: readonly string[];
  readonly deadlinesPreserved: readonly string[];
  readonly deadlinesOutdated: readonly string[];
  readonly itemsAdded: readonly string[];
  readonly itemsUpdated: readonly string[];
  readonly itemsRemoved: readonly string[];
  readonly unchanged: boolean;
}

export interface ApplyPlanOperationOptions {
  readonly db: PlanDb;
  readonly path: string;
  readonly courseId: string;
  readonly operation: (plan: CoursePlanFile) => CoursePlanFile;
  readonly maxBytes?: number | undefined;
  readonly now?: Date | undefined;
  readonly planRelPath?: string | undefined;
}

export interface ApplyPlanOperationResult {
  readonly plan: CoursePlanFile;
  readonly changed: boolean;
  readonly normalizations: readonly PlanNormalization[];
  readonly report: PlanSyncReport;
}

export interface SavePlanOptions {
  readonly db: PlanDb;
  readonly path: string;
  readonly courseId: string;
  readonly plan: CoursePlanFile;
  /**
   * Expected current file version on disk:
   * - `null` when creating a new `plan.json` (fails with `conflict` if a file already exists).
   * - `number` when replacing an existing file (fails with `conflict` if missing or different).
   */
  readonly expectedVersion: number | null;
  readonly maxBytes?: number | undefined;
  readonly now?: Date | undefined;
  readonly planRelPath?: string | undefined;
}

export interface SavePlanResult {
  readonly plan: CoursePlanFile;
  readonly created: boolean;
  readonly changed: boolean;
  readonly normalizations: readonly PlanNormalization[];
  readonly report: PlanSyncReport;
}

interface ExistingCoursePlanRow {
  readonly version: number;
  readonly planRelPath: string | null;
}

interface ExistingDeadlineRow {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly source: string;
  readonly dueAt: string;
}

interface ExistingPlanItemRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly title: string;
  readonly position: number;
  readonly status: string;
  readonly locked: number;
  readonly deadlineId: string | null;
  readonly conceptIdsJson: string;
  readonly materialRefsJson: string;
}

interface DesiredDeadline {
  readonly id: string;
  readonly title: string;
  readonly kind: PlanDeadlineKind;
  readonly source: PlanDeadlineSource;
  readonly dueAt: string;
}

interface DesiredPlanItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: 'topic' | 'lesson';
  readonly title: string;
  readonly position: number;
  readonly status: 'pending' | 'done' | 'skipped';
  readonly locked: number;
  readonly deadlineId: string | null;
  readonly conceptIds: readonly string[];
  readonly conceptIdsJson: string;
  readonly materialRefs: readonly string[];
  readonly materialRefsJson: string;
}

const SELECT_COURSE_PLAN_SQL = `
  SELECT version, plan_rel_path
  FROM course_plan
  WHERE course_id = ?
`;

const SELECT_DEADLINES_SQL = `
  SELECT id, title, kind, source, due_at
  FROM deadlines
  WHERE course_id = ?
  ORDER BY id
`;

const SELECT_PLAN_ITEMS_SQL = `
  SELECT id, parent_id, kind, title, position, status, locked, deadline_id, concept_ids_json, material_refs_json
  FROM plan_items
  WHERE course_id = ?
  ORDER BY id
`;

const SELECT_DEADLINE_OWNER_SQL = `
  SELECT course_id
  FROM deadlines
  WHERE id = ?
`;

const SELECT_PLAN_ITEM_OWNER_SQL = `
  SELECT course_id
  FROM plan_items
  WHERE id = ?
`;

const UPSERT_COURSE_PLAN_SQL = `
  INSERT INTO course_plan (course_id, version, plan_rel_path, last_synced_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (course_id) DO UPDATE SET
    version = excluded.version,
    plan_rel_path = excluded.plan_rel_path,
    last_synced_at = excluded.last_synced_at,
    updated_at = excluded.updated_at
`;

// Preserves existing `external_id`, `notes`, and `created_at` on update.
// Never overwrites Moodle-owned rows (defense in depth alongside the JS check).
const UPSERT_DEADLINE_SQL = `
  INSERT INTO deadlines (id, course_id, title, kind, source, due_at, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET
    title = excluded.title,
    kind = excluded.kind,
    source = excluded.source,
    due_at = excluded.due_at,
    updated_at = excluded.updated_at
  WHERE deadlines.source = 'manual'
`;

const DELETE_DEADLINE_SQL = `
  DELETE FROM deadlines
  WHERE course_id = ? AND id = ? AND source = 'manual'
`;

// Preserves existing `notes` and `created_at` on update.
const UPSERT_PLAN_ITEM_SQL = `
  INSERT INTO plan_items (
    id, course_id, parent_id, kind, title, position, status, locked, deadline_id,
    concept_ids_json, material_refs_json, created_at, updated_at
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET
    course_id = excluded.course_id,
    parent_id = excluded.parent_id,
    kind = excluded.kind,
    title = excluded.title,
    position = excluded.position,
    status = excluded.status,
    locked = excluded.locked,
    deadline_id = excluded.deadline_id,
    concept_ids_json = excluded.concept_ids_json,
    material_refs_json = excluded.material_refs_json,
    updated_at = excluded.updated_at
`;

const DELETE_PLAN_ITEM_SQL = `
  DELETE FROM plan_items
  WHERE course_id = ? AND id = ?
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw new Error(`Expected string column "${key}" while syncing plan.`);
  }
  return value;
}

function readNumber(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== 'number') {
    throw new Error(`Expected numeric column "${key}" while syncing plan.`);
  }
  return value;
}

function readNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Expected nullable string column "${key}" while syncing plan.`);
  }
  return value;
}

function parseCoursePlanRow(raw: unknown): ExistingCoursePlanRow {
  if (!isRecord(raw)) {
    throw new Error('Expected course_plan row object while syncing plan.');
  }
  return {
    version: readNumber(raw, 'version'),
    planRelPath: readNullableString(raw, 'plan_rel_path'),
  };
}

function parseDeadlineRow(raw: unknown): ExistingDeadlineRow {
  if (!isRecord(raw)) {
    throw new Error('Expected deadlines row object while syncing plan.');
  }
  return {
    id: readString(raw, 'id'),
    title: readString(raw, 'title'),
    kind: readString(raw, 'kind'),
    source: readString(raw, 'source'),
    dueAt: readString(raw, 'due_at'),
  };
}

function parsePlanItemRow(raw: unknown): ExistingPlanItemRow {
  if (!isRecord(raw)) {
    throw new Error('Expected plan_items row object while syncing plan.');
  }
  return {
    id: readString(raw, 'id'),
    parentId: readNullableString(raw, 'parent_id'),
    kind: readString(raw, 'kind'),
    title: readString(raw, 'title'),
    position: readNumber(raw, 'position'),
    status: readString(raw, 'status'),
    locked: readNumber(raw, 'locked'),
    deadlineId: readNullableString(raw, 'deadline_id'),
    conceptIdsJson: readString(raw, 'concept_ids_json'),
    materialRefsJson: readString(raw, 'material_refs_json'),
  };
}

function jsonArrayEquals(existingJson: string, expected: readonly string[]): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existingJson);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed)) {
    return false;
  }
  const items: readonly unknown[] = parsed;
  if (items.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (items[i] !== expected[i]) return false;
  }
  return true;
}

function sortIds(ids: string[]): readonly string[] {
  return ids.sort();
}

function sortByOrder<T extends { readonly order: number }>(items: readonly T[]): readonly T[] {
  return [...items].sort((a, b) => a.order - b.order);
}

function topicScalarFieldsEqual(a: PlanTopic, b: PlanTopic): boolean {
  return isDeepStrictEqual({ ...a, lessons: [] }, { ...b, lessons: [] });
}

function planContentEquals(a: CoursePlanFile, b: CoursePlanFile): boolean {
  return isDeepStrictEqual({ ...a, version: 0 }, { ...b, version: 0 });
}

interface IndexedNextTopic {
  readonly topic: PlanTopic;
  readonly slotIndex: number;
}

interface IndexedNextLesson {
  readonly topicId: string;
  readonly lesson: PlanLesson;
  readonly slotIndex: number;
}

function assertLockedLessonUnchanged(
  prevTopicId: string,
  prevLesson: PlanLesson,
  prevSlotIndex: number,
  nextLessonById: Map<string, IndexedNextLesson>,
): void {
  const nextEntry = nextLessonById.get(prevLesson.id);
  if (nextEntry === undefined) {
    throw new PlanError(
      'locked_item',
      `Locked lesson "${prevLesson.id}" is missing from the updated plan.`,
      { itemId: prevLesson.id },
    );
  }
  if (nextEntry.topicId !== prevTopicId) {
    throw new PlanError(
      'locked_item',
      `Locked lesson "${prevLesson.id}" cannot move from topic "${prevTopicId}" to topic "${nextEntry.topicId}".`,
      { itemId: prevLesson.id },
    );
  }
  if (nextEntry.slotIndex !== prevSlotIndex || nextEntry.lesson.order !== prevLesson.order) {
    throw new PlanError('locked_item', `Locked lesson "${prevLesson.id}" cannot change position.`, {
      itemId: prevLesson.id,
    });
  }
  if (!isDeepStrictEqual(prevLesson, nextEntry.lesson)) {
    throw new PlanError('locked_item', `Locked lesson "${prevLesson.id}" cannot be modified.`, {
      itemId: prevLesson.id,
    });
  }
}

/**
 * Ensures every topic and lesson that is locked in `previous` remains intact in `next`
 * (consistent with `plan-ops.ts` fixed-slot rules and locked-topic lesson immutability),
 * and ensures `version` does not decrease and increases whenever content changes.
 * Error messages contain only ids (no file paths or titles).
 */
function assertLockedItemsAndVersion(previous: CoursePlanFile, next: CoursePlanFile): void {
  const prevTopicsSorted = sortByOrder(previous.topics);
  const nextTopicsSorted = sortByOrder(next.topics);

  const nextTopicById = new Map<string, IndexedNextTopic>();
  const nextLessonById = new Map<string, IndexedNextLesson>();

  for (let ti = 0; ti < nextTopicsSorted.length; ti++) {
    const topic = nextTopicsSorted[ti];
    if (topic === undefined) continue;
    nextTopicById.set(topic.id, { topic, slotIndex: ti });

    const lessonsSorted = sortByOrder(topic.lessons);
    for (let li = 0; li < lessonsSorted.length; li++) {
      const lesson = lessonsSorted[li];
      if (lesson === undefined) continue;
      nextLessonById.set(lesson.id, { topicId: topic.id, lesson, slotIndex: li });
    }
  }

  for (let ti = 0; ti < prevTopicsSorted.length; ti++) {
    const prevTopic = prevTopicsSorted[ti];
    if (prevTopic === undefined) continue;
    const prevLessonsSorted = sortByOrder(prevTopic.lessons);

    if (prevTopic.locked) {
      const nextEntry = nextTopicById.get(prevTopic.id);
      if (nextEntry === undefined) {
        throw new PlanError(
          'locked_item',
          `Locked topic "${prevTopic.id}" is missing from the updated plan.`,
          { itemId: prevTopic.id },
        );
      }
      if (nextEntry.slotIndex !== ti || nextEntry.topic.order !== prevTopic.order) {
        throw new PlanError(
          'locked_item',
          `Locked topic "${prevTopic.id}" cannot change position.`,
          { itemId: prevTopic.id },
        );
      }
      if (!topicScalarFieldsEqual(prevTopic, nextEntry.topic)) {
        throw new PlanError('locked_item', `Locked topic "${prevTopic.id}" cannot be modified.`, {
          itemId: prevTopic.id,
        });
      }

      // Check locked lessons inside this locked topic first for specific itemId reporting.
      for (let li = 0; li < prevLessonsSorted.length; li++) {
        const prevLesson = prevLessonsSorted[li];
        if (prevLesson === undefined || !prevLesson.locked) continue;
        assertLockedLessonUnchanged(prevTopic.id, prevLesson, li, nextLessonById);
      }

      // `plan-ops.ts` forbids modifying, reordering, adding, or removing any lesson inside a
      // locked topic (even unlocked ones), so the full sorted lesson list must stay identical.
      const nextLessonsSorted = sortByOrder(nextEntry.topic.lessons);
      if (nextLessonsSorted.length !== prevLessonsSorted.length) {
        throw new PlanError(
          'locked_item',
          `Locked topic "${prevTopic.id}" cannot have its lessons modified.`,
          { itemId: prevTopic.id },
        );
      }
      for (let li = 0; li < prevLessonsSorted.length; li++) {
        const prevLesson = prevLessonsSorted[li];
        const nextLesson = nextLessonsSorted[li];
        if (
          prevLesson === undefined ||
          nextLesson === undefined ||
          !isDeepStrictEqual(prevLesson, nextLesson)
        ) {
          throw new PlanError(
            'locked_item',
            `Locked topic "${prevTopic.id}" cannot have its lessons modified.`,
            { itemId: prevTopic.id },
          );
        }
      }
      continue;
    }

    for (let li = 0; li < prevLessonsSorted.length; li++) {
      const prevLesson = prevLessonsSorted[li];
      if (prevLesson === undefined || !prevLesson.locked) continue;
      assertLockedLessonUnchanged(prevTopic.id, prevLesson, li, nextLessonById);
    }
  }

  if (next.version < previous.version) {
    throw new PlanError(
      'conflict',
      `Plan version ${String(next.version)} cannot be lower than ${String(previous.version)}.`,
    );
  }
  if (next.version === previous.version && !planContentEquals(previous, next)) {
    throw new PlanError(
      'conflict',
      `Plan version ${String(next.version)} must be incremented when plan content changes.`,
    );
  }
}

function isMoodleDeadlineOutdated(existing: ExistingDeadlineRow, link: PlanDeadlineLink): boolean {
  return (
    existing.title !== link.title ||
    existing.kind !== link.kind ||
    existing.source !== link.source ||
    existing.dueAt.slice(0, 10) !== link.dueDate
  );
}

function readDeadlineReport(db: PlanDb, plan: CoursePlanFile): PlanSyncReport {
  const existingDeadlines = new Map<string, ExistingDeadlineRow>();
  for (const raw of db.prepare(SELECT_DEADLINES_SQL).all(plan.courseId)) {
    const row = parseDeadlineRow(raw);
    existingDeadlines.set(row.id, row);
  }

  const desiredDeadlineIds = new Set<string>();
  const deadlinesOutdated: string[] = [];
  for (const link of plan.deadlines) {
    desiredDeadlineIds.add(link.id);
    const existing = existingDeadlines.get(link.id);
    if (
      existing !== undefined &&
      existing.source === 'moodle' &&
      isMoodleDeadlineOutdated(existing, link)
    ) {
      deadlinesOutdated.push(link.id);
    }
  }

  const deadlinesPreserved: string[] = [];
  for (const [id, existing] of existingDeadlines) {
    if (!desiredDeadlineIds.has(id) && existing.source === 'moodle') {
      deadlinesPreserved.push(id);
    }
  }

  return {
    deadlinesAdded: [],
    deadlinesUpdated: [],
    deadlinesRemoved: [],
    deadlinesPreserved: sortIds(deadlinesPreserved),
    deadlinesOutdated: sortIds(deadlinesOutdated),
    itemsAdded: [],
    itemsUpdated: [],
    itemsRemoved: [],
    unchanged: true,
  };
}

function runImmediate<TResult>(db: PlanDb, fn: () => TResult): TResult {
  const tx = db.transaction(fn);
  return tx.immediate !== undefined ? tx.immediate() : tx();
}

function normalizeDoneLocked(plan: CoursePlanFile): {
  readonly plan: CoursePlanFile;
  readonly normalizations: readonly PlanNormalization[];
} {
  const normalizations: PlanNormalization[] = [];
  let topicsChanged = false;

  const nextTopics = plan.topics.map((topic) => {
    let lessonsChanged = false;
    const nextLessons = topic.lessons.map((lesson) => {
      if (lesson.status === 'done' && !lesson.locked) {
        lessonsChanged = true;
        normalizations.push({
          kind: 'locked_done_item',
          itemKind: 'lesson',
          itemId: lesson.id,
        });
        return { ...lesson, locked: true };
      }
      return lesson;
    });

    const lockTopic = topic.status === 'done' && !topic.locked;
    if (lockTopic) {
      normalizations.push({
        kind: 'locked_done_item',
        itemKind: 'topic',
        itemId: topic.id,
      });
    }

    if (lockTopic || lessonsChanged) {
      topicsChanged = true;
      return {
        ...topic,
        locked: lockTopic ? true : topic.locked,
        lessons: lessonsChanged ? nextLessons : topic.lessons,
      };
    }
    return topic;
  });

  if (!topicsChanged) {
    return { plan, normalizations: [] };
  }
  return {
    plan: { ...plan, topics: nextTopics },
    normalizations,
  };
}

function validatePlan(
  raw: unknown,
  label: string,
  expectedCourseId?: string,
): {
  readonly plan: CoursePlanFile;
  readonly normalizations: readonly PlanNormalization[];
} {
  const parsed = CoursePlanFile.safeParse(raw);
  if (!parsed.success) {
    const issues = mapZodIssues(parsed.error.issues);
    throw new PlanError(
      'invalid_schema',
      `Plan file "${label}" failed validation: ${formatValidationIssues(issues)}`,
      { issues },
    );
  }
  const file = parsed.data;
  if (expectedCourseId !== undefined && file.courseId !== expectedCourseId) {
    throw new PlanError(
      'course_mismatch',
      `Plan file "${label}" belongs to course "${file.courseId}", expected "${expectedCourseId}".`,
      {
        expectedCourseId,
        actualCourseId: file.courseId,
      },
    );
  }
  return normalizeDoneLocked(file);
}

type InternalLoadResult =
  | {
      readonly ok: true;
      readonly plan: CoursePlanFile;
      readonly normalizations: readonly PlanNormalization[];
      readonly rawBytes: Buffer;
    }
  | {
      readonly ok: false;
      readonly error: PlanError;
    };

async function loadPlanWithRawBytes(
  filePath: string,
  options: LoadPlanOptions,
): Promise<InternalLoadResult> {
  const label = safeFileLabel(filePath, 'plan.json');
  const maxBytes = resolveMaxBytes(options.maxBytes, DEFAULT_MAX_PLAN_FILE_BYTES);

  const readResult = await readFileBounded(filePath, maxBytes);
  if (!readResult.ok) {
    if (readResult.reason === 'not_found') {
      return {
        ok: false,
        error: new PlanError('not_found', `Plan file "${label}" does not exist.`),
      };
    }
    if (readResult.reason === 'not_file') {
      return {
        ok: false,
        error: new PlanError('read_failed', `Plan file "${label}" is not a file.`),
      };
    }
    if (readResult.reason === 'too_large') {
      return {
        ok: false,
        error: new PlanError(
          'too_large',
          `Plan file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
        ),
      };
    }
    return {
      ok: false,
      error: new PlanError(
        'read_failed',
        readResult.code !== undefined
          ? `Cannot read plan file "${label}" (${readResult.code}).`
          : `Cannot read plan file "${label}".`,
      ),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readResult.bytes.toString('utf8'));
  } catch {
    return {
      ok: false,
      error: new PlanError('invalid_json', `Plan file "${label}" is not valid JSON.`),
    };
  }

  try {
    const { plan, normalizations } = validatePlan(parsed, label, options.courseId);
    return { ok: true, plan, normalizations, rawBytes: readResult.bytes };
  } catch (cause) {
    if (cause instanceof PlanError) {
      return { ok: false, error: cause };
    }
    throw cause;
  }
}

/**
 * Loads, size-limits, parses, validates, and normalizes `plan.json` from `filePath`.
 * Any item with `status === 'done'` and `locked === false` is normalized to `locked: true`
 * and reported in `normalizations`. Error messages never include absolute paths.
 */
export async function loadPlan(
  filePath: string,
  options: LoadPlanOptions = {},
): Promise<LoadPlanResult> {
  const loaded = await loadPlanWithRawBytes(filePath, options);
  if (!loaded.ok) {
    return loaded;
  }
  return {
    ok: true,
    plan: loaded.plan,
    normalizations: loaded.normalizations,
  };
}

function assertNoGlobalIdConflicts(db: PlanDb, plan: CoursePlanFile): void {
  const assertOwnedByCourse = (
    stmt: PlanStatement,
    id: string,
    table: 'deadlines' | 'plan_items',
    label: string,
  ): void => {
    const row = stmt.get(id);
    if (row === undefined) return;
    if (!isRecord(row)) {
      throw new Error(`Expected ${table} owner row object while syncing plan.`);
    }
    const ownerCourseId = readString(row, 'course_id');
    if (ownerCourseId !== plan.courseId) {
      throw new PlanError('id_conflict', `${label} id "${id}" already belongs to another course.`, {
        conflictingId: id,
        table,
        expectedCourseId: plan.courseId,
        actualCourseId: ownerCourseId,
      });
    }
  };

  const checkDeadlineOwner = db.prepare(SELECT_DEADLINE_OWNER_SQL);
  for (const deadline of plan.deadlines) {
    assertOwnedByCourse(checkDeadlineOwner, deadline.id, 'deadlines', 'Deadline');
  }

  const checkItemOwner = db.prepare(SELECT_PLAN_ITEM_OWNER_SQL);
  for (const topic of plan.topics) {
    assertOwnedByCourse(checkItemOwner, topic.id, 'plan_items', 'Plan item');
    for (const lesson of topic.lessons) {
      assertOwnedByCourse(checkItemOwner, lesson.id, 'plan_items', 'Plan item');
    }
  }
}

function syncPlanInTransaction(
  db: PlanDb,
  plan: CoursePlanFile,
  options: SyncPlanOptions,
): PlanSyncReport {
  const courseId = plan.courseId;
  const ts = (options.now ?? new Date()).toISOString();

  // Check global PK ownership before reading diffs or performing any writes.
  assertNoGlobalIdConflicts(db, plan);

  const rawCoursePlan = db.prepare(SELECT_COURSE_PLAN_SQL).get(courseId);
  const existingCoursePlan =
    rawCoursePlan !== undefined ? parseCoursePlanRow(rawCoursePlan) : undefined;

  const existingDeadlines = new Map<string, ExistingDeadlineRow>();
  for (const raw of db.prepare(SELECT_DEADLINES_SQL).all(courseId)) {
    const row = parseDeadlineRow(raw);
    existingDeadlines.set(row.id, row);
  }

  const existingItems = new Map<string, ExistingPlanItemRow>();
  for (const raw of db.prepare(SELECT_PLAN_ITEMS_SQL).all(courseId)) {
    const row = parsePlanItemRow(raw);
    existingItems.set(row.id, row);
  }

  const desiredDeadlineIds = new Set<string>();
  const deadlinesToUpsert: DesiredDeadline[] = [];
  const deadlinesAdded: string[] = [];
  const deadlinesUpdated: string[] = [];
  const deadlinesOutdated: string[] = [];

  const toDesiredDeadline = (
    link: CoursePlanFile['deadlines'][number],
    dueAt: string,
  ): DesiredDeadline => ({
    id: link.id,
    title: link.title,
    kind: link.kind,
    source: link.source,
    dueAt,
  });

  for (const link of plan.deadlines) {
    desiredDeadlineIds.add(link.id);
    const existing = existingDeadlines.get(link.id);

    if (existing === undefined) {
      deadlinesToUpsert.push(toDesiredDeadline(link, `${link.dueDate}T23:59:59.000Z`));
      deadlinesAdded.push(link.id);
      continue;
    }

    if (existing.source === 'moodle') {
      // Moodle takes priority over plan.json; never modify existing Moodle rows.
      if (isMoodleDeadlineOutdated(existing, link)) {
        deadlinesOutdated.push(link.id);
      }
      continue;
    }

    const dueAt =
      existing.dueAt.slice(0, 10) === link.dueDate
        ? existing.dueAt
        : `${link.dueDate}T23:59:59.000Z`;

    if (
      existing.title !== link.title ||
      existing.kind !== link.kind ||
      existing.source !== link.source ||
      existing.dueAt !== dueAt
    ) {
      deadlinesToUpsert.push(toDesiredDeadline(link, dueAt));
      deadlinesUpdated.push(link.id);
    }
  }

  const deadlinesRemoved: string[] = [];
  const deadlinesPreserved: string[] = [];
  for (const [id, existing] of existingDeadlines) {
    if (desiredDeadlineIds.has(id)) continue;
    if (existing.source === 'moodle') {
      deadlinesPreserved.push(id);
    } else {
      deadlinesRemoved.push(id);
    }
  }

  const desiredItemsById = new Map<string, DesiredPlanItem>();
  const topicsToUpsert: DesiredPlanItem[] = [];
  const lessonsToUpsert: DesiredPlanItem[] = [];
  const itemsAdded: string[] = [];
  const itemsUpdated: string[] = [];

  const classifyItem = (item: DesiredPlanItem, targetList: DesiredPlanItem[]): void => {
    desiredItemsById.set(item.id, item);
    const existing = existingItems.get(item.id);
    if (existing === undefined) {
      targetList.push(item);
      itemsAdded.push(item.id);
    } else if (
      existing.parentId !== item.parentId ||
      existing.kind !== item.kind ||
      existing.title !== item.title ||
      existing.position !== item.position ||
      existing.status !== item.status ||
      existing.locked !== item.locked ||
      existing.deadlineId !== item.deadlineId ||
      !jsonArrayEquals(existing.conceptIdsJson, item.conceptIds) ||
      !jsonArrayEquals(existing.materialRefsJson, item.materialRefs)
    ) {
      targetList.push(item);
      itemsUpdated.push(item.id);
    }
  };

  for (const topic of plan.topics) {
    classifyItem(
      {
        id: topic.id,
        parentId: null,
        kind: 'topic',
        title: topic.title,
        position: topic.order,
        status: topic.status,
        locked: topic.locked ? 1 : 0,
        deadlineId: topic.deadlineId ?? null,
        conceptIds: topic.conceptIds,
        conceptIdsJson: JSON.stringify(topic.conceptIds),
        materialRefs: [],
        materialRefsJson: '[]',
      },
      topicsToUpsert,
    );

    for (const lesson of topic.lessons) {
      const materialRefs = lesson.materialRefs ?? [];
      classifyItem(
        {
          id: lesson.id,
          parentId: topic.id,
          kind: 'lesson',
          title: lesson.title,
          position: lesson.order,
          status: lesson.status,
          locked: lesson.locked ? 1 : 0,
          deadlineId: lesson.deadlineId ?? null,
          conceptIds: lesson.conceptIds,
          conceptIdsJson: JSON.stringify(lesson.conceptIds),
          materialRefs,
          materialRefsJson: JSON.stringify(materialRefs),
        },
        lessonsToUpsert,
      );
    }
  }

  // Protect locked DB rows before computing removals or performing any writes.
  for (const [id, existing] of existingItems) {
    if (existing.locked !== 1) continue;
    const itemKind = existing.kind === 'topic' ? 'topic' : 'lesson';
    const desired = desiredItemsById.get(id);
    if (desired === undefined) {
      throw new PlanError('locked_item', `Locked ${itemKind} "${id}" is missing from the plan.`, {
        itemId: id,
      });
    }
    if (desired.kind !== existing.kind) {
      throw new PlanError('locked_item', `Locked ${itemKind} "${id}" cannot change kind.`, {
        itemId: id,
      });
    }
    if (desired.parentId !== existing.parentId) {
      throw new PlanError(
        'locked_item',
        `Locked ${itemKind} "${id}" cannot move to another topic.`,
        { itemId: id },
      );
    }
    if (desired.locked !== 1) {
      throw new PlanError('locked_item', `Locked ${itemKind} "${id}" cannot be unlocked.`, {
        itemId: id,
      });
    }
    if (desired.status !== existing.status) {
      throw new PlanError('locked_item', `Locked ${itemKind} "${id}" cannot change status.`, {
        itemId: id,
      });
    }
  }

  const removedLessons: string[] = [];
  const removedTopics: string[] = [];
  for (const [id, existing] of existingItems) {
    if (desiredItemsById.has(id)) continue;
    if (existing.kind === 'lesson') {
      removedLessons.push(id);
    } else {
      removedTopics.push(id);
    }
  }

  const itemsRemoved = [...removedLessons, ...removedTopics];
  const anyChildChange =
    deadlinesToUpsert.length > 0 ||
    deadlinesRemoved.length > 0 ||
    topicsToUpsert.length > 0 ||
    lessonsToUpsert.length > 0 ||
    itemsRemoved.length > 0;

  const targetPlanRelPath =
    options.planRelPath !== undefined
      ? options.planRelPath
      : (existingCoursePlan?.planRelPath ?? null);

  const coursePlanChanged =
    existingCoursePlan === undefined ||
    existingCoursePlan.version !== plan.version ||
    existingCoursePlan.planRelPath !== targetPlanRelPath ||
    anyChildChange;

  if (!coursePlanChanged) {
    return {
      deadlinesAdded: [],
      deadlinesUpdated: [],
      deadlinesRemoved: [],
      deadlinesPreserved: sortIds(deadlinesPreserved),
      deadlinesOutdated: sortIds(deadlinesOutdated),
      itemsAdded: [],
      itemsUpdated: [],
      itemsRemoved: [],
      unchanged: true,
    };
  }

  // FK-safe write order: course_plan -> deadlines -> topics -> lessons ->
  // delete removed lessons -> delete removed topics -> delete removed manual deadlines.
  db.prepare(UPSERT_COURSE_PLAN_SQL).run(courseId, plan.version, targetPlanRelPath, ts, ts);

  if (deadlinesToUpsert.length > 0) {
    const upsertDeadlineStmt = db.prepare(UPSERT_DEADLINE_SQL);
    for (const deadline of deadlinesToUpsert) {
      upsertDeadlineStmt.run(
        deadline.id,
        courseId,
        deadline.title,
        deadline.kind,
        deadline.source,
        deadline.dueAt,
        ts,
        ts,
      );
    }
  }

  if (topicsToUpsert.length > 0 || lessonsToUpsert.length > 0) {
    const upsertItemStmt = db.prepare(UPSERT_PLAN_ITEM_SQL);
    const upsertItem = (item: DesiredPlanItem): void => {
      upsertItemStmt.run(
        item.id,
        courseId,
        item.parentId,
        item.kind,
        item.title,
        item.position,
        item.status,
        item.locked,
        item.deadlineId,
        item.conceptIdsJson,
        item.materialRefsJson,
        ts,
        ts,
      );
    };
    for (const item of topicsToUpsert) {
      upsertItem(item);
    }
    for (const item of lessonsToUpsert) {
      upsertItem(item);
    }
  }

  if (itemsRemoved.length > 0) {
    const deleteItemStmt = db.prepare(DELETE_PLAN_ITEM_SQL);
    for (const id of removedLessons) {
      deleteItemStmt.run(courseId, id);
    }
    for (const id of removedTopics) {
      deleteItemStmt.run(courseId, id);
    }
  }

  if (deadlinesRemoved.length > 0) {
    const deleteDeadlineStmt = db.prepare(DELETE_DEADLINE_SQL);
    for (const id of deadlinesRemoved) {
      deleteDeadlineStmt.run(courseId, id);
    }
  }

  return {
    deadlinesAdded: sortIds(deadlinesAdded),
    deadlinesUpdated: sortIds(deadlinesUpdated),
    deadlinesRemoved: sortIds(deadlinesRemoved),
    deadlinesPreserved: sortIds(deadlinesPreserved),
    deadlinesOutdated: sortIds(deadlinesOutdated),
    itemsAdded: sortIds(itemsAdded),
    itemsUpdated: sortIds(itemsUpdated),
    itemsRemoved: sortIds(itemsRemoved),
    unchanged: false,
  };
}

/**
 * Projects a validated `CoursePlanFile` into `course_plan`, `deadlines`, and `plan_items` for
 * `plan.courseId` inside one transaction using `INSERT ... ON CONFLICT DO UPDATE`.
 * - Fails with `id_conflict` without modifying anything if a global PK belongs to another course.
 * - Never modifies or deletes existing Moodle deadlines; reports differing plan entries in
 *   `deadlinesOutdated`.
 * - Preserves existing manual deadline `external_id`, `notes`, and `due_at` time when the date
 *   matches.
 * - Writes nothing when nothing changed (including when the only finding is `deadlinesOutdated`).
 */
export function syncPlan(
  db: PlanDb,
  plan: CoursePlanFile,
  options: SyncPlanOptions = {},
): PlanSyncReport {
  const { plan: normalized } = validatePlan(plan, 'plan.json', options.expectedCourseId);
  return runImmediate(db, () => syncPlanInTransaction(db, normalized, options));
}

interface CommitPlanUpdateParams {
  readonly db: PlanDb;
  readonly path: string;
  readonly label: string;
  readonly nextPlan: CoursePlanFile;
  readonly maxBytes: number;
  readonly initialBytes: Buffer | undefined;
  readonly now?: Date | undefined;
  readonly planRelPath?: string | undefined;
}

function commitPlanUpdate(params: CommitPlanUpdateParams): PlanSyncReport {
  const nextPayload = Buffer.from(`${JSON.stringify(params.nextPlan, null, 2)}\n`, 'utf8');
  if (nextPayload.length > params.maxBytes) {
    throw new PlanError(
      'too_large',
      `Plan file "${params.label}" exceeds maximum size of ${String(params.maxBytes)} bytes.`,
    );
  }

  const initialBytes = params.initialBytes;
  let fileWritten = false;

  try {
    return runImmediate(params.db, () => {
      const syncReport = syncPlanInTransaction(params.db, params.nextPlan, {
        now: params.now,
        planRelPath: params.planRelPath,
      });

      if (initialBytes === undefined) {
        const current = readFileBoundedSync(params.path, 0);
        if (current.ok || current.reason === 'too_large' || current.reason === 'not_file') {
          throw new PlanError(
            'conflict',
            `Plan file "${params.label}" already exists before it could be created.`,
          );
        }
        if (current.reason === 'read_failed') {
          throw new PlanError(
            'read_failed',
            current.code !== undefined
              ? `Cannot read plan file "${params.label}" (${current.code}).`
              : `Cannot read plan file "${params.label}".`,
          );
        }

        const writeResult = writeFileExclusiveAtomicBytesSync(
          params.path,
          nextPayload,
          'plan.json',
        );
        if (!writeResult.ok) {
          if (writeResult.code === 'EEXIST') {
            throw new PlanError(
              'conflict',
              `Plan file "${params.label}" already exists before it could be created.`,
            );
          }
          throw new PlanError(
            'write_failed',
            writeResult.code !== undefined
              ? `Cannot save plan file "${params.label}" (${writeResult.code}).`
              : `Cannot save plan file "${params.label}".`,
          );
        }
        fileWritten = true;
        return syncReport;
      }

      const current = readFileBoundedSync(params.path, initialBytes.length);
      if (!current.ok || !current.bytes.equals(initialBytes)) {
        throw new PlanError(
          'conflict',
          `Plan file "${params.label}" changed on disk before it could be updated.`,
        );
      }

      const writeResult = writeFileAtomicBytesSync(params.path, nextPayload, 'plan.json');
      if (!writeResult.ok) {
        throw new PlanError(
          'write_failed',
          writeResult.code !== undefined
            ? `Cannot save plan file "${params.label}" (${writeResult.code}).`
            : `Cannot save plan file "${params.label}".`,
        );
      }
      fileWritten = true;
      return syncReport;
    });
  } catch (cause) {
    if (fileWritten) {
      if (initialBytes === undefined) {
        const removed = removeFileSync(params.path);
        if (!removed.ok) {
          const suffix = removed.code !== undefined ? ` (${removed.code})` : '';
          throw new PlanError(
            'write_failed',
            `Commit failed and removing plan file "${params.label}" also failed${suffix}.`,
            { cause },
          );
        }
      } else {
        const restored = writeFileAtomicBytesSync(params.path, initialBytes, 'plan.json');
        if (!restored.ok) {
          const suffix = restored.code !== undefined ? ` (${restored.code})` : '';
          throw new PlanError(
            'write_failed',
            `Commit failed and restoring plan file "${params.label}" also failed${suffix}.`,
            { cause },
          );
        }
      }
    }
    throw cause;
  }
}

/**
 * Loads `plan.json`, runs `operation`, checks locked items and version, and keeps DB and file
 * consistent: inside one IMMEDIATE transaction it updates the DB, verifies the file has not
 * changed on disk (else throws `conflict` and rolls back), and atomically replaces the file
 * before COMMIT. If COMMIT fails after the file was replaced, the previous file content is
 * restored.
 */
export async function applyPlanOperation(
  options: ApplyPlanOperationOptions,
): Promise<ApplyPlanOperationResult> {
  const label = safeFileLabel(options.path, 'plan.json');
  const maxBytes = resolveMaxBytes(options.maxBytes, DEFAULT_MAX_PLAN_FILE_BYTES);

  const loaded = await loadPlanWithRawBytes(options.path, {
    courseId: options.courseId,
    maxBytes,
  });
  if (!loaded.ok) {
    throw loaded.error;
  }

  const rawNext = options.operation(loaded.plan);
  if (rawNext === loaded.plan && loaded.normalizations.length === 0) {
    return {
      plan: loaded.plan,
      changed: false,
      normalizations: loaded.normalizations,
      report: readDeadlineReport(options.db, loaded.plan),
    };
  }

  const validated = validatePlan(rawNext, label, options.courseId);
  const nextPlan = validated.plan;
  assertLockedItemsAndVersion(loaded.plan, nextPlan);

  const normalizations = [...loaded.normalizations, ...validated.normalizations];
  const report = commitPlanUpdate({
    db: options.db,
    path: options.path,
    label,
    nextPlan,
    maxBytes,
    initialBytes: loaded.rawBytes,
    now: options.now,
    planRelPath: options.planRelPath,
  });

  return {
    plan: nextPlan,
    changed: true,
    normalizations,
    report,
  };
}

/**
 * Creates `plan.json` when it does not exist (`expectedVersion: null`) or replaces it when it
 * matches `expectedVersion`, keeping DB and file consistent in one IMMEDIATE transaction.
 * Existing invalid files are never overwritten (their load error is thrown). When replacing, the
 * locked-item and version guard runs against the current file; DB locked rows are always
 * protected inside the transaction. If COMMIT fails after creation, the new file is removed; if
 * COMMIT fails after replacement, the previous file content is restored.
 */
export async function savePlan(options: SavePlanOptions): Promise<SavePlanResult> {
  const label = safeFileLabel(options.path, 'plan.json');
  const maxBytes = resolveMaxBytes(options.maxBytes, DEFAULT_MAX_PLAN_FILE_BYTES);

  const loaded = await loadPlanWithRawBytes(options.path, {
    courseId: options.courseId,
    maxBytes,
  });

  let initialBytes: Buffer | undefined;
  let previousPlan: CoursePlanFile | undefined;
  let loadNormalizations: readonly PlanNormalization[] = [];

  if (!loaded.ok) {
    if (loaded.error.code !== 'not_found') {
      throw loaded.error;
    }
    if (options.expectedVersion !== null) {
      throw new PlanError(
        'conflict',
        `Expected plan file "${label}" at version ${String(options.expectedVersion)}, but it does not exist.`,
      );
    }
  } else {
    if (options.expectedVersion === null) {
      throw new PlanError('conflict', `Plan file "${label}" already exists.`);
    }
    if (loaded.plan.version !== options.expectedVersion) {
      throw new PlanError(
        'conflict',
        `Plan file "${label}" is at version ${String(loaded.plan.version)}, expected ${String(options.expectedVersion)}.`,
      );
    }
    initialBytes = loaded.rawBytes;
    previousPlan = loaded.plan;
    loadNormalizations = loaded.normalizations;
  }

  const validated = validatePlan(options.plan, label, options.courseId);
  const nextPlan = validated.plan;

  if (previousPlan !== undefined) {
    assertLockedItemsAndVersion(previousPlan, nextPlan);
  }

  const normalizations = [...loadNormalizations, ...validated.normalizations];
  const report = commitPlanUpdate({
    db: options.db,
    path: options.path,
    label,
    nextPlan,
    maxBytes,
    initialBytes,
    now: options.now,
    planRelPath: options.planRelPath,
  });

  const created = initialBytes === undefined;
  const changed =
    created ||
    previousPlan === undefined ||
    loadNormalizations.length > 0 ||
    previousPlan.version !== nextPlan.version ||
    !planContentEquals(previousPlan, nextPlan) ||
    !report.unchanged;

  return {
    plan: nextPlan,
    created,
    changed,
    normalizations,
    report,
  };
}
