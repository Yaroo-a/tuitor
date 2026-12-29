// The `courses` rows mirror the config (SHELL-10, ADR 0017): the tables of sources and materials
// refer to them, so a course needs its row as soon as it exists, with or without a library.
import { existsSync, statSync } from 'node:fs';
import { courseSources, type AppConfig, type CourseConfig } from '@tutor/contracts';
import { CourseRepository, Library, type Db } from '@tutor/storage';
import { errorSummary, type Logger } from '../logger.js';

const LOG = 'storage';

/** The old `moodle_course_id` column, from the Moodle source the course has now. */
function rowConfig(course: CourseConfig): CourseConfig {
  const moodle = courseSources(course).find((source) => source.kind === 'moodle');
  return moodle ? { ...course, moodleCourseId: moodle.moodleCourseId } : course;
}

/**
 * The library of the config. Throws when its folder is not there: a new one is never created in
 * its place, because the disk with it may only be disconnected (ADR 0026).
 */
export function openCourseLibrary({
  libraryPath,
  courses,
}: Pick<AppConfig, 'libraryPath' | 'courses'>): Library {
  if (libraryPath !== undefined && !statSync(libraryPath).isDirectory()) {
    throw new Error('the library is not a folder');
  }
  return new Library({ libraryPath, courses });
}

function libraryOf(config: AppConfig, logger: Logger): Library | null {
  if (config.libraryPath === undefined) return null;
  try {
    if (!existsSync(config.libraryPath)) {
      logger.error(
        LOG,
        'library sync skipped: the library folder is not there and is not created; boards of new lessons go to the app data folder',
      );
      return null;
    }
    return openCourseLibrary(config);
  } catch (error) {
    logger.error(LOG, `library sync skipped: ${errorSummary(error)}`);
    return null;
  }
}

/** Idempotent. A failure of one course or of the library is logged and does not stop the rest. */
export function syncCourseRows(db: Db, config: AppConfig, logger: Logger): void {
  const rows = new CourseRepository(db);
  const library = libraryOf(config, logger);
  for (const course of config.courses) {
    try {
      rows.upsertFromConfig(rowConfig(course));
      library?.ensureCourse(course.id);
    } catch (error) {
      // A bad library path must not take the app down: the student fixes it in settings.
      logger.error(LOG, `library sync skipped for "${course.id}": ${errorSummary(error)}`);
    }
  }
}
