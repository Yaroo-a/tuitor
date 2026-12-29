import { MaterialSourceRow } from '@tutor/contracts';
import type { Db } from '../database.js';
import { materialPath } from './path.js';

export interface MaterialSourceInput {
  courseId: string;
  sourceId: string;
  /** Name inside the source (relative path or remote id), never an absolute path. */
  externalKey: string;
  relPath: string;
}

/** `material_sources`: which source file brought which library file. */
export class MaterialSourceRepository {
  constructor(private readonly db: Db) {}

  /**
   * Point a source file at a library file. The `material_files` row must exist by the end of
   * the transaction.
   */
  link(input: MaterialSourceInput): void {
    const row = MaterialSourceRow.parse({
      course_id: input.courseId,
      source_id: input.sourceId,
      external_key: input.externalKey,
      rel_path: materialPath(input.relPath),
    });
    this.db
      .prepare(
        `INSERT INTO material_sources (course_id, source_id, external_key, rel_path)
         VALUES (@course_id, @source_id, @external_key, @rel_path)
         ON CONFLICT (course_id, source_id, external_key) DO UPDATE SET
           rel_path = excluded.rel_path`,
      )
      .run(row);
  }

  get(courseId: string, sourceId: string, externalKey: string): MaterialSourceRow | undefined {
    const raw = this.db
      .prepare(
        `SELECT * FROM material_sources
         WHERE course_id = ? AND source_id = ? AND external_key = ?`,
      )
      .get(courseId, sourceId, externalKey);
    return raw === undefined ? undefined : MaterialSourceRow.parse(raw);
  }

  list(courseId: string, sourceId?: string): MaterialSourceRow[] {
    return this.db
      .prepare(
        `SELECT * FROM material_sources
         WHERE course_id = @courseId AND (@sourceId IS NULL OR source_id = @sourceId)
         ORDER BY source_id, external_key`,
      )
      .all({ courseId, sourceId: sourceId ?? null })
      .map((row) => MaterialSourceRow.parse(row));
  }

  /** Library path of every file of a source, by its external key. */
  paths(courseId: string, sourceId: string): Map<string, string> {
    const rows = this.db
      .prepare(
        `SELECT external_key AS key, rel_path AS path FROM material_sources
         WHERE course_id = ? AND source_id = ?`,
      )
      .all(courseId, sourceId) as { key: string; path: string }[];
    return new Map(rows.map(({ key, path }) => [key, path]));
  }

  /** Forget one source file. The library file stays. */
  unlink(courseId: string, sourceId: string, externalKey: string): void {
    this.db
      .prepare(
        'DELETE FROM material_sources WHERE course_id = ? AND source_id = ? AND external_key = ?',
      )
      .run(courseId, sourceId, externalKey);
  }

  /**
   * Drop every link of a source and return the library paths no other source brings. The files
   * themselves stay: whether to delete them is the student's choice.
   */
  unlinkSource(courseId: string, sourceId: string): string[] {
    return this.db
      .transaction(() => {
        const orphans = this.db
          .prepare(
            `SELECT DISTINCT rel_path FROM material_sources AS own
             WHERE course_id = @courseId AND source_id = @sourceId AND NOT EXISTS (
               SELECT 1 FROM material_sources AS other
               WHERE other.course_id = own.course_id AND other.rel_path = own.rel_path
                 AND other.source_id <> own.source_id)
             ORDER BY rel_path`,
          )
          .pluck()
          .all({ courseId, sourceId }) as string[];
        this.db
          .prepare('DELETE FROM material_sources WHERE course_id = ? AND source_id = ?')
          .run(courseId, sourceId);
        return orphans;
      })
      .immediate();
  }
}
