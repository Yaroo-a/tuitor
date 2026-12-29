import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CourseConfig } from '@tutor/contracts';
import { openDatabase } from './database.js';
import { COURSE_SECTIONS, Library, LibraryPathError } from './library.js';
import { CourseRepository } from './repositories/courses.js';
import { syncCoursesFromConfig } from './index.js';

const courses = [
  CourseConfig.parse({ id: 'course-a', title: 'Course A' }),
  CourseConfig.parse({ id: 'course-b', title: 'Course B', moodleCourseId: '42' }),
];

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tutor-lib-'));
  root = join(tmp, 'library');
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('Library', () => {
  it('creates the course structure under the configured path, idempotently', () => {
    const lib = new Library({ libraryPath: root, courses });
    lib.ensureAll();
    for (const c of courses) {
      for (const s of COURSE_SECTIONS) {
        expect(existsSync(join(root, c.id, s))).toBe(true);
      }
    }
    const marker = join(lib.sectionDir('course-a', 'notes'), 'keep.md');
    writeFileSync(marker, 'mine');
    lib.ensureAll();
    expect(readFileSync(marker, 'utf8')).toBe('mine');
  });

  it('resolves concepts.json and plan.json inside the course', () => {
    const lib = new Library({ libraryPath: root, courses });
    expect(lib.conceptsPath('course-a')).toBe(join(root, 'course-a', 'concepts.json'));
    expect(lib.planPath('course-a')).toBe(join(root, 'course-a', 'plan.json'));
  });

  it('requires libraryPath from config and does not invent a default', () => {
    expect(() => new Library({ courses })).toThrow(LibraryPathError);
    expect(() => new Library({ libraryPath: 'relative/dir', courses })).toThrow(LibraryPathError);
  });

  it('rejects courses missing from the config and malformed ids', () => {
    const lib = new Library({ libraryPath: root, courses });
    for (const bad of ['other', '../x', 'a/b', '', '..', 'a\\b']) {
      expect(() => lib.courseDir(bad)).toThrow(LibraryPathError);
    }
  });

  it('rejects path traversal and absolute material paths', () => {
    const lib = new Library({ libraryPath: root, courses });
    lib.ensureAll();
    for (const bad of ['../course-b/x', 'slides/../../x', '/etc/passwd', 'C:\\x', 'file:x', '..']) {
      expect(() => lib.resolveInCourse('course-a', bad)).toThrow(LibraryPathError);
    }
    expect(lib.resolveInCourse('course-a', 'slides/l1.pdf')).toBe(
      join(root, 'course-a', 'slides', 'l1.pdf'),
    );
  });

  it('rejects symlinks that escape the library', () => {
    const lib = new Library({ libraryPath: root, courses });
    lib.ensureAll();
    rmSync(join(root, 'course-a', 'notes'), { recursive: true });
    symlinkSync(tmp, join(root, 'course-a', 'notes'), 'junction');
    expect(() => lib.resolveInCourse('course-a', 'notes/secret.md')).toThrow(LibraryPathError);
  });

  it('rejects symlinks into another course, also in place of the course directory', () => {
    const lib = new Library({ libraryPath: root, courses });
    lib.ensureAll();
    rmSync(join(root, 'course-a', 'notes'), { recursive: true });
    symlinkSync(join(root, 'course-b', 'notes'), join(root, 'course-a', 'notes'), 'junction');
    expect(() => lib.resolveInCourse('course-a', 'notes/x.md')).toThrow(LibraryPathError);
    rmSync(join(root, 'course-a'), { recursive: true });
    symlinkSync(join(root, 'course-b'), join(root, 'course-a'), 'junction');
    expect(() => lib.resolveInCourse('course-a', 'slides/x.pdf')).toThrow(LibraryPathError);
    expect(lib.resolveInCourse('course-b', 'slides/x.pdf')).toBe(
      join(root, 'course-b', 'slides', 'x.pdf'),
    );
  });

  it('computes course-relative POSIX paths', () => {
    const lib = new Library({ libraryPath: root, courses });
    const abs = join(root, 'course-a', 'slides', 'l1.pdf');
    expect(lib.relativeToCourse('course-a', abs)).toBe('slides/l1.pdf');
    expect(() => lib.relativeToCourse('course-a', join(root, 'course-b', 'x'))).toThrow(
      LibraryPathError,
    );
  });

  it('syncs courses from config into dirs and DB without duplicating', () => {
    const lib = new Library({ libraryPath: root, courses });
    const { db } = openDatabase({ path: ':memory:' });
    try {
      syncCoursesFromConfig(db, lib, courses);
      syncCoursesFromConfig(db, lib, courses);
      const rows = new CourseRepository(db).list();
      expect(rows.map((r) => r.id)).toEqual(['course-a', 'course-b']);
      expect(rows[1]?.moodle_course_id).toBe('42');
      expect(existsSync(join(root, 'course-b', 'lessons'))).toBe(true);
    } finally {
      db.close();
    }
  });
});
