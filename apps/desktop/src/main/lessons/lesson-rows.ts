// The `lessons` table (SHELL-18). All its SQL in main is here, behind `LessonRows`, so that LESSON-04
// can move it to `@tutor/storage` in one step.
import { LessonRow, type LessonId } from '@tutor/contracts';
import type { Db } from '@tutor/storage';

/** What is known about a lesson when it starts. */
export interface StartedLesson {
  readonly id: LessonId;
  readonly courseId: string;
  readonly templateId: string;
  readonly title: string;
  readonly stageId: string;
  readonly providerId: string;
  readonly startedAt: string;
}

export interface LessonRows {
  /** Does nothing if the lesson has its row. */
  add(lesson: StartedLesson): void;
  get(lessonId: LessonId): LessonRow | null;
  /** Newest first. */
  list(courseId: string, limit: number): LessonRow[];
  /** The student stopped it, so it can be continued (ADR 0021). */
  pause(lessonId: LessonId): void;
  /** No lesson runs when the app starts: one still `active` was cut off by a crash. */
  pauseAll(): void;
  /** The lesson has a file on disk from now on. */
  setFile(lessonId: LessonId, relPath: string): void;
}

export function createLessonRows(db: Db, now: () => Date = () => new Date()): LessonRows {
  const ts = (): string => now().toISOString();
  const pause = `UPDATE lessons SET status = 'paused', updated_at = @ts WHERE status = 'active'`;
  return {
    add: ({ id, courseId, templateId, title, stageId, providerId, startedAt }) => {
      db.prepare(
        `INSERT INTO lessons
           (id, course_id, template_id, title, current_stage, provider_id, started_at, updated_at)
         VALUES (@id, @courseId, @templateId, @title, @stageId, @providerId, @startedAt, @ts)
         ON CONFLICT (id) DO NOTHING`,
      ).run({ id, courseId, templateId, title, stageId, providerId, startedAt, ts: ts() });
    },
    get: (lessonId) => {
      const row = db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId);
      return row === undefined ? null : LessonRow.parse(row);
    },
    list: (courseId, limit) =>
      db
        .prepare(
          `SELECT * FROM lessons WHERE course_id = ?
           ORDER BY started_at DESC, rowid DESC LIMIT ?`,
        )
        .all(courseId, limit)
        .map((row) => LessonRow.parse(row)),
    pause: (lessonId) => {
      db.prepare(`${pause} AND id = @lessonId`).run({ lessonId, ts: ts() });
    },
    pauseAll: () => {
      db.prepare(pause).run({ ts: ts() });
    },
    setFile: (lessonId, relPath) => {
      db.prepare(
        `UPDATE lessons SET lesson_rel_path = @relPath, updated_at = @ts
         WHERE id = @lessonId AND lesson_rel_path IS NOT @relPath`,
      ).run({ lessonId, relPath, ts: ts() });
    },
  };
}
