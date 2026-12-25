// SQLite sync tests (LEARN-01) using built-in `node:sqlite` wrapped in the structural
// `ConceptsDb` interface so no extra package dependency is needed in `@tutor/learning`.
import { MIGRATIONS, type ConceptEdge, type ConceptNode } from '@tutor/contracts';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildConceptGraph,
  syncConcepts,
  type ConceptsDb,
  type ConceptsStatement,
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

function wrapDatabase(
  raw: SqliteDatabase,
  onPrepare?: (sql: string, stmt: ConceptsStatement) => ConceptsStatement,
): ConceptsDb {
  return {
    prepare(sql: string): ConceptsStatement {
      const base = raw.prepare(sql);
      const stmt: ConceptsStatement = {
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
      return onPrepare ? onPrepare(sql, stmt) : stmt;
    },
    transaction<TResult>(fn: () => TResult): () => TResult {
      return () => {
        raw.exec('BEGIN IMMEDIATE;');
        try {
          const result = fn();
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
    },
  };
}

function withMigratedDb(
  run: (ctx: { raw: SqliteDatabase; db: ConceptsDb }) => void,
  courses: readonly string[] = ['course-1'],
): void {
  if (!sqlite) {
    throw new Error('node:sqlite is unavailable');
  }
  const raw = new sqlite.DatabaseSync(':memory:');
  try {
    raw.exec('PRAGMA foreign_keys = ON;');
    const orderedMigrations = [...MIGRATIONS].sort((a, b) => a.version - b.version);
    for (const migration of orderedMigrations) {
      raw.exec(readFileSync(join(migrationsDir, migration.filename), 'utf8'));
    }
    const insertCourse = raw.prepare('INSERT INTO courses (id, title) VALUES (?, ?)');
    for (const courseId of courses) {
      insertCourse.run(courseId, `Synthetic ${courseId}`);
    }
    run({ raw, db: wrapDatabase(raw) });
  } finally {
    raw.close();
  }
}

function graphFor(
  courseId: string,
  concepts: readonly ConceptNode[],
  edges: readonly ConceptEdge[] = [],
) {
  return buildConceptGraph({
    schemaVersion: 1,
    courseId,
    version: 1,
    concepts: [...concepts],
    edges: [...edges],
  });
}

describe('REPLACE guard (ADR 0007)', () => {
  it('never uses INSERT OR REPLACE / REPLACE INTO in learning sources', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const fullPath = join(d, entry.name);
        if (entry.isDirectory()) walk(fullPath);
        else if (fullPath.endsWith('.ts') && !fullPath.endsWith('.test.ts')) files.push(fullPath);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/INSERT\s+OR\s+REPLACE|REPLACE\s+INTO/i);
    }
  });
});

if (!sqlite) {
  if (isCi) {
    it('requires node:sqlite in CI', () => {
      throw new Error(
        'node:sqlite is unavailable in CI (requires Node >= 22.13); refusing to skip sync tests.',
      );
    });
  } else {
    it.skip('node:sqlite is unavailable in this Node runtime (requires Node >= 22.13)', () => {});
  }
}

describe.skipIf(!sqlite)('syncConcepts (node:sqlite)', () => {
  it('inserts nodes and directed/canonical edges and is idempotent on repeat sync', () => {
    withMigratedDb(({ raw, db }) => {
      const g = graphFor(
        'course-1',
        [
          { id: 'c-a', title: 'Alpha', description: 'First', sources: ['slides/l1.pdf'] },
          { id: 'c-b', title: 'Beta' },
          { id: 'c-c', title: 'Gamma' },
        ],
        [
          { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
          { from: 'c-c', to: 'c-b', relation: 'related' },
        ],
      );

      const t1 = new Date('2026-12-01T10:00:00.000Z');
      const first = syncConcepts(db, g, t1);
      expect(first).toEqual({
        added: ['c-a', 'c-b', 'c-c'],
        updated: [],
        removed: [],
        orphaned: [],
        unchanged: [],
      });

      const edges = raw
        .prepare(
          'SELECT concept_id, prerequisite_id, relation FROM concept_edges ORDER BY concept_id, prerequisite_id',
        )
        .all()
        .map((r) => ({ ...r }));
      expect(edges).toEqual([
        { concept_id: 'c-b', prerequisite_id: 'c-a', relation: 'prerequisite' },
        { concept_id: 'c-c', prerequisite_id: 'c-b', relation: 'related' },
      ]);

      const t2 = new Date('2026-12-02T12:00:00.000Z');
      const second = syncConcepts(db, g, t2);
      expect(second).toEqual({
        added: [],
        updated: [],
        removed: [],
        orphaned: [],
        unchanged: ['c-a', 'c-b', 'c-c'],
      });

      const row = raw
        .prepare('SELECT created_at, updated_at FROM concepts WHERE course_id = ? AND id = ?')
        .get('course-1', 'c-a');
      expect(row ? { ...row } : undefined).toEqual({
        created_at: '2026-12-01T10:00:00.000Z',
        updated_at: '2026-12-01T10:00:00.000Z',
      });
    });
  });

  it('updates metadata without overwriting mastery state or formatting-only sources_json', () => {
    withMigratedDb(({ raw, db }) => {
      const initial = graphFor('course-1', [
        {
          id: 'c-a',
          title: 'Alpha',
          description: 'Old',
          sources: ['slides/a.pdf', 'slides/b.pdf'],
        },
      ]);
      syncConcepts(db, initial, new Date('2026-12-01T10:00:00.000Z'));
      raw
        .prepare(
          `UPDATE concepts
           SET status = 'mastered', understanding = 92, manual_override = 'deepen',
               sources_json = '["slides/a.pdf", "slides/b.pdf"]'
           WHERE course_id = 'course-1' AND id = 'c-a'`,
        )
        .run();

      const sameContent = syncConcepts(db, initial, new Date('2026-12-02T10:00:00.000Z'));
      expect(sameContent.unchanged).toEqual(['c-a']);
      expect(sameContent.updated).toEqual([]);

      const renamed = graphFor('course-1', [
        { id: 'c-a', title: 'Alpha v2', description: 'New', sources: ['slides/a.pdf'] },
      ]);
      const report = syncConcepts(db, renamed, new Date('2026-12-03T10:00:00.000Z'));
      expect(report).toEqual({
        added: [],
        updated: ['c-a'],
        removed: [],
        orphaned: [],
        unchanged: [],
      });

      const row = raw
        .prepare(
          'SELECT title, description, status, understanding, manual_override, sources_json, created_at, updated_at FROM concepts WHERE course_id = ? AND id = ?',
        )
        .get('course-1', 'c-a');
      expect(row ? { ...row } : undefined).toEqual({
        title: 'Alpha v2',
        description: 'New',
        status: 'mastered',
        understanding: 92,
        manual_override: 'deepen',
        sources_json: '["slides/a.pdf"]',
        created_at: '2026-12-01T10:00:00.000Z',
        updated_at: '2026-12-03T10:00:00.000Z',
      });
    });
  });

  it('removes unused concepts and edges while keeping orphans with progress', () => {
    withMigratedDb(({ raw, db }) => {
      const allConcepts: ConceptNode[] = [
        { id: 'keep', title: 'Keep' },
        { id: 'unused', title: 'Unused' },
        { id: 'with-evidence', title: 'With Evidence' },
        { id: 'with-memory', title: 'With Memory' },
        { id: 'with-misconception', title: 'With Misconception' },
        { id: 'with-review-item', title: 'With Review Item' },
        { id: 'with-review-log', title: 'With Review Log' },
        { id: 'with-status', title: 'With Status' },
      ];
      syncConcepts(
        db,
        graphFor('course-1', allConcepts, [
          { from: 'keep', to: 'unused', relation: 'prerequisite' },
          { from: 'keep', to: 'with-evidence', relation: 'prerequisite' },
        ]),
        new Date('2026-12-01T10:00:00.000Z'),
      );

      raw
        .prepare(
          `INSERT INTO evidence (course_id, concept_id, verdict, confidence, hint_level, checked_by, score_delta)
           VALUES ('course-1', 'with-evidence', 'correct', 'confident', 'none', 'code', 10)`,
        )
        .run();
      raw
        .prepare(
          `INSERT INTO memory_state (course_id, concept_id, due)
           VALUES ('course-1', 'with-memory', '2026-12-10T00:00:00.000Z')`,
        )
        .run();
      raw
        .prepare(
          `INSERT INTO misconceptions (course_id, concept_id, summary)
           VALUES ('course-1', 'with-misconception', 'Flipped sign')`,
        )
        .run();
      raw
        .prepare(
          `INSERT INTO review_items (id, course_id, concept_id, format, check_type, prompt, estimated_seconds)
           VALUES ('ri-1', 'course-1', 'with-review-item', 'predict', 'freehand', 'Draw it', 60)`,
        )
        .run();
      raw
        .prepare(
          `INSERT INTO review_log (course_id, concept_id, verdict, confidence, rating, checked_by)
           VALUES ('course-1', 'with-review-log', 'correct', 'unsure', 3, 'code')`,
        )
        .run();
      raw
        .prepare(
          `UPDATE concepts SET status = 'learning', understanding = 35
           WHERE course_id = 'course-1' AND id = 'with-status'`,
        )
        .run();

      const report = syncConcepts(
        db,
        graphFor('course-1', [{ id: 'keep', title: 'Keep' }]),
        new Date('2026-12-02T10:00:00.000Z'),
      );
      expect(report).toEqual({
        added: [],
        updated: [],
        removed: ['unused'],
        orphaned: [
          'with-evidence',
          'with-memory',
          'with-misconception',
          'with-review-item',
          'with-review-log',
          'with-status',
        ],
        unchanged: ['keep'],
      });

      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM concept_edges').get()?.['cnt']).toBe(0);
      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM evidence').get()?.['cnt']).toBe(1);
      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM memory_state').get()?.['cnt']).toBe(1);
      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM misconceptions').get()?.['cnt']).toBe(1);
      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM review_items').get()?.['cnt']).toBe(1);
      expect(raw.prepare('SELECT COUNT(*) AS cnt FROM review_log').get()?.['cnt']).toBe(1);
      const remaining = raw
        .prepare('SELECT id FROM concepts WHERE course_id = ? ORDER BY id')
        .all('course-1')
        .map((r) => r['id']);
      expect(remaining).toEqual([
        'keep',
        'with-evidence',
        'with-memory',
        'with-misconception',
        'with-review-item',
        'with-review-log',
        'with-status',
      ]);
    });
  });

  it('keeps progress and reports updated or unchanged when an orphaned concept returns', () => {
    withMigratedDb(({ raw, db }) => {
      const initial = graphFor('course-1', [
        { id: 'keep', title: 'Keep' },
        { id: 'returning', title: 'Returning', description: 'Original' },
      ]);
      syncConcepts(db, initial, new Date('2026-12-01T10:00:00.000Z'));
      raw
        .prepare(
          `UPDATE concepts
           SET status = 'mastered', understanding = 88, manual_override = 'deepen'
           WHERE course_id = 'course-1' AND id = 'returning'`,
        )
        .run();
      raw
        .prepare(
          `INSERT INTO evidence (course_id, concept_id, verdict, confidence, hint_level, checked_by, score_delta)
           VALUES ('course-1', 'returning', 'correct', 'confident', 'none', 'code', 10)`,
        )
        .run();

      const removedReport = syncConcepts(
        db,
        graphFor('course-1', [{ id: 'keep', title: 'Keep' }]),
        new Date('2026-12-02T10:00:00.000Z'),
      );
      expect(removedReport.orphaned).toEqual(['returning']);
      expect(removedReport.removed).toEqual([]);

      const returnedUnchanged = syncConcepts(db, initial, new Date('2026-12-03T10:00:00.000Z'));
      expect(returnedUnchanged).toEqual({
        added: [],
        updated: [],
        removed: [],
        orphaned: [],
        unchanged: ['keep', 'returning'],
      });

      const returnedUpdated = syncConcepts(
        db,
        graphFor('course-1', [
          { id: 'keep', title: 'Keep' },
          { id: 'returning', title: 'Returning v2', description: 'Revised' },
        ]),
        new Date('2026-12-04T10:00:00.000Z'),
      );
      expect(returnedUpdated).toEqual({
        added: [],
        updated: ['returning'],
        removed: [],
        orphaned: [],
        unchanged: ['keep'],
      });

      const row = raw
        .prepare(
          'SELECT title, description, status, understanding, manual_override FROM concepts WHERE course_id = ? AND id = ?',
        )
        .get('course-1', 'returning');
      expect(row ? { ...row } : undefined).toEqual({
        title: 'Returning v2',
        description: 'Revised',
        status: 'mastered',
        understanding: 88,
        manual_override: 'deepen',
      });
      expect(
        raw
          .prepare('SELECT COUNT(*) AS cnt FROM evidence WHERE course_id = ? AND concept_id = ?')
          .get('course-1', 'returning')?.['cnt'],
      ).toBe(1);
    });
  });

  it('removes gone edges and canonicalizes non-canonical related edges already in DB', () => {
    withMigratedDb(({ raw, db }) => {
      syncConcepts(
        db,
        graphFor('course-1', [
          { id: 'c-a', title: 'A' },
          { id: 'c-b', title: 'B' },
          { id: 'c-c', title: 'C' },
        ]),
        new Date('2026-12-01T10:00:00.000Z'),
      );
      // Seed a non-canonical related row (concept_id='c-a', prerequisite_id='c-b')
      // and a soon-to-be-removed edge.
      raw
        .prepare(
          `INSERT INTO concept_edges (course_id, concept_id, prerequisite_id, relation)
           VALUES ('course-1', 'c-a', 'c-b', 'related'),
                  ('course-1', 'c-c', 'c-a', 'prerequisite')`,
        )
        .run();

      syncConcepts(
        db,
        graphFor(
          'course-1',
          [
            { id: 'c-a', title: 'A' },
            { id: 'c-b', title: 'B' },
            { id: 'c-c', title: 'C' },
          ],
          [{ from: 'c-b', to: 'c-a', relation: 'related' }],
        ),
        new Date('2026-12-02T10:00:00.000Z'),
      );

      const actualEdges = raw
        .prepare('SELECT concept_id, prerequisite_id, relation FROM concept_edges')
        .all()
        .map((r) => ({ ...r }));
      expect(actualEdges).toEqual([
        { concept_id: 'c-b', prerequisite_id: 'c-a', relation: 'related' },
      ]);
    });
  });

  it('keeps two courses completely isolated even when concept ids match', () => {
    withMigratedDb(
      ({ raw, db }) => {
        const g1 = graphFor(
          'course-1',
          [
            { id: 'shared-1', title: 'Course 1 A' },
            { id: 'shared-2', title: 'Course 1 B' },
          ],
          [{ from: 'shared-1', to: 'shared-2', relation: 'prerequisite' }],
        );
        const g2 = graphFor(
          'course-2',
          [
            { id: 'shared-1', title: 'Course 2 A' },
            { id: 'only-2', title: 'Course 2 Only' },
          ],
          [{ from: 'shared-1', to: 'only-2', relation: 'prerequisite' }],
        );

        syncConcepts(db, g1, new Date('2026-12-01T10:00:00.000Z'));
        syncConcepts(db, g2, new Date('2026-12-01T10:00:00.000Z'));

        const shrinkC1 = syncConcepts(
          db,
          graphFor('course-1', [{ id: 'shared-1', title: 'Course 1 A updated' }]),
          new Date('2026-12-02T10:00:00.000Z'),
        );
        expect(shrinkC1).toEqual({
          added: [],
          updated: ['shared-1'],
          removed: ['shared-2'],
          orphaned: [],
          unchanged: [],
        });

        const c2Concepts = raw
          .prepare('SELECT id, title FROM concepts WHERE course_id = ? ORDER BY id')
          .all('course-2')
          .map((r) => ({ ...r }));
        expect(c2Concepts).toEqual([
          { id: 'only-2', title: 'Course 2 Only' },
          { id: 'shared-1', title: 'Course 2 A' },
        ]);
        const c2Edges = raw
          .prepare('SELECT concept_id, prerequisite_id FROM concept_edges WHERE course_id = ?')
          .all('course-2')
          .map((r) => ({ ...r }));
        expect(c2Edges).toEqual([{ concept_id: 'only-2', prerequisite_id: 'shared-1' }]);
      },
      ['course-1', 'course-2'],
    );
  });

  it('rolls back all changes in the transaction when a write fails mid-sync', () => {
    withMigratedDb(({ raw }) => {
      syncConcepts(
        wrapDatabase(raw),
        graphFor('course-1', [{ id: 'existing', title: 'Original' }]),
        new Date('2026-12-01T10:00:00.000Z'),
      );

      let insertCount = 0;
      const failingDb = wrapDatabase(raw, (sql, stmt) => {
        if (!sql.includes('INSERT INTO concepts')) return stmt;
        return {
          ...stmt,
          run(...params: SqlValue[]) {
            insertCount += 1;
            if (insertCount === 2) {
              throw new Error('simulated mid-sync failure');
            }
            return stmt.run(...params);
          },
        };
      });

      const nextGraph = graphFor('course-1', [
        { id: 'existing', title: 'Changed' },
        { id: 'new-1', title: 'New 1' },
        { id: 'new-2', title: 'New 2' },
      ]);
      expect(() =>
        syncConcepts(failingDb, nextGraph, new Date('2026-12-02T10:00:00.000Z')),
      ).toThrow('simulated mid-sync failure');

      expect(
        raw
          .prepare('SELECT id, title FROM concepts ORDER BY id')
          .all()
          .map((r) => ({ ...r })),
      ).toEqual([{ id: 'existing', title: 'Original' }]);
    });
  });
});
