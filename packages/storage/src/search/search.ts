import type { MaterialKind } from '@tutor/contracts';
import type { Db } from '../database.js';
import { matchGroups, type QueryOptions } from './query.js';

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

interface Row {
  kind: MaterialKind;
  rel_path: string;
  page_number: number | null;
  title: string;
  snippet: string;
  rank: number;
}

const MARK_START = '\u0002';
const MARK_END = '\u0003';
const MARKS = new RegExp(`[${MARK_START}${MARK_END}]`, 'g');
const MAX_SNIPPET_CHARS = 1000;
const MAX_TITLE_CHARS = 300;

export class MaterialSearch {
  constructor(
    private readonly db: Db,
    private readonly deps: MaterialSearchDeps,
  ) {}

  /**
   * Search one course. All words must be on the page; when no page has them all, pages with any
   * of them are returned, best first. Files the student hid are left out, and `kind` is the one
   * the student chose, if any.
   */
  search(courseId: string, query: string, options: SearchOptions = {}): SearchResult {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 10) || 1, 1), 50);
    if (this.deps.isArchived(courseId)) return { results: [], total: 0 };
    // One read transaction: the vocabulary and the index are seen in the same state.
    return this.db.transaction(() => {
      const groups = matchGroups(this.db, query, options);
      if (groups.length === 0) return { results: [], total: 0 };
      const all = this.run(courseId, groups.join(' AND '), options.kinds, limit);
      if (all.total > 0 || groups.length === 1) return all;
      return this.run(courseId, groups.join(' OR '), options.kinds, limit);
    })();
  }

  private run(
    courseId: string,
    match: string,
    kinds: readonly MaterialKind[] | undefined,
    limit: number,
  ): SearchResult {
    const wanted = kinds === undefined ? undefined : new Set(kinds);
    const rows = this.db
      .prepare(
        `SELECT coalesce(f.kind_override, m.kind) AS kind, m.rel_path, m.page_number, m.title,
                snippet(materials_fts, 1, '${MARK_START}', '${MARK_END}', '…', 32) AS snippet,
                bm25(materials_fts, 2.0, 1.0) AS rank
         FROM materials_fts JOIN materials m ON m.id = materials_fts.rowid
         LEFT JOIN material_files f ON f.course_id = m.course_id AND f.rel_path = m.rel_path
         WHERE materials_fts MATCH ? AND m.course_id = ? AND coalesce(f.hidden, 0) = 0
         ORDER BY rank, m.rel_path, m.page_number`,
      )
      .iterate(match, courseId) as IterableIterator<Row>;

    const results: MaterialHit[] = [];
    // Every page of a document carries its title: a title-only match is reported once.
    const titleOnly = new Set<string>();
    let total = 0;
    for (const row of rows) {
      if (wanted && !wanted.has(row.kind)) continue;
      if (!row.snippet.includes(MARK_START)) {
        if (titleOnly.has(row.rel_path)) continue;
        titleOnly.add(row.rel_path);
      }
      total += 1;
      if (results.length >= limit) continue;
      results.push({
        courseId,
        kind: row.kind,
        path: row.rel_path,
        ...(row.page_number === null ? {} : { page: row.page_number }),
        title: row.title.slice(0, MAX_TITLE_CHARS),
        snippet: row.snippet
          .replace(MARKS, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_SNIPPET_CHARS),
        score: -row.rank,
      });
    }
    return { results, total };
  }
}
