import {
  MaterialFileRow,
  toMaterialPath,
  type LibraryFile,
  type MaterialKind,
} from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';
import { MaterialRepository } from './materials.js';
import { materialPath } from './path.js';
import { SyncStateRepository } from './sync.js';

export interface MaterialFileInput {
  courseId: string;
  relPath: string;
  sha256: string;
  /** Detected kind. The student's own choice (`kind_override`) is kept. */
  kind: MaterialKind;
}

type FileLink = LibraryFile['links'][number];

/** No library path has a colon, so this never meets the index state of a file. */
const protectionKey = (relPath: string): string => `protected:${relPath}`;

const CHANGED = 'changed';

/** The link that stands for the student in `libraryFiles`. No source has an empty id. */
export const protection = (relPath: string): FileLink => ({ sourceId: '', externalKey: relPath });
export const isProtection = (link: FileLink): boolean => link.sourceId === '';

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

  /** Paths of all files of a course. */
  paths(courseId: string): string[] {
    return this.db
      .prepare('SELECT rel_path FROM material_files WHERE course_id = ? ORDER BY rel_path')
      .pluck()
      .all(courseId) as string[];
  }

  /**
   * The files of a course in the shape `placeMaterial` takes. The rows are not parsed again: for
   * a large course that alone would hold the app up.
   */
  libraryFiles(courseId: string): LibraryFile[] {
    const links = this.db
      .prepare(
        `SELECT rel_path, source_id AS sourceId, external_key AS externalKey
         FROM material_sources WHERE course_id = ?`,
      )
      .all(courseId) as { rel_path: string; sourceId: string; externalKey: string }[];
    const byPath = new Map<string, LibraryFile['links'][number][]>();
    for (const { rel_path, sourceId, externalKey } of links) {
      const known = byPath.get(rel_path);
      if (known) known.push({ sourceId, externalKey });
      else byPath.set(rel_path, [{ sourceId, externalKey }]);
    }
    const prefix = protectionKey('');
    const guarded = this.db
      .prepare(
        `SELECT substr(external_key, @from) FROM sync_state
         WHERE course_id = @courseId AND source_id = '' AND source_kind = 'local_index'
           AND substr(external_key, 1, @length) = @prefix`,
      )
      .pluck()
      .all({ courseId, prefix, length: prefix.length, from: prefix.length + 1 }) as string[];
    for (const path of guarded) byPath.set(path, [...(byPath.get(path) ?? []), protection(path)]);
    const files = this.db
      .prepare(
        'SELECT rel_path AS path, sha256 FROM material_files WHERE course_id = ? ORDER BY rel_path',
      )
      .all(courseId) as { path: string; sha256: string }[];
    return files.map(({ path, sha256 }) => ({ path, sha256, links: byPath.get(path) ?? [] }));
  }

  /** `null` returns to the detected kind. False when there is no such file. */
  setKindOverride(courseId: string, relPath: string, kind: MaterialKind | null): boolean {
    return this.set('kind_override', courseId, relPath, kind);
  }

  /** Hidden files are left out of material search. */
  setHidden(courseId: string, relPath: string, hidden: boolean): boolean {
    return this.set('hidden', courseId, relPath, hidden ? 1 : 0);
  }

  /**
   * The file may be the student's own: `libraryFiles` gives it one more link, so that
   * `placeMaterial` never puts another version in its place. `changed`: it surely is, with changes
   * of the student in it.
   */
  protect(courseId: string, relPath: string, changed = false): void {
    const externalKey = protectionKey(materialPath(relPath));
    new SyncStateRepository(this.db).put({
      courseId,
      sourceId: '',
      kind: 'local_index',
      externalKey,
      etagOrHash: changed ? CHANGED : null,
    });
  }

  /** The file was protected as `changed`. */
  isChangedCopy(courseId: string, relPath: string): boolean {
    const externalKey = protectionKey(materialPath(relPath));
    const key = { courseId, sourceId: '', kind: 'local_index', externalKey } as const;
    return new SyncStateRepository(this.db).get(key)?.etag_or_hash === CHANGED;
  }

  /** What the student chose for one file holds for another too: hidden, and the kind. */
  copyChoices(courseId: string, from: string, to: string): void {
    const file = this.get(courseId, from);
    if (!file) return;
    if (file.hidden === 1) this.setHidden(courseId, to, true);
    if (file.kind_override !== null) this.setKindOverride(courseId, to, file.kind_override);
  }

  /** Forget a file: its source links, its indexed pages and the file row, together. */
  delete(courseId: string, relPath: string): boolean {
    const path = toMaterialPath(relPath);
    return this.db
      .transaction(() => {
        new MaterialRepository(this.db).deleteByPath(courseId, relPath);
        this.db
          .prepare(
            `DELETE FROM sync_state WHERE course_id = ? AND source_id = ''
               AND source_kind = 'local_index' AND external_key = ?`,
          )
          .run(courseId, protectionKey(path ?? ''));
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
