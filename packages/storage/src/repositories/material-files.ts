import {
  MaterialFileRow,
  toMaterialPath,
  type LibraryFile,
  type MaterialKind,
} from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';
import { materialPath } from './path.js';

export interface MaterialFileInput {
  courseId: string;
  relPath: string;
  sha256: string;
  /** Detected kind. The student's own choice (`kind_override`) is kept. */
  kind: MaterialKind;
}

/** `material_files`: one row per file of a course, with what the student changed about it. */
export class MaterialFileRepository {
  constructor(private readonly db: Db) {}

  /** Insert or take a new version. `hidden` and `kind_override` survive. */
  upsert(input: MaterialFileInput, now: Date = new Date()): MaterialFileRow {
    const relPath = materialPath(input.relPath);
    this.db
      .prepare(
        `INSERT INTO material_files (course_id, rel_path, sha256, kind, updated_at)
         VALUES (@courseId, @relPath, @sha256, @kind, @ts)
         ON CONFLICT (course_id, rel_path) DO UPDATE SET
           sha256 = excluded.sha256, kind = excluded.kind, updated_at = excluded.updated_at`,
      )
      .run({ ...input, relPath, ts: nowIso(now) });
    return this.get(input.courseId, relPath)!;
  }

  get(courseId: string, relPath: string): MaterialFileRow | undefined {
    const raw = this.db
      .prepare('SELECT * FROM material_files WHERE course_id = ? AND rel_path = ?')
      .get(courseId, toMaterialPath(relPath));
    return raw === undefined ? undefined : MaterialFileRow.parse(raw);
  }

  list(courseId: string): MaterialFileRow[] {
    return this.db
      .prepare('SELECT * FROM material_files WHERE course_id = ? ORDER BY rel_path')
      .all(courseId)
      .map((row) => MaterialFileRow.parse(row));
  }

  /** The files of a course in the shape `placeMaterial` takes. */
  libraryFiles(courseId: string): LibraryFile[] {
    const links = this.db
      .prepare(
        `SELECT rel_path, source_id AS sourceId, external_key AS externalKey
         FROM material_sources WHERE course_id = ?`,
      )
      .all(courseId) as { rel_path: string; sourceId: string; externalKey: string }[];
    const byPath = new Map<string, LibraryFile['links'][number][]>();
    for (const { rel_path, ...link } of links) {
      byPath.set(rel_path, [...(byPath.get(rel_path) ?? []), link]);
    }
    return this.list(courseId).map((file) => ({
      path: file.rel_path,
      sha256: file.sha256,
      links: byPath.get(file.rel_path) ?? [],
    }));
  }

  /** `null` returns to the detected kind. False when there is no such file. */
  setKindOverride(courseId: string, relPath: string, kind: MaterialKind | null): boolean {
    return this.set('kind_override', courseId, relPath, kind);
  }

  /** Hidden files are left out of material search. */
  setHidden(courseId: string, relPath: string, hidden: boolean): boolean {
    return this.set('hidden', courseId, relPath, hidden ? 1 : 0);
  }

  /** Forget a file: its source links, its indexed pages and the file row, together. */
  delete(courseId: string, relPath: string): boolean {
    const path = toMaterialPath(relPath);
    return this.db
      .transaction(() => {
        this.db
          .prepare('DELETE FROM materials WHERE course_id = ? AND rel_path = ?')
          .run(courseId, path);
        return (
          this.db
            .prepare('DELETE FROM material_files WHERE course_id = ? AND rel_path = ?')
            .run(courseId, path).changes > 0
        );
      })
      .immediate();
  }

  private set(
    column: 'hidden' | 'kind_override',
    courseId: string,
    relPath: string,
    value: string | number | null,
  ): boolean {
    return (
      this.db
        .prepare(
          `UPDATE material_files SET ${column} = ?, updated_at = ?
           WHERE course_id = ? AND rel_path = ?`,
        )
        .run(value, nowIso(), courseId, toMaterialPath(relPath)).changes > 0
    );
  }
}
