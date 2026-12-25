// Reads and writes of `material_files`, `material_sources` and `source_state` (migration 0002).
// Parameterized SQL only; rows are validated on the way out.
import {
  MaterialFileRow,
  MaterialSourceRow,
  SourceStateRow,
  SyncReport,
  type MaterialEntry,
  type MaterialKind,
} from '@tutor/contracts';
import { MaterialRepository, nowIso, type Db, type Library } from '@tutor/storage';
import { rmSync } from 'node:fs';

/** `MaterialListResponse` limit. */
const MAX_MATERIALS = 10_000;

function entry(row: MaterialFileRow, sourceIds: string[]): MaterialEntry {
  return {
    path: row.rel_path,
    kind: row.kind_override ?? row.kind,
    kindChanged: row.kind_override !== null,
    hidden: row.hidden === 1,
    sourceIds: sourceIds.slice(0, 50),
  };
}

function sourcesOf(db: Db, courseId: string, path?: string): Map<string, string[]> {
  const rows = db
    .prepare(
      `SELECT * FROM material_sources WHERE course_id = @courseId
         AND (@path IS NULL OR rel_path = @path) ORDER BY source_id, external_key`,
    )
    .all({ courseId, path: path ?? null });
  const byPath = new Map<string, string[]>();
  for (const raw of rows) {
    const row = MaterialSourceRow.parse(raw);
    const ids = byPath.get(row.rel_path) ?? [];
    if (!ids.includes(row.source_id)) ids.push(row.source_id);
    byPath.set(row.rel_path, ids);
  }
  return byPath;
}

export function listMaterials(db: Db, courseId: string): MaterialEntry[] {
  const sources = sourcesOf(db, courseId);
  return db
    .prepare('SELECT * FROM material_files WHERE course_id = ? ORDER BY rel_path LIMIT ?')
    .all(courseId, MAX_MATERIALS)
    .map((raw) => {
      const row = MaterialFileRow.parse(raw);
      return entry(row, sources.get(row.rel_path) ?? []);
    });
}

/** `null` when the course has no such file. `kind: null` returns to the detected kind. */
export function updateMaterial(
  db: Db,
  courseId: string,
  path: string,
  change: {
    readonly kind?: MaterialKind | null | undefined;
    readonly hidden?: boolean | undefined;
  },
): MaterialEntry | null {
  db.prepare(
    `UPDATE material_files SET
       kind_override = CASE WHEN @setKind = 1 THEN @kind ELSE kind_override END,
       hidden = COALESCE(@hidden, hidden),
       updated_at = @now
     WHERE course_id = @courseId AND rel_path = @path`,
  ).run({
    courseId,
    path,
    setKind: change.kind === undefined ? 0 : 1,
    kind: change.kind ?? null,
    hidden: change.hidden === undefined ? null : Number(change.hidden),
    now: nowIso(),
  });
  const raw = db
    .prepare('SELECT * FROM material_files WHERE course_id = ? AND rel_path = ?')
    .get(courseId, path);
  if (raw === undefined) return null;
  return entry(MaterialFileRow.parse(raw), sourcesOf(db, courseId, path).get(path) ?? []);
}

/**
 * Forgets a removed source. With `deleteFrom`, the files that no other source brought leave the
 * database and the library. Returns how many files could not be deleted.
 */
export function removeSourceRecords(
  db: Db,
  courseId: string,
  sourceId: string,
  deleteFrom: Library | null,
): number {
  const orphans = db.transaction((): string[] => {
    const own = db
      .prepare(
        'SELECT DISTINCT rel_path FROM material_sources WHERE course_id = ? AND source_id = ?',
      )
      .pluck()
      .all(courseId, sourceId) as string[];
    for (const table of ['material_sources', 'source_state', 'sync_state']) {
      // Table names are the literals above.
      db.prepare(`DELETE FROM ${table} WHERE course_id = ? AND source_id = ?`).run(
        courseId,
        sourceId,
      );
    }
    if (!deleteFrom) return [];
    const linked = db.prepare(
      'SELECT 1 FROM material_sources WHERE course_id = ? AND rel_path = ?',
    );
    const pages = new MaterialRepository(db);
    const forget = db.prepare('DELETE FROM material_files WHERE course_id = ? AND rel_path = ?');
    return own.filter((path) => {
      if (linked.get(courseId, path) !== undefined) return false;
      pages.deleteByPath(courseId, path);
      forget.run(courseId, path);
      return true;
    });
  })();

  let failed = 0;
  for (const path of orphans) {
    try {
      // Stays inside the course directory, symlinks included; one file, never a directory.
      rmSync(deleteFrom!.resolveInCourse(courseId, path), { force: true });
    } catch {
      failed += 1;
    }
  }
  return failed;
}

export interface SourceRecord {
  readonly status: 'never' | 'ok' | 'error';
  readonly lastSyncedAt?: string | undefined;
  readonly errorCode?: SourceStateRow['error_code'] | undefined;
  readonly report?: SyncReport | undefined;
}

export function readSourceRecord(db: Db, courseId: string, sourceId: string): SourceRecord | null {
  const raw = db
    .prepare('SELECT * FROM source_state WHERE course_id = ? AND source_id = ?')
    .get(courseId, sourceId);
  if (raw === undefined) return null;
  const row = SourceStateRow.parse(raw);
  const report =
    row.report_json === null ? undefined : SyncReport.safeParse(JSON.parse(row.report_json)).data;
  return {
    // `syncing` is never written: it lives in the queue only.
    status: row.status === 'syncing' ? 'never' : row.status,
    ...(row.last_synced_at === null ? {} : { lastSyncedAt: row.last_synced_at }),
    ...(row.error_code === null ? {} : { errorCode: row.error_code }),
    ...(report === undefined ? {} : { report }),
  };
}

export function writeSourceRecord(
  db: Db,
  courseId: string,
  sourceId: string,
  record: SourceRecord,
): void {
  db.prepare(
    `INSERT INTO source_state (course_id, source_id, status, last_synced_at, error_code, report_json)
     VALUES (@courseId, @sourceId, @status, @lastSyncedAt, @errorCode, @report)
     ON CONFLICT (course_id, source_id) DO UPDATE SET
       status = excluded.status,
       last_synced_at = excluded.last_synced_at,
       error_code = excluded.error_code,
       report_json = excluded.report_json`,
  ).run({
    courseId,
    sourceId,
    status: record.status,
    lastSyncedAt: record.lastSyncedAt ?? null,
    errorCode: record.errorCode ?? null,
    report: record.report === undefined ? null : JSON.stringify(record.report),
  });
}

/** Deadlines that Moodle sync stored (INGEST-04); manual ones come from the config. */
export function moodleDeadlines(db: Db, courseId: string): unknown[] {
  return db
    .prepare(
      "SELECT * FROM deadlines WHERE course_id = ? AND source = 'moodle' ORDER BY due_at LIMIT 100",
    )
    .all(courseId);
}
