import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as NodeSqlite from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import * as publicContracts from '../index.js';
import { MaterialKind } from '../material.js';
import { Confidence } from '../learning.js';
import { HintLevel } from '../lesson.js';
import { SearchMaterialsInput } from '../mcp.js';
import {
  ConceptEdgeRow,
  ConceptRow,
  CoursePlanRow,
  CourseRow,
  DeadlineRow,
  EvidenceRow,
  IsoTimestamp,
  LATEST_SCHEMA_VERSION,
  LessonRow,
  MIGRATIONS,
  MaterialFileRow,
  MaterialRow,
  MaterialSourceRow,
  MemoryStateRow,
  MisconceptionRow,
  PlanItemRow,
  ReviewItemPayload,
  ReviewItemRow,
  ReviewLogRow,
  SCHEMA_VERSION_PRAGMA,
  SeriesCacheRow,
  SourceStateRow,
  SyncStateRow,
  dbRowSchemas,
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
const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations');

const EXPECTED_TABLES = [
  'courses',
  'materials',
  'materials_fts',
  'concepts',
  'concept_edges',
  'deadlines',
  'course_plan',
  'plan_items',
  'lessons',
  'evidence',
  'memory_state',
  'misconceptions',
  'review_items',
  'review_log',
  'sync_state',
  'series_cache',
  'material_files',
  'material_sources',
  'source_state',
] as const;

const INVALID_TIMESTAMPS = [
  '2026-12-30',
  '2026-12-30T10:00:00Z',
  '2026-12-30T10:00:00.000+02:00',
  '2026-12-30T10:00:00+02:00Z',
  '2026-12-30T10:00:00.00Z',
  '2026-12-30T10:00:00.0000Z',
] as const;

function openDb(): SqliteDatabase {
  if (!sqlite) {
    throw new Error('node:sqlite is unavailable');
  }
  const db = new sqlite.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

function applyAllMigrations(
  db: SqliteDatabase,
  from = 0,
  to: number = LATEST_SCHEMA_VERSION,
): void {
  for (const migration of MIGRATIONS.filter((m) => m.version > from && m.version <= to)) {
    const sql = readFileSync(resolve(migrationsDir, migration.filename), 'utf8');
    db.exec('BEGIN;');
    try {
      db.exec(sql);
      db.exec(`PRAGMA ${SCHEMA_VERSION_PRAGMA} = ${String(migration.version)};`);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}

function withMigratedDb(run: (db: SqliteDatabase) => void): void {
  const db = openDb();
  try {
    applyAllMigrations(db);
    run(db);
  } finally {
    db.close();
  }
}

function assertFtsIntegrity(db: SqliteDatabase): void {
  db.exec("INSERT INTO materials_fts(materials_fts, rank) VALUES('integrity-check', 1);");
}

function readStringColumn(row: Record<string, unknown> | undefined, key: string): string {
  const value = row?.[key];
  if (typeof value !== 'string') {
    throw new Error(`expected string column "${key}"`);
  }
  return value;
}

function readNumberColumn(row: Record<string, unknown> | undefined, key: string): number {
  const value = row?.[key];
  if (typeof value !== 'number') {
    throw new Error(`expected numeric column "${key}"`);
  }
  return value;
}

function seedCourseAndConcept(db: SqliteDatabase): void {
  db.prepare('INSERT INTO courses (id, title) VALUES (?, ?)').run('course-a', 'Course A');
  db.prepare('INSERT INTO concepts (course_id, id, title) VALUES (?, ?, ?)').run(
    'course-a',
    'concept-1',
    'Concept One',
  );
  db.prepare('INSERT INTO concepts (course_id, id, title) VALUES (?, ?, ?)').run(
    'course-a',
    'concept-2',
    'Concept Two',
  );
}

describe('migration registry and row schema exports', () => {
  it('numbers migrations sequentially starting at 1', () => {
    expect(MIGRATIONS.length).toBeGreaterThan(0);
    for (const [index, migration] of MIGRATIONS.entries()) {
      expect(migration.version).toBe(index + 1);
      expect(migration.filename.startsWith(String(migration.version).padStart(4, '0'))).toBe(true);
    }
    expect(LATEST_SCHEMA_VERSION).toBe(MIGRATIONS.length);
  });

  it('exports zod row schemas for all 19 tables without leaking *Placeholder symbols', () => {
    expect(Object.keys(dbRowSchemas).sort()).toEqual([...EXPECTED_TABLES].sort());
    const leaked = Object.keys(publicContracts).filter((key) => key.endsWith('Placeholder'));
    expect(leaked).toEqual([]);
  });

  it('does not leak removed internal DB enum aliases while exposing real CONTRACT-05 names', () => {
    const internalOnly = ['ConceptStatus', 'VerdictKind', 'ConfidenceLevel'] as const;
    const leaked = internalOnly.filter((name) => name in publicContracts);
    expect(leaked).toEqual([]);

    const publicContract05 = [
      'ConceptState',
      'PlanItemStatus',
      'LessonStatus',
      'VerdictStatus',
      'Confidence',
      'HintLevel',
      'ReviewFormat',
      'LessonTemplate',
      'MicroTask',
      'Verdict',
      'ConceptsFile',
      'CoursePlanFile',
      'ReviewItem',
    ] as const;
    for (const name of publicContract05) {
      expect(name in publicContracts, `${name} should be exported from @tutor/contracts`).toBe(
        true,
      );
    }
  });

  it('shares a single MaterialKind enum across material.ts, mcp.ts, and MaterialRow', () => {
    expect(MaterialKind.options).toEqual([
      'slide',
      'transcript',
      'assignment',
      'note',
      'syllabus',
      'other',
    ]);
    expect(
      SearchMaterialsInput.safeParse({
        query: 'syllabus',
        kinds: ['slide', 'transcript', 'assignment', 'note', 'syllabus', 'other'],
      }).success,
    ).toBe(true);

    const base = {
      id: 1,
      course_id: 'course-a',
      kind: 'syllabus',
      page_number: 1,
      title: 'Syllabus',
      content_text: 'content',
      source_url: null,
      sha256: null,
      transcript_status: null,
      metadata_json: '{}',
      created_at: '2026-12-21T08:30:00.000Z',
      updated_at: '2026-12-21T08:30:00.000Z',
    };
    expect(MaterialRow.safeParse({ ...base, rel_path: 'syllabus.pdf' }).success).toBe(true);
    expect(MaterialRow.safeParse({ ...base, rel_path: '../secret.pdf' }).success).toBe(false);
    expect(MaterialRow.safeParse({ ...base, rel_path: '/abs/deck1.pdf' }).success).toBe(false);
    expect(MaterialRow.safeParse({ ...base, rel_path: 'file:///etc/passwd' }).success).toBe(false);
    expect(MaterialRow.safeParse({ ...base, rel_path: 'slides/deck1.pdf', extra: 1 }).success).toBe(
      false,
    );
  });

  it('aligns confidence and hint-level enums with CONTRACT-04 and CONTRACT-05', () => {
    expect(Confidence.options).toEqual(['confident', 'unsure', 'guessing']);
    expect(Confidence.safeParse('sure').success).toBe(false);
    expect(Confidence.safeParse('guess').success).toBe(false);

    expect(HintLevel.options).toEqual(['none', 'hint', 'direction', 'solved_step']);
    expect(HintLevel.safeParse(0).success).toBe(false);
    expect(HintLevel.safeParse(3).success).toBe(false);
  });

  it('enforces exact ISO-8601 UTC millisecond timestamps in zod', () => {
    expect(IsoTimestamp.safeParse('2026-12-21T08:30:00.000Z').success).toBe(true);
    for (const bad of INVALID_TIMESTAMPS) {
      expect(IsoTimestamp.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('validates review_items payload_json per check_type and estimated_seconds bounds', () => {
    const base = {
      id: 'ri-1',
      course_id: 'course-a',
      concept_id: 'concept-1',
      format: 'predict',
      prompt: 'Check question',
      estimated_seconds: 60,
      source_lesson_id: null,
      created_at: '2026-12-21T08:30:00.000Z',
      updated_at: '2026-12-21T08:30:00.000Z',
    };

    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: JSON.stringify({
          unit: '%',
          expectedAnswer: { check: 'number', value: 4.5 },
        }),
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: JSON.stringify({
          unit: '%',
          tolerance: 0.05,
          expectedAnswer: { check: 'number', value: 4.5 },
        }),
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: JSON.stringify({
          tolerance: -0.1,
          expectedAnswer: { check: 'number', value: 4.5 },
        }),
      }).success,
    ).toBe(false);
    expect(
      ReviewItemPayload.safeParse({
        check: 'number',
        tolerance: 0,
        expectedAnswer: { check: 'number', value: 4.5 },
      }).success,
    ).toBe(true);
    expect(
      ReviewItemPayload.safeParse({
        check: 'number',
        tolerance: -1,
        expectedAnswer: { check: 'number', value: 4.5 },
      }).success,
    ).toBe(false);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: '{}',
      }).success,
    ).toBe(false);

    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'direction',
        payload_json: JSON.stringify({
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: 'right' },
        }),
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'direction',
        payload_json: JSON.stringify({
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: 'up' },
        }),
      }).success,
    ).toBe(false);

    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'choice',
        payload_json: JSON.stringify({
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: 'a' },
        }),
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'choice',
        payload_json: JSON.stringify({
          options: [
            { id: 'a', label: 'A' },
            { id: 'a', label: 'Dup' },
          ],
          expectedAnswer: { check: 'choice', optionId: 'a' },
        }),
      }).success,
    ).toBe(false);

    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: '{}',
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: JSON.stringify({ expectedAnswer: { check: 'number', value: 1 } }),
      }).success,
    ).toBe(false);

    // Mismatched check discriminator and reserved row keys are rejected.
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: JSON.stringify({
          check: 'choice',
          expectedAnswer: { check: 'number', value: 1 },
        }),
      }).success,
    ).toBe(false);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'number',
        payload_json: JSON.stringify({
          id: 'override',
          expectedAnswer: { check: 'number', value: 1 },
        }),
      }).success,
    ).toBe(false);

    // estimated_seconds bounds: 10..600.
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: '{}',
        estimated_seconds: 9,
      }).success,
    ).toBe(false);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: '{}',
        estimated_seconds: 10,
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: '{}',
        estimated_seconds: 600,
      }).success,
    ).toBe(true);
    expect(
      ReviewItemRow.safeParse({
        ...base,
        check_type: 'freehand',
        payload_json: '{}',
        estimated_seconds: 601,
      }).success,
    ).toBe(false);

    expect(
      ReviewItemPayload.safeParse({
        check: 'direction',
        directions: ['up', 'down'],
        expectedAnswer: { check: 'direction', value: 'up' },
      }).success,
    ).toBe(true);
    expect(
      ReviewItemPayload.safeParse({
        check: 'direction',
        directions: ['up', 'up'],
        expectedAnswer: { check: 'direction', value: 'up' },
      }).success,
    ).toBe(false);
  });

  it('aligns entity id formats with CONTRACT-04', () => {
    const ts = '2026-12-21T08:30:00.000Z';
    expect(
      CourseRow.safeParse({
        id: 'bad id!',
        title: 'Bad',
        moodle_course_id: null,
        syllabus_rel_path: null,
        created_at: ts,
        updated_at: ts,
      }).success,
    ).toBe(false);

    expect(
      ConceptRow.safeParse({
        course_id: 'course-a',
        id: 'UpperCaseBad',
        title: 'Bad',
        description: '',
        status: 'new',
        understanding: 0,
        manual_override: null,
        sources_json: '[]',
        created_at: ts,
        updated_at: ts,
      }).success,
    ).toBe(false);

    expect(
      LessonRow.safeParse({
        id: 'les-1',
        course_id: 'course-a',
        plan_item_id: null,
        template_id: 'default',
        title: 'Lesson',
        status: 'active',
        current_stage: 'Bad Stage',
        provider_id: null,
        lesson_rel_path: null,
        summary_text: null,
        started_at: ts,
        ended_at: null,
        updated_at: ts,
      }).success,
    ).toBe(false);
  });
});

if (!sqlite) {
  if (isCi) {
    it('requires node:sqlite in CI', () => {
      throw new Error(
        'node:sqlite is unavailable in CI (requires Node >= 22.13); refusing to skip SQLite schema tests.',
      );
    });
  } else {
    it.skip('node:sqlite is unavailable in this Node runtime (requires Node >= 22.13)', () => {});
  }
}

describe.skipIf(!sqlite)('SQLite schema (node:sqlite)', () => {
  it('applies all migrations to an empty database and creates expected tables and indexes', () => {
    withMigratedDb((db) => {
      const versionRow = db.prepare(`PRAGMA ${SCHEMA_VERSION_PRAGMA}`).get();
      expect(versionRow?.[SCHEMA_VERSION_PRAGMA]).toBe(LATEST_SCHEMA_VERSION);

      const tableRows = db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table'
             AND name NOT LIKE 'sqlite_%'
             AND name NOT LIKE 'materials_fts_%'`,
        )
        .all();
      const tableNames = tableRows.map((row) => readStringColumn(row, 'name')).sort();
      expect(tableNames).toEqual([...EXPECTED_TABLES].sort());

      const indexRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all()
        .map((row) => readStringColumn(row, 'name'));
      expect(indexRows).toContain('idx_deadlines_due');
      expect(indexRows).toContain('idx_memory_state_due_all');
    });
  });

  it('enforces foreign keys and cascades deletes', () => {
    withMigratedDb((db) => {
      expect(() => {
        db.prepare(
          "INSERT INTO materials (course_id, kind, rel_path, title) VALUES ('missing', 'note', 'notes/a.md', 'A')",
        ).run();
      }).toThrow();

      seedCourseAndConcept(db);
      db.prepare(
        "INSERT INTO concept_edges (course_id, concept_id, prerequisite_id) VALUES ('course-a', 'concept-2', 'concept-1')",
      ).run();
      db.prepare(
        "INSERT INTO memory_state (course_id, concept_id, due) VALUES ('course-a', 'concept-1', '2026-12-22T08:00:00.000Z')",
      ).run();

      // Cannot link across courses or create self-loop.
      expect(() => {
        db.prepare(
          "INSERT INTO concept_edges (course_id, concept_id, prerequisite_id) VALUES ('course-a', 'concept-1', 'concept-1')",
        ).run();
      }).toThrow();

      db.prepare("DELETE FROM courses WHERE id = 'course-a'").run();
      expect(db.prepare('SELECT COUNT(*) AS cnt FROM concepts').get()?.['cnt']).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS cnt FROM concept_edges').get()?.['cnt']).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS cnt FROM memory_state').get()?.['cnt']).toBe(0);
    });
  });

  it('keeps materials_fts synchronized and passes integrity-check on insert, id update, upsert, and delete', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);
      const insert = db.prepare(
        `INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insert.run(
        'course-a',
        'slide',
        'slides/lecture1.pdf',
        1,
        'Ринкова рівновага',
        'Еластичність попиту і elasticity analysis for policy shifts.',
      );
      assertFtsIntegrity(db);

      const search = (query: string): string[] =>
        db
          .prepare(
            `SELECT m.rel_path
             FROM materials_fts
             JOIN materials m ON m.id = materials_fts.rowid
             WHERE materials_fts MATCH ?`,
          )
          .all(query)
          .map((row) => readStringColumn(row, 'rel_path'));

      expect(search('еластичність')).toEqual(['slides/lecture1.pdf']);
      expect(search('elasticity')).toEqual(['slides/lecture1.pdf']);
      expect(search('рівновага')).toEqual(['slides/lecture1.pdf']);

      // Update indexed text: old term disappears, new term matches.
      db.prepare('UPDATE materials SET content_text = ? WHERE rel_path = ?').run(
        'Монетарна політика і inflation targeting.',
        'slides/lecture1.pdf',
      );
      assertFtsIntegrity(db);
      expect(search('elasticity')).toEqual([]);
      expect(search('inflation')).toEqual(['slides/lecture1.pdf']);

      // Non-indexed column update preserves search results and integrity.
      db.prepare('UPDATE materials SET sha256 = ? WHERE rel_path = ?').run(
        'abc123',
        'slides/lecture1.pdf',
      );
      assertFtsIntegrity(db);
      expect(search('inflation')).toEqual(['slides/lecture1.pdf']);

      // Update of primary key `id` removes old rowid from FTS and indexes the new one.
      const originalId = readNumberColumn(
        db.prepare('SELECT id FROM materials WHERE rel_path = ?').get('slides/lecture1.pdf'),
        'id',
      );
      const newId = originalId + 100;
      db.prepare('UPDATE materials SET id = ? WHERE id = ?').run(newId, originalId);
      assertFtsIntegrity(db);
      expect(search('inflation')).toEqual(['slides/lecture1.pdf']);
      const staleRows = db
        .prepare('SELECT rowid FROM materials_fts WHERE rowid = ?')
        .all(originalId);
      expect(staleRows).toEqual([]);

      // Upsert via ON CONFLICT DO UPDATE (paged material) keeps FTS clean without ghosts.
      db.prepare(
        `INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text)
         VALUES ('course-a', 'slide', 'slides/lecture1.pdf', 1, 'Оновлена лекція', 'equilibrium adjustment')
         ON CONFLICT (course_id, rel_path, page_number) WHERE page_number IS NOT NULL
         DO UPDATE SET title = excluded.title, content_text = excluded.content_text`,
      ).run();
      assertFtsIntegrity(db);
      expect(search('inflation')).toEqual([]);
      expect(search('equilibrium')).toEqual(['slides/lecture1.pdf']);

      // Upsert via ON CONFLICT DO UPDATE (unpaged material) keeps FTS clean without ghosts.
      insert.run('course-a', 'syllabus', 'syllabus.pdf', null, 'Силабус', 'initial syllabus');
      assertFtsIntegrity(db);
      db.prepare(
        `INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text)
         VALUES ('course-a', 'syllabus', 'syllabus.pdf', NULL, 'Силабус v2', 'updated curriculum')
         ON CONFLICT (course_id, rel_path) WHERE page_number IS NULL
         DO UPDATE SET title = excluded.title, content_text = excluded.content_text`,
      ).run();
      assertFtsIntegrity(db);
      expect(search('initial')).toEqual([]);
      expect(search('curriculum')).toEqual(['syllabus.pdf']);

      // Direct delete removes FTS entry and preserves integrity.
      db.prepare('DELETE FROM materials WHERE rel_path = ?').run('slides/lecture1.pdf');
      assertFtsIntegrity(db);
      expect(search('equilibrium')).toEqual([]);

      // Cascade delete from courses also removes FTS entry and preserves integrity.
      db.prepare("DELETE FROM courses WHERE id = 'course-a'").run();
      assertFtsIntegrity(db);
      expect(search('curriculum')).toEqual([]);
    });
  });

  it('enforces uniqueness on paged and unpaged materials', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);
      const insert = db.prepare(
        `INSERT INTO materials (course_id, kind, rel_path, page_number, title)
         VALUES ('course-a', ?, ?, ?, ?)`,
      );
      insert.run('note', 'notes/n1.md', null, 'Note 1');
      expect(() => insert.run('note', 'notes/n1.md', null, 'Note 1 dup')).toThrow();

      insert.run('slide', 'slides/s1.pdf', 1, 'Page 1');
      insert.run('slide', 'slides/s1.pdf', 2, 'Page 2');
      expect(() => insert.run('slide', 'slides/s1.pdf', 1, 'Page 1 dup')).toThrow();
    });
  });

  it('rejects invalid enums, JSON payloads, strict timestamps, and numeric bounds', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);

      expect(() => {
        db.prepare(
          "INSERT INTO concepts (course_id, id, title, status) VALUES ('course-a', 'bad-status', 'X', 'unknown')",
        ).run();
      }).toThrow();

      db.prepare("INSERT INTO course_plan (course_id) VALUES ('course-a')").run();
      expect(() => {
        db.prepare(
          "INSERT INTO plan_items (id, course_id, kind, title, position, status) VALUES ('p1', 'course-a', 'topic', 'T', 0, 'invalid')",
        ).run();
      }).toThrow();
      expect(() => {
        db.prepare(
          "INSERT INTO plan_items (id, course_id, kind, title, position, locked) VALUES ('p2', 'course-a', 'topic', 'T', 0, 2)",
        ).run();
      }).toThrow();
      expect(() => {
        db.prepare(
          "INSERT INTO plan_items (id, course_id, kind, title, position, concept_ids_json) VALUES ('p3', 'course-a', 'topic', 'T', 0, '{not json')",
        ).run();
      }).toThrow();

      // Rejects old confidence/hint vocabulary and invalid verdict.
      expect(() => {
        db.prepare(
          `INSERT INTO evidence (course_id, concept_id, verdict, confidence, hint_level, checked_by, score_delta)
           VALUES ('course-a', 'concept-1', 'wrong', 'sure', 'none', 'code', -15)`,
        ).run();
      }).toThrow();
      expect(() => {
        db.prepare(
          `INSERT INTO evidence (course_id, concept_id, verdict, confidence, hint_level, checked_by, score_delta)
           VALUES ('course-a', 'concept-1', 'wrong', 'confident', '0', 'code', -15)`,
        ).run();
      }).toThrow();
      expect(() => {
        db.prepare(
          `INSERT INTO evidence (course_id, concept_id, verdict, confidence, hint_level, checked_by, score_delta)
           VALUES ('course-a', 'concept-1', 'maybe', 'confident', 'none', 'code', 10)`,
        ).run();
      }).toThrow();

      expect(() => {
        db.prepare(
          `INSERT INTO review_log (course_id, concept_id, verdict, confidence, rating, checked_by)
           VALUES ('course-a', 'concept-1', 'wrong', 'guess', 1, 'code')`,
        ).run();
      }).toThrow();

      // Rejects invalid deadline source and non-canonical timestamps.
      expect(() => {
        db.prepare(
          `INSERT INTO deadlines (id, course_id, title, kind, source, due_at)
           VALUES ('d1', 'course-a', 'Exam', 'midterm', 'email', '2026-12-30T10:00:00.000Z')`,
        ).run();
      }).toThrow();
      for (const [index, badTs] of INVALID_TIMESTAMPS.entries()) {
        expect(() => {
          db.prepare(
            `INSERT INTO deadlines (id, course_id, title, kind, source, due_at)
             VALUES (?, 'course-a', 'Exam', 'midterm', 'manual', ?)`,
          ).run(`bad-ts-${String(index)}`, badTs);
        }, badTs).toThrow();
      }
      expect(() => {
        db.prepare(
          `INSERT INTO course_plan (course_id, last_synced_at) VALUES ('course-a', '2026-12-30T10:00:00Z')`,
        ).run();
      }).toThrow();

      // Rejects estimated_seconds outside 10..600.
      expect(() => {
        db.prepare(
          `INSERT INTO review_items (id, course_id, concept_id, format, check_type, prompt, estimated_seconds)
           VALUES ('ri-short', 'course-a', 'concept-1', 'predict', 'freehand', 'Q', 9)`,
        ).run();
      }).toThrow();
      expect(() => {
        db.prepare(
          `INSERT INTO review_items (id, course_id, concept_id, format, check_type, prompt, estimated_seconds)
           VALUES ('ri-long', 'course-a', 'concept-1', 'predict', 'freehand', 'Q', 601)`,
        ).run();
      }).toThrow();

      expect(() => {
        db.prepare(
          `INSERT INTO memory_state (course_id, concept_id, due, state)
           VALUES ('course-a', 'concept-1', '2026-12-22T08:00:00.000Z', 9)`,
        ).run();
      }).toThrow();

      expect(() => {
        db.prepare(
          `INSERT INTO series_cache (source, series_code, country, year_from, year_to, attribution, points_json)
           VALUES ('worldbank', 'inflation', 'ua', 2020, 2024, 'Source', '[]')`,
        ).run();
      }).toThrow();

      expect(() => {
        db.prepare(
          `INSERT INTO series_cache (source, series_code, country, year_from, year_to, attribution, points_json)
           VALUES ('worldbank', 'inflation', 'UA', 2024, 2020, 'Source', '[]')`,
        ).run();
      }).toThrow();
    });
  });

  it('produces rows accepted by every zod row schema', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);
      db.prepare(
        "INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text) VALUES ('course-a', 'slide', 'slides/l1.pdf', 1, 'L1', 'text')",
      ).run();
      db.prepare(
        "INSERT INTO concept_edges (course_id, concept_id, prerequisite_id) VALUES ('course-a', 'concept-2', 'concept-1')",
      ).run();
      db.prepare(
        "INSERT INTO deadlines (id, course_id, title, kind, source, due_at) VALUES ('dl-1', 'course-a', 'Midterm', 'midterm', 'manual', '2027-01-15T09:00:00.000Z')",
      ).run();
      db.prepare(
        "INSERT INTO course_plan (course_id, plan_rel_path) VALUES ('course-a', 'plan.json')",
      ).run();
      db.prepare(
        `INSERT INTO plan_items (id, course_id, kind, title, position, status, locked, deadline_id, concept_ids_json, material_refs_json)
         VALUES ('pi-1', 'course-a', 'topic', 'Topic 1', 0, 'done', 1, 'dl-1', '["concept-1"]', '["slides/l1.pdf"]')`,
      ).run();
      db.prepare(
        `INSERT INTO lessons (id, course_id, plan_item_id, template_id, title, current_stage, lesson_rel_path)
         VALUES ('les-1', 'course-a', 'pi-1', 'default', 'Lesson 1', 'recap', 'lessons/les-1.json')`,
      ).run();
      db.prepare(
        `INSERT INTO evidence (course_id, concept_id, lesson_id, micro_task_id, verdict, confidence, hint_level, checked_by, score_delta, board_frame_id)
         VALUES ('course-a', 'concept-1', 'les-1', 'task-1', 'wrong', 'confident', 'hint', 'code', -15, 'frame-1')`,
      ).run();
      db.prepare(
        `INSERT INTO memory_state (course_id, concept_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review)
         VALUES ('course-a', 'concept-1', '2026-12-23T08:00:00.000Z', 1.5, 5.2, 0, 1, 0, 1, 0, 2, '2026-12-22T08:00:00.000Z')`,
      ).run();
      db.prepare(
        "INSERT INTO misconceptions (course_id, concept_id, evidence_id, summary) VALUES ('course-a', 'concept-1', 1, 'Confused shift and movement')",
      ).run();
      db.prepare(
        `INSERT INTO review_items (id, course_id, concept_id, format, check_type, prompt, payload_json, estimated_seconds, source_lesson_id)
         VALUES ('ri-1', 'course-a', 'concept-1', 'predict', 'direction', 'Which way does the curve shift?', '{"directions":["left","right"],"expectedAnswer":{"check":"direction","value":"right"}}', 45, 'les-1')`,
      ).run();
      db.prepare(
        `INSERT INTO review_log (review_item_id, course_id, concept_id, verdict, confidence, rating, checked_by, duration_ms, fsrs_state_before_json, fsrs_state_after_json)
         VALUES ('ri-1', 'course-a', 'concept-1', 'correct', 'confident', 3, 'code', 12000, '{"state":2}', '{"state":2}')`,
      ).run();
      db.prepare(
        "INSERT INTO sync_state (course_id, source_kind, external_key, status) VALUES ('course-a', 'local_index', 'slides/l1.pdf', 'ok')",
      ).run();
      db.prepare(
        `INSERT INTO series_cache (source, series_code, country, year_from, year_to, attribution, points_json)
         VALUES ('nbu', 'policy_rate', 'UA', 2022, 2025, 'NBU', '[{"year":2024,"value":13.5}]')`,
      ).run();

      expect(CourseRow.parse(db.prepare('SELECT * FROM courses').get()).id).toBe('course-a');
      expect(MaterialRow.parse(db.prepare('SELECT * FROM materials').get()).rel_path).toBe(
        'slides/l1.pdf',
      );
      expect(ConceptRow.parse(db.prepare('SELECT * FROM concepts').get()).status).toBe('new');
      expect(ConceptEdgeRow.parse(db.prepare('SELECT * FROM concept_edges').get()).relation).toBe(
        'prerequisite',
      );
      expect(DeadlineRow.parse(db.prepare('SELECT * FROM deadlines').get()).source).toBe('manual');
      expect(CoursePlanRow.parse(db.prepare('SELECT * FROM course_plan').get()).version).toBe(1);
      expect(PlanItemRow.parse(db.prepare('SELECT * FROM plan_items').get()).locked).toBe(1);
      expect(LessonRow.parse(db.prepare('SELECT * FROM lessons').get()).status).toBe('active');
      expect(EvidenceRow.parse(db.prepare('SELECT * FROM evidence').get()).confidence).toBe(
        'confident',
      );
      expect(MemoryStateRow.parse(db.prepare('SELECT * FROM memory_state').get()).state).toBe(2);
      expect(MisconceptionRow.parse(db.prepare('SELECT * FROM misconceptions').get()).status).toBe(
        'open',
      );
      expect(ReviewItemRow.parse(db.prepare('SELECT * FROM review_items').get()).check_type).toBe(
        'direction',
      );
      expect(ReviewLogRow.parse(db.prepare('SELECT * FROM review_log').get()).rating).toBe(3);
      expect(SyncStateRow.parse(db.prepare('SELECT * FROM sync_state').get()).status).toBe('ok');
      expect(SeriesCacheRow.parse(db.prepare('SELECT * FROM series_cache').get()).country).toBe(
        'UA',
      );
    });
  });
});

describe.skipIf(!sqlite)('migration 0002 (ADR 0017)', () => {
  const tableNames = (db: SqliteDatabase): string[] =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => readStringColumn(row, 'name'))
      .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('materials_fts_'));

  it('moves a version 1 database with data to the new schema without loss', () => {
    const db = openDb();
    try {
      applyAllMigrations(db, 0, 1);
      seedCourseAndConcept(db);
      db.prepare(
        "INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text) VALUES ('course-a', 'slide', 'slides/l1.pdf', 1, 'L1', 'elasticity')",
      ).run();
      const insertSync = db.prepare(
        "INSERT INTO sync_state (course_id, source_kind, external_key, etag_or_hash, remote_modified_at, status, last_error, last_synced_at) VALUES ('course-a', ?, ?, ?, ?, ?, ?, '2026-12-20T10:00:00.000Z')",
      );
      insertSync.run('moodle_file', '42', 'abc', '2026-12-19T10:00:00.000Z', 'ok', null);
      insertSync.run('local_index', 'slides/l1.pdf', null, null, 'error', 'broken');

      const before = new Map(
        tableNames(db).map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()]),
      );
      applyAllMigrations(db, 1);

      for (const [name, rows] of before) {
        const after = db.prepare(`SELECT * FROM ${name}`).all();
        if (name !== 'sync_state') {
          expect(after, name).toEqual(rows);
          continue;
        }
        const parsed = after.map((row) => SyncStateRow.parse(row));
        expect(parsed.map((row) => [row.source_kind, row.source_id]).sort()).toEqual([
          ['local_index', ''],
          ['moodle_file', 'moodle'],
        ]);
        expect(after.map(({ source_id: _, ...row }) => row)).toEqual(expect.arrayContaining(rows));
        expect(after).toHaveLength(rows.length);
      }
      assertFtsIntegrity(db);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps the rows of two sources of one course apart', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);
      const insert = db.prepare(
        "INSERT INTO sync_state (course_id, source_id, source_kind, external_key) VALUES ('course-a', ?, 'moodle_file', '42')",
      );
      insert.run('moodle');
      insert.run('moodle-2');
      expect(() => insert.run('moodle')).toThrow(/UNIQUE/);
    });
  });

  it('stores material files, their sources and source states, and drops them with the course', () => {
    withMigratedDb((db) => {
      seedCourseAndConcept(db);
      db.exec('BEGIN');
      // The source row may come first: the reference is checked at commit.
      db.prepare(
        "INSERT INTO material_sources (course_id, source_id, external_key, rel_path) VALUES ('course-a', 's1', 'week1/a.pdf', 'week1/a.pdf')",
      ).run();
      db.prepare(
        "INSERT INTO material_files (course_id, rel_path, sha256, kind) VALUES ('course-a', 'week1/a.pdf', 'h1', 'slide')",
      ).run();
      db.exec('COMMIT');
      db.prepare("INSERT INTO source_state (course_id, source_id) VALUES ('course-a', 's1')").run();

      expect(MaterialFileRow.parse(db.prepare('SELECT * FROM material_files').get()).hidden).toBe(
        0,
      );
      MaterialSourceRow.parse(db.prepare('SELECT * FROM material_sources').get());
      expect(SourceStateRow.parse(db.prepare('SELECT * FROM source_state').get()).status).toBe(
        'never',
      );
      expect(() =>
        db
          .prepare(
            "INSERT INTO material_sources (course_id, source_id, external_key, rel_path) VALUES ('course-a', 's1', 'b.pdf', 'b.pdf')",
          )
          .run(),
      ).toThrow(/FOREIGN KEY/);

      db.prepare("DELETE FROM courses WHERE id = 'course-a'").run();
      for (const name of ['material_files', 'material_sources', 'source_state']) {
        expect(db.prepare(`SELECT * FROM ${name}`).all(), name).toEqual([]);
      }
    });
  });
});
