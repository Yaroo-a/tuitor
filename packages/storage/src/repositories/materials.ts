import { MaterialRow, type MaterialKind, type TranscriptStatus } from '@tutor/contracts';
import type { Db } from '../database.js';
import { nowIso } from '../time.js';

export interface MaterialInput {
  courseId: string;
  kind: MaterialKind;
  /** Path relative to the course directory. */
  relPath: string;
  /** 1-based page for per-page slide entries; omit for whole documents. */
  pageNumber?: number | null;
  title: string;
  contentText?: string;
  sourceUrl?: string | null;
  sha256?: string | null;
  transcriptStatus?: TranscriptStatus | null;
  metadata?: Record<string, unknown>;
}

export interface MaterialSearchHit {
  material: MaterialRow;
  rank: number;
}

const COLUMNS = `course_id, kind, rel_path, page_number, title, content_text, source_url,
  sha256, transcript_status, metadata_json, created_at, updated_at`;

// NEVER use INSERT OR REPLACE / REPLACE INTO on `materials`: the implicit delete does not
// fire the FTS triggers and leaves ghosts in the index (ADR 0007). Upserts use ON CONFLICT.
const UPSERT_TAIL = `DO UPDATE SET
  kind = excluded.kind,
  title = excluded.title,
  content_text = excluded.content_text,
  source_url = excluded.source_url,
  sha256 = excluded.sha256,
  transcript_status = excluded.transcript_status,
  metadata_json = excluded.metadata_json,
  updated_at = excluded.updated_at`;

export class MaterialRepository {
  constructor(private readonly db: Db) {}

  /**
   * Insert or update by identity (course, rel_path[, page_number]). The two unique indexes
   * are partial, so the conflict target must repeat the index predicate.
   */
  upsert(input: MaterialInput, now: Date = new Date()): MaterialRow {
    const ts = nowIso(now);
    const page = input.pageNumber ?? null;
    const target =
      page === null
        ? 'ON CONFLICT (course_id, rel_path) WHERE page_number IS NULL'
        : 'ON CONFLICT (course_id, rel_path, page_number) WHERE page_number IS NOT NULL';
    this.db
      .prepare(
        `INSERT INTO materials (${COLUMNS})
         VALUES (@courseId, @kind, @relPath, @page, @title, @content, @sourceUrl,
                 @sha256, @status, @metadata, @ts, @ts)
         ${target} ${UPSERT_TAIL}`,
      )
      .run({
        courseId: input.courseId,
        kind: input.kind,
        relPath: input.relPath,
        page,
        title: input.title,
        content: input.contentText ?? '',
        sourceUrl: input.sourceUrl ?? null,
        sha256: input.sha256 ?? null,
        status: input.transcriptStatus ?? null,
        metadata: JSON.stringify(input.metadata ?? {}),
        ts,
      });
    const row = this.find(input.courseId, input.relPath, page);
    if (!row) throw new Error(`material ${input.relPath} missing after upsert`);
    return row;
  }

  find(
    courseId: string,
    relPath: string,
    pageNumber: number | null = null,
  ): MaterialRow | undefined {
    const raw =
      pageNumber === null
        ? this.db
            .prepare(
              'SELECT * FROM materials WHERE course_id = ? AND rel_path = ? AND page_number IS NULL',
            )
            .get(courseId, relPath)
        : this.db
            .prepare(
              'SELECT * FROM materials WHERE course_id = ? AND rel_path = ? AND page_number = ?',
            )
            .get(courseId, relPath, pageNumber);
    return raw === undefined ? undefined : MaterialRow.parse(raw);
  }

  listByCourse(courseId: string, kind?: MaterialKind): MaterialRow[] {
    const rows =
      kind === undefined
        ? this.db
            .prepare('SELECT * FROM materials WHERE course_id = ? ORDER BY rel_path, page_number')
            .all(courseId)
        : this.db
            .prepare(
              'SELECT * FROM materials WHERE course_id = ? AND kind = ? ORDER BY rel_path, page_number',
            )
            .all(courseId, kind);
    return rows.map((r) => MaterialRow.parse(r));
  }

  /** Delete a document and all its per-page entries (FTS triggers keep the index in sync). */
  deleteByPath(courseId: string, relPath: string): number {
    return this.db
      .prepare('DELETE FROM materials WHERE course_id = ? AND rel_path = ?')
      .run(courseId, relPath).changes;
  }

  /**
   * Minimal FTS5 search over title/content. `query` is reduced to plain word tokens (each
   * quoted), so user input cannot inject FTS syntax; the last term is a prefix match.
   */
  search(courseId: string, query: string, limit = 20): MaterialSearchHit[] {
    const terms = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (terms.length === 0) return [];
    const match = terms.map((t, i) => `"${t}"${i === terms.length - 1 ? '*' : ''}`).join(' ');
    const rows = this.db
      .prepare(
        `SELECT m.*, bm25(materials_fts) AS rank
         FROM materials_fts JOIN materials m ON m.id = materials_fts.rowid
         WHERE materials_fts MATCH ? AND m.course_id = ?
         ORDER BY rank LIMIT ?`,
      )
      .all(match, courseId, limit) as ({ rank: number } & Record<string, unknown>)[];
    return rows.map(({ rank, ...rest }) => ({ material: MaterialRow.parse(rest), rank }));
  }

  /** Throws if the FTS index is inconsistent with `materials`. */
  integrityCheck(): void {
    this.db
      .prepare("INSERT INTO materials_fts(materials_fts, rank) VALUES('integrity-check', 1)")
      .run();
  }
}
