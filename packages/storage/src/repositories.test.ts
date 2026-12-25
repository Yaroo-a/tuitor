import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, CourseConfig } from '@tutor/contracts';
import { openDatabase, type Db } from './database.js';
import { CourseRepository } from './repositories/courses.js';
import { MaterialRepository } from './repositories/materials.js';
import { MaterialSearch } from './search/search.js';

let db: Db;
let courses: CourseRepository;
let materials: MaterialRepository;
beforeEach(() => {
  db = openDatabase({ path: ':memory:' }).db;
  courses = new CourseRepository(db);
  materials = new MaterialRepository(db);
  courses.upsertFromConfig(CourseConfig.parse({ id: 'c1', title: 'Course 1' }));
});
afterEach(() => {
  db.close();
});

describe('CourseRepository', () => {
  it('upserts without changing created_at', () => {
    const first = courses.upsertFromConfig(
      CourseConfig.parse({ id: 'c2', title: 'A' }),
      new Date('2026-01-01T00:00:00.000Z'),
    );
    const second = courses.upsertFromConfig(
      CourseConfig.parse({ id: 'c2', title: 'B', syllabusPath: 'notes/syllabus.pdf' }),
      new Date('2026-02-01T00:00:00.000Z'),
    );
    expect(second.title).toBe('B');
    expect(second.syllabus_rel_path).toBe('notes/syllabus.pdf');
    expect(second.created_at).toBe(first.created_at);
    expect(second.updated_at).toBe('2026-02-01T00:00:00.000Z');
    expect(courses.list()).toHaveLength(2);
  });
});

describe('MaterialRepository', () => {
  const base = { courseId: 'c1', kind: 'note' as const, relPath: 'notes/a.md', title: 'Alpha' };
  const slide = { ...base, kind: 'slide' as const, relPath: 'slides/s.pdf' };

  it('upserts documents and pages by identity, keeping ids stable', () => {
    const a = materials.upsert({ ...base, contentText: 'one' });
    const b = materials.upsert({ ...base, contentText: 'two', title: 'Alpha2' });
    expect(b.id).toBe(a.id);
    expect(b.content_text).toBe('two');
    const p1 = materials.upsert({ ...slide, pageNumber: 1 });
    const p1b = materials.upsert({ ...slide, pageNumber: 1 });
    const p2 = materials.upsert({ ...slide, pageNumber: 2 });
    expect(p1b.id).toBe(p1.id);
    expect(p2.id).not.toBe(p1.id);
    expect(materials.listByCourse('c1')).toHaveLength(3);
    expect(materials.listByCourse('c1', 'slide')).toHaveLength(2);
  });

  it('keeps the FTS index consistent across upsert, update and delete', () => {
    materials.upsert({ ...base, contentText: 'інфляція та безробіття' });
    materials.upsert({ ...base, contentText: 'inflation and unemployment' });
    materials.upsert({
      ...base,
      relPath: 'notes/b.md',
      title: 'Beta',
      contentText: 'ВВП зростання',
    });
    materials.integrityCheck();
    const finder = new MaterialSearch(db, { isArchived: () => false });
    const found = (query: string) => finder.search('c1', query, { asYouType: true }).results;

    expect(found('inflat')).toHaveLength(1);
    // old text must be gone from the index (no ghosts, the point of ON CONFLICT upserts)
    expect(found('інфляція')).toHaveLength(0);
    expect(found('ввп')).toHaveLength(1);
    expect(found('NEAR( "x" OR')).toHaveLength(0);

    expect(materials.deleteByPath('c1', 'notes/a.md')).toBe(1);
    materials.integrityCheck();
    expect(found('inflation')).toHaveLength(0);
  });

  it('rejects rows that violate the schema', () => {
    expect(() => materials.upsert({ ...base, courseId: 'missing' })).toThrow(/FOREIGN KEY/);
    expect(() => materials.upsert({ ...base, kind: 'bogus' as 'note' })).toThrow();
  });
});

describe('REPLACE guard (ADR 0007)', () => {
  it('never uses INSERT OR REPLACE / REPLACE INTO in storage sources', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const code = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/INSERT\s+OR\s+REPLACE|REPLACE\s+INTO/i);
    }
  });
});

describe('file database', () => {
  it('opens in WAL mode and reopens without re-migrating', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tutor-db-'));
    try {
      const path = join(tmp, 'tutor.db');
      const first = openDatabase({ path });
      expect(first.migration?.applied).toEqual(MIGRATIONS.map((m) => m.version));
      expect(first.db.pragma('journal_mode', { simple: true })).toBe('wal');
      first.db.close();
      const second = openDatabase({ path });
      expect(second.migration?.applied).toEqual([]);
      second.db.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
