// @tutor/storage — data-ingest: SQLite, migrations, FTS, course library.
export {
  openDatabase,
  type Db,
  type OpenDatabaseOptions,
  type OpenedDatabase,
} from './database.js';
export {
  defaultMigrationsDir,
  loadMigrations,
  migrate,
  type Migration,
  type MigrationResult,
} from './migrations.js';
export {
  COURSE_SECTIONS,
  CONCEPTS_FILE,
  PLAN_FILE,
  Library,
  LibraryPathError,
  type CourseSection,
  type LibraryConfig,
} from './library.js';
export { CourseRepository } from './repositories/courses.js';
export {
  MaterialRepository,
  type DocumentInput,
  type DocumentPageInput,
  type MaterialInput,
  type ReplaceResult,
} from './repositories/materials.js';
export { DeadlineRepository, type MoodleDeadlineInput } from './repositories/deadlines.js';
export { LocalIndexRepository, type IndexedDocument } from './repositories/local-index.js';
export {
  isProtection,
  MaterialFileRepository,
  protection,
  type MaterialFileInput,
} from './repositories/material-files.js';
export {
  MaterialSourceRepository,
  type MaterialSourceInput,
} from './repositories/material-sources.js';
export {
  SourceStateRepository,
  SyncStateRepository,
  type SourceStateInput,
  type SyncItemInput,
  type SyncItemKey,
} from './repositories/sync.js';
export {
  MaterialSearch,
  type MaterialHit,
  type MaterialSearchDeps,
  type SearchOptions,
  type SearchResult,
} from './search/search.js';
export { nowIso } from './time.js';

import type { CourseConfig } from '@tutor/contracts';
import { CourseRepository } from './repositories/courses.js';
import type { Db } from './database.js';
import type { Library } from './library.js';

/**
 * Create the course directory tree and the DB row for every configured course.
 * Idempotent; safe to call on every start and after config changes.
 */
export function syncCoursesFromConfig(
  db: Db,
  library: Library,
  courses: readonly CourseConfig[],
): void {
  const repo = new CourseRepository(db);
  for (const course of courses) {
    library.ensureCourse(course.id);
    repo.upsertFromConfig(course);
  }
}
