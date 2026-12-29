import type { MaterialKind } from '@tutor/contracts';
import type { Db } from '../database.js';
import { matchGroups, Vocabulary, type QueryOptions } from './query.js';

export interface MaterialHit {
  courseId: string;
  kind: MaterialKind;
  /** Course-relative path; never absolute. */
  path: string;
  /** 1-based page; absent for whole documents (notes, transcripts, assignments). */
  page?: number;
  title: string;
  snippet: string;
  /** Higher is better. */
  score: number;
}

export interface SearchResult {
  results: MaterialHit[];
  /** Matching pages and documents, including those past the limit. */
  total: number;
}

export interface SearchOptions extends QueryOptions {
  /** Default 10, at most 50 (the `search_materials` bounds). */
  limit?: number | undefined;
  kinds?: readonly MaterialKind[] | undefined;
}

export interface MaterialSearchDeps {
  /** Archived courses (`CourseConfig.archived`, ADR 0017) return nothing. */
  isArchived: (courseId: string) => boolean;
}

interface Match {
  id: number;
  kind: MaterialKind;
  rel_path: string;
  page_number: number | null;
  rank: number;
}

const MAX_SNIPPET_CHARS = 1000;
const MAX_TITLE_CHARS = 300;

/** Keep one instance per connection: it remembers the vocabulary between queries. */
export class MaterialSearch {
  private readonly vocabulary: Vocabulary;

  constructor(
    private readonly db: Db,
    private readonly deps: MaterialSearchDeps,
  ) {
    this.vocabulary = new Vocabulary(db);
  }

  /**
   * Search one course. All words must be on the page; when no page has them all, pages with any
   * of them are returned, best first. Files the student hid are left out, and `kind` is the one
   * the student chose, if any. A document that is being indexed is left out until it is whole.
   */
  search(courseId: string, query: string, options: SearchOptions = {}): SearchResult {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 10) || 1, 1), 50);
    if (this.deps.isArchived(courseId)) return { results: [], total: 0 };
    // Inside a caller's transaction the index may hold writes that are later rolled back,
    // which no change counter shows: nothing read there is kept.
    const uncommitted = this.db.inTransaction;
    // One read transaction: the vocabulary and the index are seen in the same state.
    return this.db.transaction(() => {
      this.vocabulary.refresh(uncommitted);
      const groups = matchGroups(this.vocabulary, query, options);
      if (groups.length === 0) return { results: [], total: 0 };
      const all = this.run(courseId, groups, ' AND ', options.kinds, limit);
      if (all.total > 0 || groups.length === 1) return all;
      return this.run(courseId, groups, ' OR ', options.kinds, limit);
    })();
  }

  private run(
    courseId: string,
    groups: readonly string[],
    operator: ' AND ' | ' OR ',
    kinds: readonly MaterialKind[] | undefined,
    limit: number,
  ): SearchResult {
    const match = groups.join(operator);
    const wanted = kinds === undefined ? undefined : new Set(kinds);
    // Ids and ranks only: a snippet costs far more than a match, so it is made for the
    // returned rows alone.
    const matches = this.db
      .prepare(
        `SELECT m.id, coalesce(f.kind_override, m.kind) AS kind, m.rel_path, m.page_number,
                bm25(materials_fts, 2.0, 1.0) AS rank
         FROM materials_fts JOIN materials m ON m.id = materials_fts.rowid
         LEFT JOIN material_files f ON f.course_id = m.course_id AND f.rel_path = m.rel_path
         WHERE materials_fts MATCH ? AND m.course_id = ? AND coalesce(f.hidden, 0) = 0
           AND NOT EXISTS (
             SELECT 1 FROM sync_state s
             WHERE s.course_id = m.course_id AND s.source_id = '' AND s.source_kind = 'local_index'
               AND s.external_key = m.rel_path AND s.status = 'pending')
         ORDER BY rank, m.rel_path, m.page_number`,
      )
      .all(match, courseId) as Match[];
    const inContent = new Set(
      this.db
        .prepare('SELECT rowid FROM materials_fts WHERE materials_fts MATCH ?')
        .pluck()
        .all(`content_text : (${groups.join(' OR ')})`) as number[],
    );

    const picked: Match[] = [];
    // Every page of a document carries its title: a title-only match is reported once.
    const titleOnly = new Set<string>();
    let total = 0;
    for (const row of matches) {
      if (wanted && !wanted.has(row.kind)) continue;
      if (!inContent.has(row.id)) {
        if (titleOnly.has(row.rel_path)) continue;
        titleOnly.add(row.rel_path);
      }
      total += 1;
      if (picked.length < limit) picked.push(row);
    }

    // The CAST matters: better-sqlite3 binds a JS number as REAL, and FTS5 silently ignores
    // `rowid = <real>`, returning the first match of the whole index instead.
    const details = this.db.prepare(
      `SELECT m.title, snippet(materials_fts, 1, '', '', '…', 32) AS snippet
       FROM materials_fts JOIN materials m ON m.id = materials_fts.rowid
       WHERE materials_fts MATCH ? AND materials_fts.rowid = CAST(? AS INTEGER)`,
    );
    const results = picked.map((row): MaterialHit => {
      const { title, snippet } = details.get(match, row.id) as { title: string; snippet: string };
      return {
        courseId,
        kind: row.kind,
        path: row.rel_path,
        ...(row.page_number === null ? {} : { page: row.page_number }),
        title: title.slice(0, MAX_TITLE_CHARS),
        snippet: snippet.replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_CHARS),
        score: -row.rank,
      };
    });
    return { results, total };
  }
}
