import {
  MaterialRow,
  toMaterialPath,
  type MaterialKind,
  type TranscriptStatus,
} from '@tutor/contracts';
import type { Db } from '../database.js';
import { normalizeText } from '../search/text.js';
import { nowIso } from '../time.js';
import { MaterialFileRepository } from './material-files.js';
import { materialPath } from './path.js';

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

export interface DocumentPageInput {
  /** 1-based. */
  number: number;
  text: string;
}

export type DocumentInput = Omit<MaterialInput, 'pageNumber' | 'contentText' | 'title'> & {
  /** Defaults to the file name. */
  title?: string;
  /**
   * Hash of the source file. A document with the same hash and description is not indexed again.
   * Put whatever else changes the text (e.g. the extractor) into `metadata`.
   */
  sha256?: string | null;
} & ({ pages: readonly DocumentPageInput[] } | { text: string });

export interface ReplaceResult {
  /** `no_text`: nothing searchable; old rows are gone and nothing marks the file as indexed. */
  status: 'indexed' | 'unchanged' | 'no_text';
  /** The canonical path the rows are stored under. */
  relPath: string;
}

interface StoredRow {
  kind: string;
  title: string;
  page_number: number | null;
  source_url: string | null;
  sha256: string | null;
  transcript_status: string | null;
  metadata_json: string;
  created_at: string;
}

const SEARCHABLE = /[\p{L}\p{N}]/u;

export const MATERIAL_COLUMNS = `course_id, kind, rel_path, page_number, title, content_text, source_url,
  sha256, transcript_status, metadata_json, created_at, updated_at`;

function pageNumbers(numbers: readonly (number | null)[]): string {
  return numbers
    .map((n) => n ?? 0)
    .sort((a, b) => a - b)
    .join();
}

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

  /** What `LocalIndexRepository` recorded about a file no longer holds. */
  private forgetIndex(courseId: string, relPath: string): void {
    this.db
      .prepare(
        `DELETE FROM sync_state WHERE course_id = ? AND source_id = ''
           AND source_kind = 'local_index' AND external_key = ?`,
      )
      .run(courseId, relPath);
  }

  /**
   * Replace every row of one file (all its pages) in one transaction, so that a shorter version
   * leaves no old pages in the table or in the search index.
   *
   * With a `sha256` the `material_files` row is written in the same transaction, also for
   * `no_text`: the file is in the library although nothing of it is indexed. So an equal hash
   * there does not mean «indexed»; only this method's `unchanged` does. To link sources too,
   * wrap this call and `MaterialSourceRepository.link` in one `db.transaction`.
   */
  replaceDocument(input: DocumentInput, now: Date = new Date()): ReplaceResult {
    const relPath = materialPath(input.relPath);
    const ts = nowIso(now);
    const title = normalizeText(input.title ?? relPath.slice(relPath.lastIndexOf('/') + 1));
    const pages: { number: number | null; text: string }[] = (
      'pages' in input ? [...input.pages] : [{ number: null, text: input.text }]
    ).map((page) => ({ number: page.number, text: normalizeText(page.text) }));
    const common = {
      courseId: input.courseId,
      kind: input.kind,
      relPath,
      title,
      sourceUrl: input.sourceUrl ?? null,
      sha256: input.sha256 ?? null,
      status: input.transcriptStatus ?? null,
      metadata: JSON.stringify(input.metadata ?? {}),
    };
    // A video without subtitles is recorded although it has no text.
    const empty = common.status !== 'missing' && !pages.some((page) => SEARCHABLE.test(page.text));

    const replace = this.db.transaction((): ReplaceResult => {
      this.forgetIndex(common.courseId, relPath);
      if (common.sha256 !== null) {
        const files = new MaterialFileRepository(this.db);
        const file = files.get(common.courseId, relPath);
        if (file?.sha256 !== common.sha256 || file.kind !== common.kind) {
          files.upsert(
            { courseId: common.courseId, relPath, sha256: common.sha256, kind: common.kind },
            now,
          );
        }
      }
      const old = this.db
        .prepare('SELECT * FROM materials WHERE course_id = ? AND rel_path = ?')
        .all(common.courseId, relPath) as StoredRow[];
      const unchanged =
        !empty &&
        common.sha256 !== null &&
        old.length === pages.length &&
        pageNumbers(old.map((row) => row.page_number)) ===
          pageNumbers(pages.map((page) => page.number)) &&
        old.every(
          (row) =>
            row.sha256 === common.sha256 &&
            row.kind === common.kind &&
            row.title === title &&
            row.source_url === common.sourceUrl &&
            row.transcript_status === common.status &&
            row.metadata_json === common.metadata,
        );
      if (unchanged) return { status: 'unchanged', relPath };

      this.db
        .prepare('DELETE FROM materials WHERE course_id = ? AND rel_path = ?')
        .run(common.courseId, relPath);
      if (empty) return { status: 'no_text', relPath };

      const insert = this.db.prepare(
        `INSERT INTO materials (${MATERIAL_COLUMNS})
         VALUES (@courseId, @kind, @relPath, @page, @title, @content, @sourceUrl,
                 @sha256, @status, @metadata, @created, @ts)`,
      );
      const created = old.map((row) => row.created_at).sort()[0] ?? ts;
      for (const page of pages) {
        insert.run({ ...common, page: page.number, content: page.text, created, ts });
      }
      return { status: 'indexed', relPath };
    });
    return replace.immediate();
  }

  /**
   * Insert or update by identity (course, rel_path[, page_number]). The two unique indexes
   * are partial, so the conflict target must repeat the index predicate.
   */
  upsert(input: MaterialInput, now: Date = new Date()): MaterialRow {
    const ts = nowIso(now);
    const relPath = materialPath(input.relPath);
    const page = input.pageNumber ?? null;
    const target =
      page === null
        ? 'ON CONFLICT (course_id, rel_path) WHERE page_number IS NULL'
        : 'ON CONFLICT (course_id, rel_path, page_number) WHERE page_number IS NOT NULL';
    this.forgetIndex(input.courseId, relPath);
    this.db
      .prepare(
        `INSERT INTO materials (${MATERIAL_COLUMNS})
         VALUES (@courseId, @kind, @relPath, @page, @title, @content, @sourceUrl,
                 @sha256, @status, @metadata, @ts, @ts)
         ${target} ${UPSERT_TAIL}`,
      )
      .run({
        courseId: input.courseId,
        kind: input.kind,
        relPath,
        page,
        title: normalizeText(input.title),
        content: normalizeText(input.contentText ?? ''),
        sourceUrl: input.sourceUrl ?? null,
        sha256: input.sha256 ?? null,
        status: input.transcriptStatus ?? null,
        metadata: JSON.stringify(input.metadata ?? {}),
        ts,
      });
    const row = this.find(input.courseId, relPath, page);
    if (!row) throw new Error(`material ${relPath} missing after upsert`);
    return row;
  }

  find(
    courseId: string,
    relPath: string,
    pageNumber: number | null = null,
  ): MaterialRow | undefined {
    const path = toMaterialPath(relPath);
    if (path === null) return undefined;
    const raw =
      pageNumber === null
        ? this.db
            .prepare(
              'SELECT * FROM materials WHERE course_id = ? AND rel_path = ? AND page_number IS NULL',
            )
            .get(courseId, path)
        : this.db
            .prepare(
              'SELECT * FROM materials WHERE course_id = ? AND rel_path = ? AND page_number = ?',
            )
            .get(courseId, path, pageNumber);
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
    const path = toMaterialPath(relPath);
    if (path === null) return 0;
    this.forgetIndex(courseId, path);
    return this.db
      .prepare('DELETE FROM materials WHERE course_id = ? AND rel_path = ?')
      .run(courseId, path).changes;
  }

  /** Throws if the FTS index is inconsistent with `materials`. */
  integrityCheck(): void {
    this.db
      .prepare("INSERT INTO materials_fts(materials_fts, rank) VALUES('integrity-check', 1)")
      .run();
  }
}
