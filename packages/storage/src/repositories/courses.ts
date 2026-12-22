import { CourseRow, type CourseConfig } from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';

export class CourseRepository {
  constructor(private readonly db: Db) {}

  /** Insert or update a course from user config. `created_at` is preserved on update. */
  upsertFromConfig(course: CourseConfig, now: Date = new Date()): CourseRow {
    const ts = nowIso(now);
    this.db
      .prepare(
        `INSERT INTO courses (id, title, moodle_course_id, syllabus_rel_path, created_at, updated_at)
         VALUES (@id, @title, @moodle, @syllabus, @ts, @ts)
         ON CONFLICT (id) DO UPDATE SET
           title = excluded.title,
           moodle_course_id = excluded.moodle_course_id,
           syllabus_rel_path = excluded.syllabus_rel_path,
           updated_at = excluded.updated_at`,
      )
      .run({
        id: course.id,
        title: course.title,
        moodle: course.moodleCourseId ?? null,
        syllabus: course.syllabusPath ?? null,
        ts,
      });
    const row = this.get(course.id);
    if (!row) throw new Error(`course ${course.id} missing after upsert`);
    return row;
  }

  get(id: string): CourseRow | undefined {
    const raw = this.db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
    return raw === undefined ? undefined : CourseRow.parse(raw);
  }

  list(): CourseRow[] {
    return this.db
      .prepare('SELECT * FROM courses ORDER BY id')
      .all()
      .map((r) => CourseRow.parse(r));
  }
}
