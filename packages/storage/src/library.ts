import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CourseId, SafeMaterialPath, toMaterialPath, type CourseConfig } from '@tutor/contracts';

/** Course sub-directories (SPEC: «Структура курсу»). */
export const COURSE_SECTIONS = [
  'slides',
  'transcripts',
  'assignments',
  'notes',
  'lessons',
] as const;
export type CourseSection = (typeof COURSE_SECTIONS)[number];

export const CONCEPTS_FILE = 'concepts.json';
export const PLAN_FILE = 'plan.json';

/** The slice of `AppConfig` the library needs. Nothing here has a built-in default. */
export interface LibraryConfig {
  libraryPath?: string | undefined;
  courses: readonly CourseConfig[];
}

export class LibraryPathError extends Error {
  override readonly name = 'LibraryPathError';
}

/** True when a relative path leaves its base. A name such as `..notes` does not. */
function climbsOut(rel: string): boolean {
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** True when `child` is `parent` or lies inside it (both absolute, lexical). */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return !climbsOut(rel);
}

/** realpath of the deepest existing ancestor of `p` (so symlinks cannot escape the library). */
function realpathOfExistingPart(p: string): string {
  let cur = p;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
  return realpathSync(cur);
}

/**
 * Resolves every path of the course library from `AppConfig.libraryPath` and the configured
 * courses. Course ids and relative paths are validated so nothing leaves the library root.
 */
export class Library {
  readonly root: string;
  private readonly courses: ReadonlyMap<string, CourseConfig>;

  constructor(config: LibraryConfig) {
    if (config.libraryPath === undefined || config.libraryPath === '') {
      throw new LibraryPathError('libraryPath is not configured');
    }
    if (!isAbsolute(config.libraryPath)) {
      throw new LibraryPathError('libraryPath must be absolute');
    }
    this.root = resolve(config.libraryPath);
    this.courses = new Map(config.courses.map((c) => [c.id, c]));
  }

  get courseIds(): string[] {
    return [...this.courses.keys()];
  }

  /** Absolute course directory. The course must be present in the config. */
  courseDir(courseId: string): string {
    const id = CourseId.safeParse(courseId);
    if (!id.success) throw new LibraryPathError(`invalid course id: ${JSON.stringify(courseId)}`);
    if (!this.courses.has(id.data)) {
      throw new LibraryPathError(`course "${id.data}" is not in the configuration`);
    }
    return this.contain(join(this.root, id.data));
  }

  sectionDir(courseId: string, section: CourseSection): string {
    if (!COURSE_SECTIONS.includes(section)) {
      throw new LibraryPathError(`unknown course section: ${String(section)}`);
    }
    return join(this.courseDir(courseId), section);
  }

  conceptsPath(courseId: string): string {
    return join(this.courseDir(courseId), CONCEPTS_FILE);
  }

  planPath(courseId: string): string {
    return join(this.courseDir(courseId), PLAN_FILE);
  }

  /** Resolve a course-relative path (e.g. `slides/lecture5.pdf`); rejects traversal. */
  resolveInCourse(courseId: string, relPath: string): string {
    const parsed = SafeMaterialPath.safeParse(relPath);
    if (!parsed.success) {
      throw new LibraryPathError(`unsafe material path: ${JSON.stringify(relPath)}`);
    }
    const courseDir = this.courseDir(courseId);
    const abs = resolve(courseDir, parsed.data);
    if (!isInside(courseDir, abs)) {
      throw new LibraryPathError(`path escapes the course directory: ${JSON.stringify(relPath)}`);
    }
    this.contain(abs);
    // Another course of the same library is outside too.
    if (!isInside(this.realCourseDir(courseId), realpathOfExistingPart(abs))) {
      throw new LibraryPathError('path resolves outside the course directory (symlink)');
    }
    return abs;
  }

  /** Where the course directory really is; a symlink in its place is not followed. */
  private realCourseDir(courseId: string): string {
    const real = realpathOfExistingPart(this.courseDir(courseId));
    const root = realpathOfExistingPart(this.root);
    // Until the directory exists, its nearest existing parent stands for it.
    if (!existsSync(this.courseDir(courseId))) return real;
    if (real !== join(root, courseId)) {
      throw new LibraryPathError('the course directory is a symlink');
    }
    return real;
  }

  /** The canonical `materials.rel_path` of a file inside the course. */
  relativeToCourse(courseId: string, abs: string): string {
    const rel = relative(this.courseDir(courseId), resolve(abs));
    const path = rel === '' || climbsOut(rel) ? null : toMaterialPath(rel.split(sep).join('/'));
    if (path === null) throw new LibraryPathError('path is outside the course directory');
    return path;
  }

  /**
   * Create `<library>/<course>/{slides,transcripts,assignments,notes,lessons}/` for one
   * configured course. Idempotent: existing directories and files are left untouched.
   */
  ensureCourse(courseId: string): string {
    const dir = this.courseDir(courseId);
    for (const section of COURSE_SECTIONS) {
      mkdirSync(this.contain(join(dir, section)), { recursive: true });
    }
    return dir;
  }

  /** `ensureCourse` for every course in the config. */
  ensureAll(): string[] {
    return this.courseIds.map((id) => this.ensureCourse(id));
  }

  /** Final symlink-aware guard: the real location must stay inside the real library root. */
  private contain(abs: string): string {
    if (!isInside(this.root, abs)) {
      throw new LibraryPathError('path escapes the library root');
    }
    const realRoot = realpathOfExistingPart(this.root);
    if (!isInside(realRoot, realpathOfExistingPart(abs))) {
      throw new LibraryPathError('path resolves outside the library root (symlink)');
    }
    return abs;
  }
}
