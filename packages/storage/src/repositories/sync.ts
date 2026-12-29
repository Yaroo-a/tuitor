import { SourceStateRow, SyncStateRow, type SyncReport } from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';

export interface SourceStateInput {
  courseId: string;
  sourceId: string;
  status: SourceStateRow['status'];
  /** Kept from the previous sync when omitted. */
  lastSyncedAt?: Date | undefined;
  /** Cleared when omitted. */
  errorCode?: NonNullable<SourceStateRow['error_code']> | undefined;
  /** Kept from the previous sync when omitted. */
  report?: SyncReport | undefined;
}

/** `source_state`: the last sync of each source. */
export class SourceStateRepository {
  constructor(private readonly db: Db) {}

  save(input: SourceStateInput): void {
    this.db
      .prepare(
        `INSERT INTO source_state
           (course_id, source_id, status, last_synced_at, error_code, report_json)
         VALUES (@courseId, @sourceId, @status, @synced, @error, @report)
         ON CONFLICT (course_id, source_id) DO UPDATE SET
           status = excluded.status,
           last_synced_at = coalesce(excluded.last_synced_at, last_synced_at),
           error_code = excluded.error_code,
           report_json = coalesce(excluded.report_json, report_json)`,
      )
      .run({
        courseId: input.courseId,
        sourceId: input.sourceId,
        status: input.status,
        synced: input.lastSyncedAt === undefined ? null : nowIso(input.lastSyncedAt),
        error: input.errorCode ?? null,
        report: input.report === undefined ? null : JSON.stringify(input.report),
      });
  }

  get(courseId: string, sourceId: string): SourceStateRow | undefined {
    const raw = this.db
      .prepare('SELECT * FROM source_state WHERE course_id = ? AND source_id = ?')
      .get(courseId, sourceId);
    return raw === undefined ? undefined : SourceStateRow.parse(raw);
  }

  list(courseId: string): SourceStateRow[] {
    return this.db
      .prepare('SELECT * FROM source_state WHERE course_id = ? ORDER BY source_id')
      .all(courseId)
      .map((row) => SourceStateRow.parse(row));
  }

  delete(courseId: string, sourceId: string): void {
    this.db
      .prepare('DELETE FROM source_state WHERE course_id = ? AND source_id = ?')
      .run(courseId, sourceId);
  }
}

export interface SyncItemKey {
  courseId: string;
  /** `''` for an item of no course source. */
  sourceId: string;
  kind: SyncStateRow['source_kind'];
  externalKey: string;
}

export interface SyncItemInput extends SyncItemKey {
  etagOrHash?: string | null | undefined;
  remoteModifiedAt?: Date | null | undefined;
  status?: SyncStateRow['status'] | undefined;
  lastError?: string | null | undefined;
}

/** `sync_state`: what each source has already fetched, item by item. */
export class SyncStateRepository {
  constructor(private readonly db: Db) {}

  put(input: SyncItemInput, now: Date = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO sync_state (course_id, source_id, source_kind, external_key, etag_or_hash,
           remote_modified_at, status, last_error, last_synced_at)
         VALUES (@courseId, @sourceId, @kind, @externalKey, @etag, @modified, @status, @error, @ts)
         ON CONFLICT (course_id, source_id, source_kind, external_key) DO UPDATE SET
           etag_or_hash = excluded.etag_or_hash,
           remote_modified_at = excluded.remote_modified_at,
           status = excluded.status,
           last_error = excluded.last_error,
           last_synced_at = excluded.last_synced_at`,
      )
      .run({
        courseId: input.courseId,
        sourceId: input.sourceId,
        kind: input.kind,
        externalKey: input.externalKey,
        etag: input.etagOrHash ?? null,
        modified: input.remoteModifiedAt ? nowIso(input.remoteModifiedAt) : null,
        status: input.status ?? 'ok',
        error: input.lastError ?? null,
        ts: nowIso(now),
      });
  }

  get(key: SyncItemKey): SyncStateRow | undefined {
    const raw = this.db
      .prepare(
        `SELECT * FROM sync_state WHERE course_id = @courseId AND source_id = @sourceId
           AND source_kind = @kind AND external_key = @externalKey`,
      )
      .get(key);
    return raw === undefined ? undefined : SyncStateRow.parse(raw);
  }

  /** External keys of everything a source has on record, of one kind. */
  keys(courseId: string, sourceId: string, kind: SyncItemKey['kind']): string[] {
    return this.db
      .prepare(
        `SELECT external_key FROM sync_state
         WHERE course_id = ? AND source_id = ? AND source_kind = ? ORDER BY external_key`,
      )
      .pluck()
      .all(courseId, sourceId, kind) as string[];
  }

  deleteSource(courseId: string, sourceId: string): number {
    return this.db
      .prepare('DELETE FROM sync_state WHERE course_id = ? AND source_id = ?')
      .run(courseId, sourceId).changes;
  }
}
