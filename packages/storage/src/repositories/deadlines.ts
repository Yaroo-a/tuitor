import { createHash } from 'node:crypto';
import { DeadlineRow, type DeadlineKind } from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';

export interface MoodleDeadlineInput {
  /** Of the thing in Moodle, unique under its prefix. */
  readonly key: string;
  readonly title: string;
  readonly kind: DeadlineKind;
  readonly dueAt: Date;
}

/** `deadlines`: the dates Moodle gives. Manual ones live in the config and are not touched here. */
export class DeadlineRepository {
  constructor(private readonly db: Db) {}

  /**
   * Makes the Moodle deadlines under `prefix` be exactly these. A moved one keeps its id, also
   * after the database was lost, so that the course plan still points to it.
   */
  replaceMoodle(
    courseId: string,
    prefix: string,
    deadlines: readonly MoodleDeadlineInput[],
    now: Date = new Date(),
  ): void {
    const put = this.db.prepare(
      `INSERT INTO deadlines
         (id, course_id, title, kind, source, external_id, due_at, created_at, updated_at)
       VALUES (@id, @courseId, @title, @kind, 'moodle', @externalId, @dueAt, @ts, @ts)
       ON CONFLICT (id) DO UPDATE SET
         title = excluded.title, kind = excluded.kind, due_at = excluded.due_at,
         updated_at = excluded.updated_at
       WHERE title <> excluded.title OR kind <> excluded.kind OR due_at <> excluded.due_at`,
    );
    const drop = this.db.prepare('DELETE FROM deadlines WHERE id = ?');
    this.db
      .transaction(() => {
        const gone = new Set(
          this.db
            .prepare(
              `SELECT id FROM deadlines WHERE course_id = ? AND source = 'moodle'
                 AND substr(external_id, 1, length(?)) = ?`,
            )
            .pluck()
            .all(courseId, prefix, prefix) as string[],
        );
        for (const { key, title, kind, dueAt } of deadlines) {
          const externalId = `${prefix}${key}`;
          const hash = createHash('sha256').update(`${courseId}\n${externalId}`).digest('hex');
          const id = `moodle-${hash.slice(0, 32)}`;
          gone.delete(id);
          put.run({
            ...{ id, courseId, title, kind, externalId },
            dueAt: nowIso(dueAt),
            ts: nowIso(now),
          });
        }
        for (const id of gone) drop.run(id);
      })
      .immediate();
  }

  /** From the earliest on. */
  list(courseId: string): DeadlineRow[] {
    return this.db
      .prepare('SELECT * FROM deadlines WHERE course_id = ? ORDER BY due_at, id')
      .all(courseId)
      .map((row) => DeadlineRow.parse(row));
  }
}
