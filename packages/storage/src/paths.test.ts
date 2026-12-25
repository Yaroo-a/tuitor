import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CourseConfig } from '@tutor/contracts';
import { enableWal, openDatabase, type Db } from './database.js';
import { Library, LibraryPathError } from './library.js';
import { defaultMigrationsDir, loadMigrations, migrate } from './migrations.js';
import { CourseRepository } from './repositories/courses.js';
import { MaterialRepository } from './repositories/materials.js';

let dir: string;
let file: string;
const open: Db[] = [];
function connect(migrateOnOpen = true): Db {
  const { db } = openDatabase({ path: file, migrate: migrateOnOpen });
  open.push(db);
  return db;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-paths-'));
  file = join(dir, 'tutor.db');
});
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

const course = CourseConfig.parse({ id: 'c1', title: 'C' });

describe('material paths', () => {
  it('stores one material for every spelling of a path', () => {
    const db = connect();
    new CourseRepository(db).upsertFromConfig(course);
    const materials = new MaterialRepository(db);
    const spellings = [
      'slides/й.pdf',
      './slides/./й.pdf',
      'slides//й.pdf/',
      'slides\\й.pdf',
      'slides/й.pdf'.normalize('NFD'),
    ];
    for (const relPath of spellings) {
      materials.replaceDocument({ courseId: 'c1', kind: 'slide', relPath, text: 'x' });
      materials.upsert({ courseId: 'c1', kind: 'slide', relPath, title: 't' });
    }
    expect(materials.listByCourse('c1').map((m) => m.rel_path)).toEqual(['slides/й.pdf']);
    expect(materials.find('c1', './slides//й.pdf')).toBeDefined();
    for (const relPath of ['../x', '/abs', 'a/../b', '']) {
      expect(() =>
        materials.replaceDocument({ courseId: 'c1', kind: 'note', relPath, text: 'x' }),
      ).toThrow(LibraryPathError);
    }
    expect(materials.deleteByPath('c1', 'slides/./й.pdf')).toBe(1);
  });

  it('does not take «..foo» for «..»', () => {
    const library = new Library({ libraryPath: dir, courses: [course] });
    const root = library.courseDir('c1');
    expect(library.relativeToCourse('c1', join(root, '..foo', 'a.pdf'))).toBe('..foo/a.pdf');
    expect(library.resolveInCourse('c1', '..foo/a.pdf')).toBe(join(root, '..foo', 'a.pdf'));
    expect(() => library.relativeToCourse('c1', join(root, '..', 'c2'))).toThrow(LibraryPathError);
    expect(() => library.relativeToCourse('c1', root)).toThrow(LibraryPathError);
  });

  it('merges duplicate spellings left by an older version on start', () => {
    const db = connect();
    new CourseRepository(db).upsertFromConfig(course);
    const insert = db.prepare(
      `INSERT INTO materials (course_id, kind, rel_path, page_number, title, content_text,
         updated_at) VALUES ('c1', 'slide', ?, ?, 't', ?, ?)`,
    );
    const at = (month: number) => `2026-0${month}-01T00:00:00.000Z`;
    insert.run('slides/a.pdf', 1, 'old', at(1));
    insert.run('slides/a.pdf', 2, 'old', at(1));
    insert.run('./slides//a.pdf', 1, 'new', at(2));
    insert.run('slides\\b.pdf', 1, 'only', at(1));
    insert.run('../escape', 1, 'bad', at(1));
    db.close();
    open.pop();

    const reopened = connect();
    const rows = reopened
      .prepare('SELECT rel_path, page_number, content_text FROM materials ORDER BY rel_path')
      .raw()
      .all();
    expect(rows).toEqual([
      ['slides/a.pdf', 1, 'new'],
      ['slides/b.pdf', 1, 'only'],
    ]);
    new MaterialRepository(reopened).integrityCheck();
  });
});

describe('migrator', () => {
  it('reads the files through the package export of the contracts', () => {
    expect(loadMigrations()[0]!.sql).toContain('CREATE TABLE materials');
    expect(loadMigrations(defaultMigrationsDir())).toEqual(loadMigrations());
  });

  it('holds the write lock while it reads the version and applies a migration', () => {
    const db = connect(false);
    const other = connect(false);
    other.pragma('busy_timeout = 0');
    const pragma = db.pragma.bind(db);
    let reads = 0;
    let blocked = 0;
    db.pragma = (source, options) => {
      const value = pragma(source, options);
      // Every second read is the one inside the transaction of a migration.
      if (source === 'user_version' && ++reads === 2) {
        expect(() => other.exec('BEGIN IMMEDIATE')).toThrow(/locked/);
        blocked += 1;
      }
      return value;
    };
    migrate(db);
    expect(blocked).toBe(1);
  });

  it('retries the switch to WAL while another process holds the file', () => {
    let calls = 0;
    const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    enableWal({
      pragma: () => {
        if (++calls < 3) throw busy;
      },
    });
    expect(calls).toBe(3);
    expect(() =>
      enableWal({
        pragma: () => {
          throw new Error('disk');
        },
      }),
    ).toThrow('disk');
  });

  it('reads the version under the write lock, so a second process applies nothing twice', () => {
    const db = connect(false);
    const other = connect(false);
    const pragma = db.pragma.bind(db);
    let raced = false;
    db.pragma = (source, options) => {
      const value = pragma(source, options);
      if (!raced && source === 'user_version') {
        raced = true;
        migrate(other);
      }
      return value;
    };
    expect(migrate(db).applied).toEqual([]);
  });
});
