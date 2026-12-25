// File loading, SQLite sync, and atomic apply tests (PLAN-01) using built-in `node:sqlite`.
import { MIGRATIONS, type CoursePlanFile } from '@tutor/contracts';
import { samplePlanFile } from '@tutor/contracts/fixtures';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as FileIo from './file-io.internal.js';

const ioOverrides = vi.hoisted(() => ({
  failWriteCalls: new Set<number>(),
  writeCallCount: 0,
}));

vi.mock('./file-io.internal.js', async (importOriginal) => {
  const actual = await importOriginal<typeof FileIo>();
  return {
    ...actual,
    writeFileAtomicBytesSync(filePath: string, payload: Buffer, fallbackLabel: string) {
      ioOverrides.writeCallCount += 1;
      if (ioOverrides.failWriteCalls.has(ioOverrides.writeCallCount)) {
        return { ok: false as const, code: 'ENOSPC' };
      }
      return actual.writeFileAtomicBytesSync(filePath, payload, fallbackLabel);
    },
  };
});

import {
  PlanError,
  applyPlanOperation,
  completeLesson,
  completeTopic,
  loadPlan,
  moveLesson,
  moveTopic,
  reorderLessons,
  reorderTopics,
  savePlan,
  skipLesson,
  skipTopic,
  syncPlan,
  unskipLesson,
  unskipTopic,
  type PlanDb,
  type PlanStatement,
  type PlanTransaction,
  type SqlValue,
} from './index.js';

type SqliteModule = typeof NodeSqlite;
type SqliteDatabase = InstanceType<SqliteModule['DatabaseSync']>;

async function loadNodeSqlite(): Promise<SqliteModule | null> {
  try {
    return await import('node:sqlite');
  } catch {
    return null;
  }
}

const sqlite = await loadNodeSqlite();
const ciEnv = process.env['CI'];
const isCi = ciEnv !== undefined && ciEnv !== '' && ciEnv !== '0' && ciEnv !== 'false';
const migrationsDir = fileURLToPath(new URL('../../contracts/src/db/migrations', import.meta.url));

function wrapPlanDatabase(
  raw: SqliteDatabase,
  options: {
    readonly failCommit?: () => boolean;
    readonly onImmediate?: () => void;
  } = {},
): PlanDb {
  return {
    prepare(sql: string): PlanStatement {
      const base = raw.prepare(sql);
      return {
        run(...params: SqlValue[]) {
          return base.run(...params);
        },
        get(...params: SqlValue[]) {
          return base.get(...params);
        },
        all(...params: SqlValue[]) {
          return base.all(...params);
        },
      };
    },
    transaction<TResult>(fn: () => TResult): PlanTransaction<TResult> {
      const execute = (): TResult => {
        raw.exec('BEGIN IMMEDIATE;');
        try {
          const result = fn();
          if (options.failCommit?.() === true) {
            throw new Error('simulated commit failure');
          }
          raw.exec('COMMIT;');
          return result;
        } catch (err) {
          try {
            raw.exec('ROLLBACK;');
          } catch {
            // Ignore rollback errors if SQLite already aborted the transaction.
          }
          throw err;
        }
      };
      const tx: PlanTransaction<TResult> = Object.assign(execute, {
        immediate(): TResult {
          options.onImmediate?.();
          return execute();
        },
      });
      return tx;
    },
  };
}

function openMigratedDb(courses: readonly string[]): { raw: SqliteDatabase; db: PlanDb } {
  if (!sqlite) {
    throw new Error('node:sqlite is unavailable');
  }
  const raw = new sqlite.DatabaseSync(':memory:');
  try {
    raw.exec('PRAGMA foreign_keys = ON;');
    const orderedMigrations = [...MIGRATIONS].sort((a, b) => a.version - b.version);
    for (const migration of orderedMigrations) {
      raw.exec(readFileSync(path.join(migrationsDir, migration.filename), 'utf8'));
    }
    const insertCourse = raw.prepare('INSERT INTO courses (id, title) VALUES (?, ?)');
    for (const courseId of courses) {
      insertCourse.run(courseId, `Synthetic ${courseId}`);
    }
    return { raw, db: wrapPlanDatabase(raw) };
  } catch (err) {
    raw.close();
    throw err;
  }
}

function withMigratedDb(
  run: (ctx: { raw: SqliteDatabase; db: PlanDb }) => void,
  courses: readonly string[] = ['course-1'],
): void {
  const ctx = openMigratedDb(courses);
  try {
    run(ctx);
  } finally {
    ctx.raw.close();
  }
}

async function withMigratedDbAsync(
  run: (ctx: { raw: SqliteDatabase; db: PlanDb }) => Promise<void>,
  courses: readonly string[] = ['course-1'],
): Promise<void> {
  const ctx = openMigratedDb(courses);
  try {
    await run(ctx);
  } finally {
    ctx.raw.close();
  }
}

function asString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Expected string column in test assertion.');
  }
  return value;
}

function parseJsonStringArray(value: unknown): readonly string[] {
  const text = asString(value);
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error('Expected JSON string array column in test assertion.');
  }
  return parsed;
}

function readTotalChanges(raw: SqliteDatabase): number {
  const row = raw.prepare('SELECT total_changes() AS total').get();
  const total = row?.['total'];
  return typeof total === 'number' ? total : Number(total);
}

function expectNoAbsPath(message: string, absPath: string, dir: string): void {
  expect(message).not.toContain(dir);
  expect(message).not.toContain(absPath);
}

function assertDbMatchesPlan(raw: SqliteDatabase, plan: CoursePlanFile): void {
  const header = raw
    .prepare('SELECT version FROM course_plan WHERE course_id = ?')
    .get(plan.courseId);
  expect(header?.['version']).toBe(plan.version);

  const expectedItems = new Map<
    string,
    {
      parent_id: string | null;
      kind: 'topic' | 'lesson';
      title: string;
      position: number;
      status: string;
      locked: number;
      deadline_id: string | null;
      concept_ids: readonly string[];
      material_refs: readonly string[];
    }
  >();

  for (const topic of plan.topics) {
    expectedItems.set(topic.id, {
      parent_id: null,
      kind: 'topic',
      title: topic.title,
      position: topic.order,
      status: topic.status,
      locked: topic.locked ? 1 : 0,
      deadline_id: topic.deadlineId ?? null,
      concept_ids: topic.conceptIds,
      material_refs: [],
    });
    for (const lesson of topic.lessons) {
      expectedItems.set(lesson.id, {
        parent_id: topic.id,
        kind: 'lesson',
        title: lesson.title,
        position: lesson.order,
        status: lesson.status,
        locked: lesson.locked ? 1 : 0,
        deadline_id: lesson.deadlineId ?? null,
        concept_ids: lesson.conceptIds,
        material_refs: lesson.materialRefs ?? [],
      });
    }
  }

  const rows = raw
    .prepare(
      `SELECT id, parent_id, kind, title, position, status, locked, deadline_id, concept_ids_json, material_refs_json
       FROM plan_items
       WHERE course_id = ?`,
    )
    .all(plan.courseId);

  expect(rows.length).toBe(expectedItems.size);
  for (const row of rows) {
    const id = row['id'];
    expect(typeof id).toBe('string');
    const expected = typeof id === 'string' ? expectedItems.get(id) : undefined;
    expect(expected).toBeDefined();
    expect({
      parent_id: row['parent_id'],
      kind: row['kind'],
      title: row['title'],
      position: row['position'],
      status: row['status'],
      locked: row['locked'],
      deadline_id: row['deadline_id'],
      concept_ids: parseJsonStringArray(row['concept_ids_json']),
      material_refs: parseJsonStringArray(row['material_refs_json']),
    }).toEqual(expected);

    if (row['status'] === 'done') {
      expect(row['locked']).toBe(1);
    }
  }

  const dbDeadlines = new Map<
    string,
    { title: string; kind: string; source: string; dueDate: string }
  >();
  for (const row of raw
    .prepare('SELECT id, title, kind, source, due_at FROM deadlines WHERE course_id = ?')
    .all(plan.courseId)) {
    const id = row['id'];
    if (typeof id === 'string') {
      dbDeadlines.set(id, {
        title: asString(row['title']),
        kind: asString(row['kind']),
        source: asString(row['source']),
        dueDate: asString(row['due_at']).slice(0, 10),
      });
    }
  }

  for (const deadline of plan.deadlines) {
    expect(dbDeadlines.get(deadline.id)).toEqual({
      title: deadline.title,
      kind: deadline.kind,
      source: deadline.source,
      dueDate: deadline.dueDate,
    });
  }
}

let tmpDir: string;
beforeEach(async () => {
  ioOverrides.failWriteCalls.clear();
  ioOverrides.writeCallCount = 0;
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tutor-plan-'));
});
afterEach(async () => {
  ioOverrides.failWriteCalls.clear();
  ioOverrides.writeCallCount = 0;
  await rm(tmpDir, { recursive: true, force: true });
});

describe('loadPlan', () => {
  it('loads valid plan.json and normalizes done && !locked items with report', async () => {
    const filePath = path.join(tmpDir, 'plan.json');
    const unnormalized: CoursePlanFile = {
      ...structuredClone(samplePlanFile),
      topics: [
        {
          id: 'topic-unnorm',
          title: 'Topic done unlocked',
          conceptIds: [],
          order: 0,
          status: 'done',
          locked: false,
          lessons: [
            {
              id: 'lesson-unnorm',
              title: 'Lesson done unlocked',
              conceptIds: [],
              order: 0,
              status: 'done',
              locked: false,
            },
          ],
        },
      ],
    };
    await writeFile(filePath, JSON.stringify(unnormalized), 'utf8');

    const result = await loadPlan(filePath, { courseId: 'course-1' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.topics[0]?.locked).toBe(true);
      expect(result.plan.topics[0]?.lessons[0]?.locked).toBe(true);
      expect(result.normalizations).toEqual([
        { kind: 'locked_done_item', itemKind: 'lesson', itemId: 'lesson-unnorm' },
        { kind: 'locked_done_item', itemKind: 'topic', itemId: 'topic-unnorm' },
      ]);
    }
  });

  it('returns typed errors without leaking absolute paths', async () => {
    const missingPath = path.join(tmpDir, 'missing.json');
    const missing = await loadPlan(missingPath, { courseId: 'course-1' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('not_found');
      expectNoAbsPath(missing.error.message, missingPath, tmpDir);
    }

    const filePath = path.join(tmpDir, 'plan.json');
    const content = JSON.stringify(samplePlanFile);
    await writeFile(filePath, content, 'utf8');
    const exactBytes = Buffer.byteLength(content, 'utf8');

    expect((await loadPlan(filePath, { courseId: 'course-1', maxBytes: exactBytes })).ok).toBe(
      true,
    );
    const tooLarge = await loadPlan(filePath, { courseId: 'course-1', maxBytes: exactBytes - 1 });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.error.code).toBe('too_large');
      expectNoAbsPath(tooLarge.error.message, filePath, tmpDir);
    }

    const mismatch = await loadPlan(filePath, { courseId: 'other-course' });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error.code).toBe('course_mismatch');
      expect(mismatch.error.expectedCourseId).toBe('other-course');
      expect(mismatch.error.actualCourseId).toBe('course-1');
      expectNoAbsPath(mismatch.error.message, filePath, tmpDir);
    }

    await writeFile(filePath, '{ broken', 'utf8');
    const invalidJson = await loadPlan(filePath, { courseId: 'course-1' });
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) {
      expect(invalidJson.error.code).toBe('invalid_json');
      expectNoAbsPath(invalidJson.error.message, filePath, tmpDir);
    }

    await writeFile(
      filePath,
      JSON.stringify({
        ...samplePlanFile,
        topics: [
          {
            id: 't-bad',
            title: 'Bad',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
            deadlineId: 'missing-dl',
            lessons: [],
          },
        ],
      }),
      'utf8',
    );
    const invalidSchema = await loadPlan(filePath, { courseId: 'course-1' });
    expect(invalidSchema.ok).toBe(false);
    if (!invalidSchema.ok) {
      expect(invalidSchema.error.code).toBe('invalid_schema');
      expect(invalidSchema.error.issues?.map((i) => i.path)).toContain('topics.0.deadlineId');
      expectNoAbsPath(invalidSchema.error.message, filePath, tmpDir);
    }
  });
});

if (!sqlite) {
  if (isCi) {
    it('requires node:sqlite in CI', () => {
      throw new Error(
        'node:sqlite is unavailable in CI (requires Node >= 22.13); refusing to skip plan store tests.',
      );
    });
  } else {
    it.skip('node:sqlite is unavailable in this Node runtime (requires Node >= 22.13)', () => {});
  }
}

describe.skipIf(!sqlite)('syncPlan and applyPlanOperation (node:sqlite)', () => {
  it('projects plan tables, writes nothing on repeat sync, and keeps Moodle deadlines intact', () => {
    withMigratedDb(({ raw, db }) => {
      // Seed a Moodle deadline with a non-default time part, external_id, and notes,
      // plus a Moodle-only deadline absent from the plan.
      raw
        .prepare(
          `INSERT INTO deadlines (id, course_id, title, kind, source, external_id, due_at, notes, created_at, updated_at)
           VALUES ('dl-hw1', 'course-1', 'Old HW 1', 'assignment', 'moodle', 'ext-101', '2027-01-10T14:30:00.000Z', 'From Moodle', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
                  ('dl-moodle-only', 'course-1', 'Moodle quiz', 'quiz', 'moodle', 'ext-202', '2027-01-20T09:00:00.000Z', 'Keep me', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
        )
        .run();

      const t1 = new Date('2026-12-10T10:00:00.000Z');
      const first = syncPlan(db, samplePlanFile, { now: t1, planRelPath: 'plan.json' });
      expect(first.unchanged).toBe(false);
      expect(first.deadlinesPreserved).toEqual(['dl-moodle-only']);
      expect(first.deadlinesOutdated).toEqual(['dl-hw1']);
      expect(first.deadlinesUpdated).toEqual([]);
      assertDbMatchesPlan(raw, {
        ...samplePlanFile,
        deadlines: samplePlanFile.deadlines.filter((d) => d.id !== 'dl-hw1'),
      });

      const hw1Row = raw
        .prepare(
          'SELECT title, kind, source, external_id, notes, due_at FROM deadlines WHERE id = ?',
        )
        .get('dl-hw1');
      expect(hw1Row ? { ...hw1Row } : undefined).toEqual({
        title: 'Old HW 1',
        kind: 'assignment',
        source: 'moodle',
        external_id: 'ext-101',
        notes: 'From Moodle',
        due_at: '2027-01-10T14:30:00.000Z',
      });

      const moodleOnlyRow = raw
        .prepare('SELECT id FROM deadlines WHERE id = ?')
        .get('dl-moodle-only');
      expect(moodleOnlyRow?.['id']).toBe('dl-moodle-only');

      // Second sync with the same plan must write nothing even though dl-hw1 differs.
      const beforeChanges = readTotalChanges(raw);
      const beforeHeaderTs = raw
        .prepare('SELECT updated_at FROM course_plan WHERE course_id = ?')
        .get('course-1')?.['updated_at'];
      const second = syncPlan(db, samplePlanFile, {
        now: new Date('2026-12-11T10:00:00.000Z'),
        planRelPath: 'plan.json',
      });
      expect(second.unchanged).toBe(true);
      expect(second.deadlinesOutdated).toEqual(['dl-hw1']);
      expect(readTotalChanges(raw)).toBe(beforeChanges);
      expect(
        raw.prepare('SELECT updated_at FROM course_plan WHERE course_id = ?').get('course-1')?.[
          'updated_at'
        ],
      ).toBe(beforeHeaderTs);

      // Removing manual deadline removes it from DB; changing a Moodle deadline date in plan.json
      // leaves the Moodle row untouched and reports it in deadlinesOutdated.
      const updatedPlan: CoursePlanFile = {
        ...samplePlanFile,
        version: 3,
        deadlines: [
          {
            id: 'dl-hw1',
            title: 'Assignment 1',
            kind: 'assignment',
            source: 'moodle',
            dueDate: '2027-01-12',
          },
        ],
        topics: samplePlanFile.topics.map((t) => {
          const { deadlineId: _td, ...tRest } = t;
          return {
            ...tRest,
            lessons: t.lessons.map((l) => {
              if (l.deadlineId === 'dl-midterm') {
                const { deadlineId: _ld, ...lRest } = l;
                return lRest;
              }
              return l;
            }),
          };
        }),
      };
      const third = syncPlan(db, updatedPlan, { now: new Date('2026-12-12T10:00:00.000Z') });
      expect(third.deadlinesRemoved).toEqual(['dl-midterm']);
      expect(third.deadlinesPreserved).toEqual(['dl-moodle-only']);
      expect(third.deadlinesOutdated).toEqual(['dl-hw1']);
      expect(third.deadlinesUpdated).toEqual([]);
      const updatedHw1 = raw
        .prepare(
          'SELECT title, kind, source, external_id, notes, due_at FROM deadlines WHERE id = ?',
        )
        .get('dl-hw1');
      expect(updatedHw1 ? { ...updatedHw1 } : undefined).toEqual({
        title: 'Old HW 1',
        kind: 'assignment',
        source: 'moodle',
        external_id: 'ext-101',
        notes: 'From Moodle',
        due_at: '2027-01-10T14:30:00.000Z',
      });
      expect(
        raw.prepare('SELECT id FROM deadlines WHERE id = ?').get('dl-midterm'),
      ).toBeUndefined();
      expect(
        raw.prepare('SELECT id FROM deadlines WHERE id = ?').get('dl-moodle-only')?.['id'],
      ).toBe('dl-moodle-only');
      assertDbMatchesPlan(raw, {
        ...updatedPlan,
        deadlines: [],
      });
    });
  });

  it('isolates two courses and rejects global id conflicts without modifying anything', () => {
    withMigratedDb(
      ({ raw, db }) => {
        syncPlan(db, samplePlanFile, { now: new Date('2026-12-10T10:00:00.000Z') });

        const course2Plan: CoursePlanFile = {
          schemaVersion: 1,
          courseId: 'course-2',
          version: 1,
          deadlines: [
            {
              id: 'c2-dl-1',
              title: 'Course 2 HW',
              kind: 'assignment',
              source: 'manual',
              dueDate: '2027-03-01',
            },
          ],
          topics: [
            {
              id: 'c2-topic-1',
              title: 'Course 2 Topic',
              conceptIds: [],
              order: 0,
              status: 'pending',
              locked: false,
              deadlineId: 'c2-dl-1',
              lessons: [],
            },
          ],
        };
        syncPlan(db, course2Plan, { now: new Date('2026-12-10T10:00:00.000Z') });

        const beforeC1 = raw
          .prepare('SELECT id, title FROM plan_items WHERE course_id = ? ORDER BY id')
          .all('course-1')
          .map((r) => ({ ...r }));

        const collidingItem: CoursePlanFile = {
          ...course2Plan,
          version: 2,
          topics: [
            ...course2Plan.topics,
            {
              id: 'topic-1', // belongs to course-1
              title: 'Hijack',
              conceptIds: [],
              order: 1,
              status: 'pending',
              locked: false,
              lessons: [],
            },
          ],
        };

        let itemErr: unknown;
        try {
          syncPlan(db, collidingItem);
        } catch (err) {
          itemErr = err;
        }
        expect(itemErr).toBeInstanceOf(PlanError);
        if (itemErr instanceof PlanError) {
          expect(itemErr.code).toBe('id_conflict');
          expect(itemErr.table).toBe('plan_items');
          expect(itemErr.conflictingId).toBe('topic-1');
        }
        assertDbMatchesPlan(raw, course2Plan);

        const collidingDeadline: CoursePlanFile = {
          ...course2Plan,
          version: 2,
          deadlines: [
            ...course2Plan.deadlines,
            {
              id: 'dl-hw1', // belongs to course-1
              title: 'Hijack deadline',
              kind: 'assignment',
              source: 'manual',
              dueDate: '2027-04-01',
            },
          ],
        };

        let dlErr: unknown;
        try {
          syncPlan(db, collidingDeadline);
        } catch (err) {
          dlErr = err;
        }
        expect(dlErr).toBeInstanceOf(PlanError);
        if (dlErr instanceof PlanError) {
          expect(dlErr.code).toBe('id_conflict');
          expect(dlErr.table).toBe('deadlines');
          expect(dlErr.conflictingId).toBe('dl-hw1');
        }
        assertDbMatchesPlan(raw, course2Plan);
        expect(
          raw
            .prepare('SELECT id, title FROM plan_items WHERE course_id = ? ORDER BY id')
            .all('course-1')
            .map((r) => ({ ...r })),
        ).toEqual(beforeC1);
      },
      ['course-1', 'course-2'],
    );
  });

  it('keeps file and DB consistent across a sequence of operations (using IMMEDIATE)', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      await writeFile(filePath, `${JSON.stringify(samplePlanFile, null, 2)}\n`, 'utf8');

      let immediateCalls = 0;
      const trackedDb = wrapPlanDatabase(raw, {
        onImmediate() {
          immediateCalls += 1;
        },
      });
      syncPlan(trackedDb, samplePlanFile);

      const operations: readonly ((plan: CoursePlanFile) => CoursePlanFile)[] = [
        (p) => reorderTopics(p, ['topic-1', 'topic-3', 'topic-2']),
        (p) => unskipTopic(p, 'topic-2'),
        (p) => skipTopic(p, 'topic-2', 'Still optional'),
        (p) => skipLesson(p, 'plan-lesson-3'),
        (p) => completeLesson(p, 'plan-lesson-2', { lessonId: 'lesson-2' }),
        (p) => completeTopic(p, 'topic-2'),
      ];

      for (const op of operations) {
        const res = await applyPlanOperation({
          db: trackedDb,
          path: filePath,
          courseId: 'course-1',
          operation: op,
          planRelPath: 'plan.json',
        });
        expect(res.changed).toBe(true);
        const onDisk = await loadPlan(filePath, { courseId: 'course-1' });
        expect(onDisk.ok).toBe(true);
        if (onDisk.ok) {
          expect(onDisk.plan).toEqual(res.plan);
          assertDbMatchesPlan(raw, onDisk.plan);
        }
      }
      expect(immediateCalls).toBe(operations.length + 1);
      // Avoid unused variable warning for default db handle.
      expect(db).toBeDefined();
    });
  });

  it('keeps Moodle deadlines on applyPlanOperation and skips writes when outdated', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const planWithTwoMoodle: CoursePlanFile = {
        ...samplePlanFile,
        deadlines: [
          ...samplePlanFile.deadlines,
          {
            id: 'dl-alpha',
            title: 'Quiz 1',
            kind: 'quiz',
            source: 'moodle',
            dueDate: '2027-01-15',
          },
        ],
      };
      await writeFile(filePath, `${JSON.stringify(planWithTwoMoodle, null, 2)}\n`, 'utf8');
      syncPlan(db, planWithTwoMoodle, { now: new Date('2026-12-10T10:00:00.000Z') });

      // Simulate Moodle moving both deadlines after the initial plan sync.
      raw
        .prepare(
          `UPDATE deadlines
           SET title = 'Assignment 1 (moved)', kind = 'quiz', external_id = 'ext-hw1',
               due_at = '2027-01-25T16:45:00.000Z', notes = 'Moved by Moodle',
               updated_at = '2026-12-11T09:00:00.000Z'
           WHERE id = 'dl-hw1'`,
        )
        .run();
      raw
        .prepare(
          `UPDATE deadlines
           SET due_at = '2027-01-22T12:00:00.000Z', updated_at = '2026-12-11T09:00:00.000Z'
           WHERE id = 'dl-alpha'`,
        )
        .run();

      // Re-syncing when only outdated Moodle deadlines differ must write nothing.
      const beforeChanges = readTotalChanges(raw);
      const beforeHeaderTs = raw
        .prepare('SELECT updated_at FROM course_plan WHERE course_id = ?')
        .get('course-1')?.['updated_at'];
      const outdatedOnly = syncPlan(db, planWithTwoMoodle, {
        now: new Date('2026-12-12T10:00:00.000Z'),
      });
      expect(outdatedOnly.unchanged).toBe(true);
      expect(outdatedOnly.deadlinesOutdated).toEqual(['dl-alpha', 'dl-hw1']);
      expect(outdatedOnly.deadlinesUpdated).toEqual([]);
      expect(readTotalChanges(raw)).toBe(beforeChanges);
      expect(
        raw.prepare('SELECT updated_at FROM course_plan WHERE course_id = ?').get('course-1')?.[
          'updated_at'
        ],
      ).toBe(beforeHeaderTs);

      // Student skips a topic while plan.json still holds the old Moodle dates.
      const applied = await applyPlanOperation({
        db,
        path: filePath,
        courseId: 'course-1',
        operation: (p) => skipTopic(p, 'topic-3', 'Postponed'),
        now: new Date('2026-12-13T10:00:00.000Z'),
      });
      expect(applied.changed).toBe(true);
      expect(applied.report.unchanged).toBe(false);
      expect(applied.report.deadlinesOutdated).toEqual(['dl-alpha', 'dl-hw1']);
      expect(applied.report.deadlinesUpdated).toEqual([]);
      expect(applied.report.itemsUpdated).toEqual(['topic-3']);

      const hw1After = raw
        .prepare(
          'SELECT title, kind, source, external_id, due_at, notes FROM deadlines WHERE id = ?',
        )
        .get('dl-hw1');
      expect(hw1After ? { ...hw1After } : undefined).toEqual({
        title: 'Assignment 1 (moved)',
        kind: 'quiz',
        source: 'moodle',
        external_id: 'ext-hw1',
        due_at: '2027-01-25T16:45:00.000Z',
        notes: 'Moved by Moodle',
      });
      const alphaAfter = raw.prepare('SELECT due_at FROM deadlines WHERE id = ?').get('dl-alpha');
      expect(alphaAfter?.['due_at']).toBe('2027-01-22T12:00:00.000Z');
      expect(
        raw.prepare('SELECT status FROM plan_items WHERE id = ?').get('topic-3')?.['status'],
      ).toBe('skipped');
    });
  });

  it('upgrades manual to moodle, inserts new moodle deadlines, and resets manual dates', () => {
    withMigratedDb(({ raw, db }) => {
      raw
        .prepare(
          `INSERT INTO deadlines (id, course_id, title, kind, source, external_id, due_at, notes, created_at, updated_at)
           VALUES ('dl-midterm', 'course-1', 'Midterm draft', 'midterm', 'manual', 'man-1', '2027-02-01T14:30:00.000Z', 'Student note', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
                  ('dl-manual-date', 'course-1', 'Manual essay', 'assignment', 'manual', NULL, '2027-03-01T11:15:00.000Z', NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
        )
        .run();

      const plan: CoursePlanFile = {
        ...samplePlanFile,
        deadlines: [
          {
            id: 'dl-hw1',
            title: 'Assignment 1',
            kind: 'assignment',
            source: 'moodle',
            dueDate: '2027-01-10',
          },
          {
            id: 'dl-midterm',
            title: 'Midterm (official)',
            kind: 'midterm',
            source: 'moodle',
            dueDate: '2027-02-01',
          },
          {
            id: 'dl-manual-date',
            title: 'Manual essay',
            kind: 'assignment',
            source: 'manual',
            dueDate: '2027-03-05',
          },
        ],
      };

      const report = syncPlan(db, plan, { now: new Date('2026-12-10T10:00:00.000Z') });
      expect(report.unchanged).toBe(false);
      expect(report.deadlinesAdded).toEqual(['dl-hw1']);
      expect(report.deadlinesUpdated).toEqual(['dl-manual-date', 'dl-midterm']);
      expect(report.deadlinesOutdated).toEqual([]);

      const midtermRow = raw
        .prepare(
          'SELECT title, kind, source, external_id, due_at, notes FROM deadlines WHERE id = ?',
        )
        .get('dl-midterm');
      expect(midtermRow ? { ...midtermRow } : undefined).toEqual({
        title: 'Midterm (official)',
        kind: 'midterm',
        source: 'moodle',
        external_id: 'man-1',
        due_at: '2027-02-01T14:30:00.000Z',
        notes: 'Student note',
      });

      const manualDateRow = raw
        .prepare('SELECT due_at FROM deadlines WHERE id = ?')
        .get('dl-manual-date');
      expect(manualDateRow?.['due_at']).toBe('2027-03-05T23:59:59.000Z');
      assertDbMatchesPlan(raw, plan);
    });
  });

  it('reparents moved lessons and topic-to-lesson conversions before removing old parents', () => {
    withMigratedDb(({ raw, db }) => {
      const v1: CoursePlanFile = {
        schemaVersion: 1,
        courseId: 'course-1',
        version: 1,
        deadlines: [],
        topics: [
          {
            id: 'topic-old',
            title: 'Old topic',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
            lessons: [
              {
                id: 'lesson-move',
                title: 'Moved lesson',
                conceptIds: [],
                order: 0,
                status: 'pending',
                locked: false,
              },
            ],
          },
          {
            id: 'item-convert',
            title: 'Former topic',
            conceptIds: [],
            order: 1,
            status: 'pending',
            locked: false,
            lessons: [],
          },
        ],
      };
      syncPlan(db, v1, { now: new Date('2026-12-10T10:00:00.000Z') });
      assertDbMatchesPlan(raw, v1);

      const v2: CoursePlanFile = {
        schemaVersion: 1,
        courseId: 'course-1',
        version: 2,
        deadlines: [],
        topics: [
          {
            id: 'topic-new',
            title: 'New topic',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
            lessons: [
              {
                id: 'lesson-move',
                title: 'Moved lesson',
                conceptIds: [],
                order: 0,
                status: 'pending',
                locked: false,
              },
              {
                id: 'item-convert',
                title: 'Now a lesson',
                conceptIds: [],
                order: 1,
                status: 'pending',
                locked: false,
              },
            ],
          },
        ],
      };
      const report = syncPlan(db, v2, { now: new Date('2026-12-11T10:00:00.000Z') });
      expect(report.itemsAdded).toEqual(['topic-new']);
      expect(report.itemsUpdated).toEqual(['item-convert', 'lesson-move']);
      expect(report.itemsRemoved).toEqual(['topic-old']);
      assertDbMatchesPlan(raw, v2);
    });
  });

  it('rolls back DB and leaves file unchanged when file write fails', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const initialText = `${JSON.stringify(samplePlanFile, null, 2)}\n`;
      await writeFile(filePath, initialText, 'utf8');
      syncPlan(db, samplePlanFile);

      ioOverrides.failWriteCalls.add(1);
      let caught: unknown;
      try {
        await applyPlanOperation({
          db,
          path: filePath,
          courseId: 'course-1',
          operation: (p) => completeLesson(p, 'plan-lesson-2', { lessonId: 'lesson-2' }),
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(PlanError);
      if (caught instanceof PlanError) {
        expect(caught.code).toBe('write_failed');
        expectNoAbsPath(caught.message, filePath, tmpDir);
      }
      expect(await readFile(filePath, 'utf8')).toBe(initialText);
      assertDbMatchesPlan(raw, samplePlanFile);
    });
  });

  it('restores previous file content and rolls back DB when COMMIT fails', async () => {
    await withMigratedDbAsync(async ({ raw }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const initialText = `${JSON.stringify(samplePlanFile, null, 2)}\n`;
      await writeFile(filePath, initialText, 'utf8');
      syncPlan(wrapPlanDatabase(raw), samplePlanFile);

      let shouldFailCommit = true;
      const failingDb = wrapPlanDatabase(raw, {
        failCommit() {
          if (shouldFailCommit) {
            shouldFailCommit = false;
            return true;
          }
          return false;
        },
      });

      await expect(
        applyPlanOperation({
          db: failingDb,
          path: filePath,
          courseId: 'course-1',
          operation: (p) => completeLesson(p, 'plan-lesson-2', { lessonId: 'lesson-2' }),
        }),
      ).rejects.toThrow('simulated commit failure');

      expect(await readFile(filePath, 'utf8')).toBe(initialText);
      assertDbMatchesPlan(raw, samplePlanFile);
    });
  });

  it('throws write_failed and rolls back DB when COMMIT and file restore both fail', async () => {
    await withMigratedDbAsync(async ({ raw }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const initialText = `${JSON.stringify(samplePlanFile, null, 2)}\n`;
      await writeFile(filePath, initialText, 'utf8');
      syncPlan(wrapPlanDatabase(raw), samplePlanFile);

      // 1st write replaces plan.json; COMMIT fails; 2nd write (restore) fails with ENOSPC.
      ioOverrides.failWriteCalls.add(2);
      const failingDb = wrapPlanDatabase(raw, {
        failCommit() {
          return true;
        },
      });

      let caught: unknown;
      try {
        await applyPlanOperation({
          db: failingDb,
          path: filePath,
          courseId: 'course-1',
          operation: (p) => completeLesson(p, 'plan-lesson-2', { lessonId: 'lesson-2' }),
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(PlanError);
      if (caught instanceof PlanError) {
        expect(caught.code).toBe('write_failed');
        expect(caught.cause).toBeInstanceOf(Error);
        if (caught.cause instanceof Error) {
          expect(caught.cause.message).toBe('simulated commit failure');
        }
        expectNoAbsPath(caught.message, filePath, tmpDir);
      }
      assertDbMatchesPlan(raw, samplePlanFile);
    });
  });

  it('returns conflict and preserves concurrent writer file when file changes mid-operation', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      await writeFile(filePath, `${JSON.stringify(samplePlanFile, null, 2)}\n`, 'utf8');
      syncPlan(db, samplePlanFile);

      const externalPlan: CoursePlanFile = {
        ...samplePlanFile,
        version: 99,
      };
      const externalText = `${JSON.stringify(externalPlan, null, 2)}\n`;

      let caught: unknown;
      try {
        await applyPlanOperation({
          db,
          path: filePath,
          courseId: 'course-1',
          operation: (p) => {
            // Simulate another writer modifying the file between load and write.
            writeFileSync(filePath, externalText, 'utf8');
            return completeLesson(p, 'plan-lesson-2');
          },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(PlanError);
      if (caught instanceof PlanError) {
        expect(caught.code).toBe('conflict');
        expectNoAbsPath(caught.message, filePath, tmpDir);
      }
      expect(await readFile(filePath, 'utf8')).toBe(externalText);
      assertDbMatchesPlan(raw, samplePlanFile);
    });
  });

  it('rejects operations that unlock, edit, remove, or move locked topics/lessons without modifying file or DB', async () => {
    const snapshotDb = (raw: SqliteDatabase, courseId: string) => ({
      header: raw.prepare('SELECT version FROM course_plan WHERE course_id = ?').get(courseId)?.[
        'version'
      ],
      items: raw
        .prepare(
          `SELECT id, parent_id, kind, title, position, status, locked, deadline_id, concept_ids_json, material_refs_json
           FROM plan_items
           WHERE course_id = ?
           ORDER BY id`,
        )
        .all(courseId)
        .map((r) => ({ ...r })),
      deadlines: raw
        .prepare(
          `SELECT id, title, kind, source, due_at
           FROM deadlines
           WHERE course_id = ?
           ORDER BY id`,
        )
        .all(courseId)
        .map((r) => ({ ...r })),
    });

    const basePlan: CoursePlanFile = {
      schemaVersion: 1,
      courseId: 'course-1',
      version: 2,
      deadlines: [],
      topics: [
        {
          id: 'topic-locked',
          title: 'Secret Locked Topic Title',
          conceptIds: [],
          order: 0,
          status: 'done',
          locked: true,
          lessons: [
            {
              id: 'lesson-locked-inside',
              title: 'Secret Locked Inside Title',
              conceptIds: [],
              order: 0,
              status: 'done',
              locked: true,
            },
            {
              id: 'lesson-unlocked-inside',
              title: 'Unlocked Inside',
              conceptIds: [],
              order: 1,
              status: 'skipped',
              locked: false,
            },
          ],
        },
        {
          id: 'topic-mixed',
          title: 'Mixed Topic',
          conceptIds: [],
          order: 2,
          status: 'pending',
          locked: false,
          lessons: [
            {
              id: 'lesson-locked-mixed',
              title: 'Secret Locked Lesson Title',
              conceptIds: [],
              order: 0,
              status: 'done',
              locked: true,
            },
            {
              id: 'lesson-unlocked-mixed',
              title: 'Unlocked Mixed',
              conceptIds: [],
              order: 1,
              status: 'pending',
              locked: false,
            },
          ],
        },
      ],
    };

    const cases: readonly {
      readonly name: string;
      readonly op: (p: CoursePlanFile) => CoursePlanFile;
    }[] = [
      {
        name: 'unlock completed topic',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-locked' ? { ...t, status: 'pending', locked: false } : t,
          ),
        }),
      },
      {
        name: 'edit completed topic title',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-locked' ? { ...t, title: 'Altered Topic Title' } : t,
          ),
        }),
      },
      {
        name: 'remove completed topic',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.filter((t) => t.id !== 'topic-locked'),
        }),
      },
      {
        name: 'move completed topic position',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) => (t.id === 'topic-locked' ? { ...t, order: 5 } : t)),
        }),
      },
      {
        name: 'edit unlocked lesson inside locked topic',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-locked'
              ? {
                  ...t,
                  lessons: t.lessons.map((l) =>
                    l.id === 'lesson-unlocked-inside' ? { ...l, status: 'pending' } : l,
                  ),
                }
              : t,
          ),
        }),
      },
      {
        name: 'unlock completed lesson',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-mixed'
              ? {
                  ...t,
                  lessons: t.lessons.map((l) =>
                    l.id === 'lesson-locked-mixed' ? { ...l, status: 'pending', locked: false } : l,
                  ),
                }
              : t,
          ),
        }),
      },
      {
        name: 'edit completed lesson title',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-mixed'
              ? {
                  ...t,
                  lessons: t.lessons.map((l) =>
                    l.id === 'lesson-locked-mixed' ? { ...l, title: 'Altered Lesson Title' } : l,
                  ),
                }
              : t,
          ),
        }),
      },
      {
        name: 'remove completed lesson',
        op: (p) => ({
          ...p,
          version: p.version + 1,
          topics: p.topics.map((t) =>
            t.id === 'topic-mixed'
              ? { ...t, lessons: t.lessons.filter((l) => l.id !== 'lesson-locked-mixed') }
              : t,
          ),
        }),
      },
      {
        name: 'move completed lesson to another topic',
        op: (p) => {
          const moved = p.topics[1]?.lessons[0];
          if (moved === undefined) return p;
          return {
            ...p,
            version: p.version + 1,
            topics: p.topics.map((t) => {
              if (t.id === 'topic-locked') {
                return { ...t, lessons: [...t.lessons, { ...moved, order: 9 }] };
              }
              if (t.id === 'topic-mixed') {
                return { ...t, lessons: t.lessons.filter((l) => l.id !== moved.id) };
              }
              return t;
            }),
          };
        },
      },
    ];

    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const initialText = `${JSON.stringify(basePlan, null, 2)}\n`;
      await writeFile(filePath, initialText, 'utf8');
      syncPlan(db, basePlan);
      const beforeDb = snapshotDb(raw, 'course-1');

      for (const testCase of cases) {
        let caught: unknown;
        try {
          await applyPlanOperation({
            db,
            path: filePath,
            courseId: 'course-1',
            operation: testCase.op,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, testCase.name).toBeInstanceOf(PlanError);
        if (caught instanceof PlanError) {
          expect(caught.code, testCase.name).toBe('locked_item');
          expectNoAbsPath(caught.message, filePath, tmpDir);
          expect(caught.message).not.toContain('Secret');
          expect(caught.message).not.toContain('Altered');
        }
        expect(await readFile(filePath, 'utf8'), testCase.name).toBe(initialText);
        expect(snapshotDb(raw, 'course-1'), testCase.name).toEqual(beforeDb);
      }
    });
  });

  it('rejects operations that do not raise version when content changes or lower version', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const initialText = `${JSON.stringify(samplePlanFile, null, 2)}\n`;
      await writeFile(filePath, initialText, 'utf8');
      syncPlan(db, samplePlanFile);

      const sameVersionChange = async (): Promise<unknown> => {
        try {
          await applyPlanOperation({
            db,
            path: filePath,
            courseId: 'course-1',
            operation: (p) => ({
              ...p,
              topics: p.topics.map((t) => (t.id === 'topic-3' ? { ...t, title: 'Renamed' } : t)),
            }),
          });
          return undefined;
        } catch (err) {
          return err;
        }
      };

      const errSame = await sameVersionChange();
      expect(errSame).toBeInstanceOf(PlanError);
      if (errSame instanceof PlanError) {
        expect(errSame.code).toBe('conflict');
        expectNoAbsPath(errSame.message, filePath, tmpDir);
      }
      expect(await readFile(filePath, 'utf8')).toBe(initialText);
      assertDbMatchesPlan(raw, samplePlanFile);

      let errLower: unknown;
      try {
        await applyPlanOperation({
          db,
          path: filePath,
          courseId: 'course-1',
          operation: (p) => ({
            ...p,
            version: p.version - 1,
          }),
        });
      } catch (err) {
        errLower = err;
      }
      expect(errLower).toBeInstanceOf(PlanError);
      if (errLower instanceof PlanError) {
        expect(errLower.code).toBe('conflict');
        expectNoAbsPath(errLower.message, filePath, tmpDir);
      }
      expect(await readFile(filePath, 'utf8')).toBe(initialText);
      assertDbMatchesPlan(raw, samplePlanFile);
    });
  });

  it('protects locked DB rows in syncPlan and allows syncing a file ahead of the DB', () => {
    withMigratedDb(({ raw, db }) => {
      syncPlan(db, samplePlanFile, { now: new Date('2026-12-10T10:00:00.000Z') });

      const missingTopic: CoursePlanFile = {
        ...samplePlanFile,
        version: 3,
        topics: samplePlanFile.topics.filter((t) => t.id !== 'topic-1'),
      };
      const unlockedTopic: CoursePlanFile = {
        ...samplePlanFile,
        version: 3,
        topics: samplePlanFile.topics.map((t) =>
          t.id === 'topic-1' ? { ...t, status: 'pending', locked: false } : t,
        ),
      };
      const changedStatusLesson: CoursePlanFile = {
        ...samplePlanFile,
        version: 3,
        topics: samplePlanFile.topics.map((t) =>
          t.id === 'topic-1'
            ? {
                ...t,
                lessons: t.lessons.map((l) =>
                  l.id === 'plan-lesson-1' ? { ...l, status: 'skipped', locked: true } : l,
                ),
              }
            : t,
        ),
      };
      const reparentedLesson: CoursePlanFile = {
        ...samplePlanFile,
        version: 3,
        topics: samplePlanFile.topics.map((t) => {
          if (t.id === 'topic-1') {
            return { ...t, lessons: [] };
          }
          if (t.id === 'topic-3') {
            const moved = samplePlanFile.topics[0]?.lessons[0];
            return moved !== undefined
              ? { ...t, lessons: [...t.lessons, { ...moved, order: 5 }] }
              : t;
          }
          return t;
        }),
      };

      for (const badPlan of [missingTopic, unlockedTopic, changedStatusLesson, reparentedLesson]) {
        let caught: unknown;
        try {
          syncPlan(db, badPlan);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(PlanError);
        if (caught instanceof PlanError) {
          expect(caught.code).toBe('locked_item');
        }
        assertDbMatchesPlan(raw, samplePlanFile);
      }

      // Recovery: file one version ahead of DB with more locked items succeeds.
      const ahead = completeLesson(
        completeLesson(samplePlanFile, 'plan-lesson-2', { lessonId: 'lesson-2' }),
        'plan-lesson-3',
        { lessonId: 'lesson-3' },
      );
      const report = syncPlan(db, ahead, { now: new Date('2026-12-11T10:00:00.000Z') });
      expect(report.unchanged).toBe(false);
      assertDbMatchesPlan(raw, ahead);
    });
  });

  it('reports deadlinesOutdated on early return and when only source differs, without writing', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');
      const planWithSourceMismatch: CoursePlanFile = {
        ...samplePlanFile,
        deadlines: [
          ...samplePlanFile.deadlines,
          {
            id: 'dl-source-diff',
            title: 'Quiz 1',
            kind: 'quiz',
            source: 'manual',
            dueDate: '2027-01-15',
          },
        ],
      };
      const fileText = `${JSON.stringify(planWithSourceMismatch, null, 2)}\n`;
      await writeFile(filePath, fileText, 'utf8');

      // Seed both Moodle deadlines in DB: dl-hw1 has a different date; dl-source-diff differs only by source.
      raw
        .prepare(
          `INSERT INTO deadlines (id, course_id, title, kind, source, external_id, due_at, created_at, updated_at)
           VALUES ('dl-hw1', 'course-1', 'Assignment 1', 'assignment', 'moodle', 'ext-1', '2027-01-19T12:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
                  ('dl-source-diff', 'course-1', 'Quiz 1', 'quiz', 'moodle', 'ext-2', '2027-01-15T12:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
                  ('dl-moodle-extra', 'course-1', 'Extra Moodle', 'other', 'moodle', 'ext-3', '2027-02-10T12:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
        )
        .run();

      const synced = syncPlan(db, planWithSourceMismatch);
      expect(synced.deadlinesOutdated).toEqual(['dl-hw1', 'dl-source-diff']);
      expect(synced.deadlinesPreserved).toEqual(['dl-moodle-extra']);

      const beforeChanges = readTotalChanges(raw);
      const noOp = await applyPlanOperation({
        db,
        path: filePath,
        courseId: 'course-1',
        operation: (p) => p,
      });
      expect(noOp.changed).toBe(false);
      expect(noOp.report.unchanged).toBe(true);
      expect(noOp.report.deadlinesOutdated).toEqual(['dl-hw1', 'dl-source-diff']);
      expect(noOp.report.deadlinesPreserved).toEqual(['dl-moodle-extra']);
      expect(readTotalChanges(raw)).toBe(beforeChanges);
      expect(await readFile(filePath, 'utf8')).toBe(fileText);
    });
  });

  it('savePlan handles create, replace, version conflicts, concurrent create, invalid file, locked DB rows, and failed commit', async () => {
    await withMigratedDbAsync(async ({ raw, db }) => {
      const filePath = path.join(tmpDir, 'plan.json');

      // Wrong expectedVersion on missing file.
      let missingConflict: unknown;
      try {
        await savePlan({
          db,
          path: filePath,
          courseId: 'course-1',
          plan: samplePlanFile,
          expectedVersion: 1,
        });
      } catch (err) {
        missingConflict = err;
      }
      expect(missingConflict).toBeInstanceOf(PlanError);
      if (missingConflict instanceof PlanError) {
        expect(missingConflict.code).toBe('conflict');
        expectNoAbsPath(missingConflict.message, filePath, tmpDir);
      }
      expect(existsSync(filePath)).toBe(false);

      // Failed commit on creation removes the newly created file and rolls back DB.
      const failCommitDb = wrapPlanDatabase(raw, {
        failCommit() {
          return true;
        },
      });
      await expect(
        savePlan({
          db: failCommitDb,
          path: filePath,
          courseId: 'course-1',
          plan: samplePlanFile,
          expectedVersion: null,
        }),
      ).rejects.toThrow('simulated commit failure');
      expect(existsSync(filePath)).toBe(false);
      expect(
        raw.prepare('SELECT version FROM course_plan WHERE course_id = ?').get('course-1'),
      ).toBeUndefined();

      // Create succeeds.
      const created = await savePlan({
        db,
        path: filePath,
        courseId: 'course-1',
        plan: samplePlanFile,
        expectedVersion: null,
        planRelPath: 'plan.json',
      });
      expect(created.created).toBe(true);
      expect(created.changed).toBe(true);
      assertDbMatchesPlan(raw, samplePlanFile);

      // Wrong expectedVersion (null or stale) on existing file.
      for (const expectedVersion of [null, 1] as const) {
        let caught: unknown;
        try {
          await savePlan({
            db,
            path: filePath,
            courseId: 'course-1',
            plan: { ...samplePlanFile, version: 3 },
            expectedVersion,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(PlanError);
        if (caught instanceof PlanError) {
          expect(caught.code).toBe('conflict');
          expectNoAbsPath(caught.message, filePath, tmpDir);
        }
      }

      // Replace succeeds when expectedVersion matches and locked items stay intact.
      const nextPlan = completeLesson(samplePlanFile, 'plan-lesson-2', { lessonId: 'lesson-2' });
      const replaced = await savePlan({
        db,
        path: filePath,
        courseId: 'course-1',
        plan: nextPlan,
        expectedVersion: samplePlanFile.version,
      });
      expect(replaced.created).toBe(false);
      expect(replaced.changed).toBe(true);
      assertDbMatchesPlan(raw, nextPlan);
      const loadedReplaced = await loadPlan(filePath, { courseId: 'course-1' });
      expect(loadedReplaced.ok).toBe(true);
      if (loadedReplaced.ok) {
        expect(loadedReplaced.plan).toEqual(nextPlan);
      }

      // Invalid existing file is never overwritten and throws its load error.
      await writeFile(filePath, '{ broken json', 'utf8');
      let invalidErr: unknown;
      try {
        await savePlan({
          db,
          path: filePath,
          courseId: 'course-1',
          plan: nextPlan,
          expectedVersion: nextPlan.version,
        });
      } catch (err) {
        invalidErr = err;
      }
      expect(invalidErr).toBeInstanceOf(PlanError);
      if (invalidErr instanceof PlanError) {
        expect(invalidErr.code).toBe('invalid_json');
        expectNoAbsPath(invalidErr.message, filePath, tmpDir);
      }
      expect(await readFile(filePath, 'utf8')).toBe('{ broken json');

      // Creating when DB already has locked items missing from the plan fails with locked_item and creates no file.
      await rm(filePath);
      const withoutLocked: CoursePlanFile = {
        ...samplePlanFile,
        version: 1,
        topics: samplePlanFile.topics.filter((t) => t.id !== 'topic-1'),
      };
      let dbLockErr: unknown;
      try {
        await savePlan({
          db,
          path: filePath,
          courseId: 'course-1',
          plan: withoutLocked,
          expectedVersion: null,
        });
      } catch (err) {
        dbLockErr = err;
      }
      expect(dbLockErr).toBeInstanceOf(PlanError);
      if (dbLockErr instanceof PlanError) {
        expect(dbLockErr.code).toBe('locked_item');
      }
      expect(existsSync(filePath)).toBe(false);

      // File appeared meanwhile during create: conflict preserves concurrent file and rolls back DB.
      const racedPath = path.join(tmpDir, 'race-plan.json');
      const racedPlan: CoursePlanFile = {
        ...nextPlan,
        version: nextPlan.version + 1,
        topics: [
          ...nextPlan.topics,
          {
            id: 'topic-raced',
            title: 'Raced topic',
            conceptIds: [],
            order: 9,
            status: 'pending',
            locked: false,
            lessons: [],
          },
        ],
      };
      const concurrentText = `${JSON.stringify({ ...samplePlanFile, version: 77 }, null, 2)}\n`;
      let wroteConcurrent = false;
      const racingDb: PlanDb = {
        prepare(sql: string): PlanStatement {
          const stmt = db.prepare(sql);
          return {
            run(...params: SqlValue[]) {
              return stmt.run(...params);
            },
            get(...params: SqlValue[]) {
              return stmt.get(...params);
            },
            all(...params: SqlValue[]) {
              if (!wroteConcurrent && sql.includes('FROM plan_items')) {
                wroteConcurrent = true;
                writeFileSync(racedPath, concurrentText, 'utf8');
              }
              return stmt.all(...params);
            },
          };
        },
        transaction<TResult>(fn: () => TResult): PlanTransaction<TResult> {
          return db.transaction(fn);
        },
      };

      let raceErr: unknown;
      try {
        await savePlan({
          db: racingDb,
          path: racedPath,
          courseId: 'course-1',
          plan: racedPlan,
          expectedVersion: null,
        });
      } catch (err) {
        raceErr = err;
      }
      expect(raceErr).toBeInstanceOf(PlanError);
      if (raceErr instanceof PlanError) {
        expect(raceErr.code).toBe('conflict');
        expectNoAbsPath(raceErr.message, racedPath, tmpDir);
      }
      expect(await readFile(racedPath, 'utf8')).toBe(concurrentText);
      // DB writes for `racedPlan` were rolled back.
      assertDbMatchesPlan(raw, nextPlan);
    });
  });

  it('passes the locked guard for every exported operation on a plan with mixed locked items', async () => {
    const mixedPlan: CoursePlanFile = {
      schemaVersion: 1,
      courseId: 'course-1',
      version: 1,
      deadlines: [],
      topics: [
        {
          id: 'topic-locked',
          title: 'Locked Topic',
          conceptIds: [],
          order: 0,
          status: 'done',
          locked: true,
          lessons: [
            {
              id: 'l-locked',
              title: 'Locked Lesson',
              conceptIds: [],
              order: 0,
              status: 'done',
              locked: true,
            },
          ],
        },
        {
          id: 'topic-mixed',
          title: 'Mixed Topic',
          conceptIds: [],
          order: 2,
          status: 'pending',
          locked: false,
          lessons: [
            {
              id: 'l-pending-1',
              title: 'Pending 1',
              conceptIds: [],
              order: 0,
              status: 'pending',
              locked: false,
            },
            {
              id: 'l-done-mid',
              title: 'Done Mid',
              conceptIds: [],
              order: 3,
              status: 'done',
              locked: true,
            },
            {
              id: 'l-skipped-2',
              title: 'Skipped 2',
              conceptIds: [],
              order: 5,
              status: 'skipped',
              locked: false,
            },
            {
              id: 'l-pending-3',
              title: 'Pending 3',
              conceptIds: [],
              order: 7,
              status: 'pending',
              locked: false,
            },
          ],
        },
        {
          id: 'topic-empty',
          title: 'Empty Topic',
          conceptIds: [],
          order: 5,
          status: 'pending',
          locked: false,
          lessons: [],
        },
        {
          id: 'topic-skipped',
          title: 'Skipped Topic',
          conceptIds: [],
          order: 8,
          status: 'skipped',
          locked: false,
          skippedReason: 'Optional',
          lessons: [],
        },
      ],
    };

    const ops: readonly ((p: CoursePlanFile) => CoursePlanFile)[] = [
      (p) => reorderTopics(p, ['topic-locked', 'topic-empty', 'topic-mixed', 'topic-skipped']),
      (p) => moveTopic(p, 'topic-mixed', 3),
      (p) =>
        reorderLessons(p, 'topic-mixed', [
          'l-pending-3',
          'l-done-mid',
          'l-pending-1',
          'l-skipped-2',
        ]),
      (p) => moveLesson(p, 'l-pending-1', 3),
      (p) => skipTopic(p, 'topic-mixed', 'Pause'),
      (p) => unskipTopic(p, 'topic-skipped'),
      (p) => skipLesson(p, 'l-pending-1'),
      (p) => unskipLesson(p, 'l-skipped-2'),
      (p) => completeLesson(p, 'l-pending-1', { lessonId: 'inst-1' }),
      (p) => completeTopic(p, 'topic-empty'),
    ];

    for (const op of ops) {
      await withMigratedDbAsync(async ({ raw, db }) => {
        const filePath = path.join(tmpDir, 'mixed-plan.json');
        await writeFile(filePath, `${JSON.stringify(mixedPlan, null, 2)}\n`, 'utf8');
        syncPlan(db, mixedPlan);
        const res = await applyPlanOperation({
          db,
          path: filePath,
          courseId: 'course-1',
          operation: op,
        });
        expect(res.changed).toBe(true);
        assertDbMatchesPlan(raw, res.plan);
      });
    }
  });
});
