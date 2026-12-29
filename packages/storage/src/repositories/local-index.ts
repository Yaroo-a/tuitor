import type { MaterialKind } from '@tutor/contracts';
import { DEFAULT_AUTOMERGE, type Db } from '../database.js';
import { normalizeText } from '../search/text.js';
import { nowIso } from '../time.js';
import { MATERIAL_COLUMNS, type DocumentPageInput } from './materials.js';
import { materialPath } from './path.js';
import { SyncStateRepository, type SyncItemKey } from './sync.js';

export interface IndexedDocument {
  courseId: string;
  relPath: string;
  kind: MaterialKind;
  sha256: string;
  /** Pages without text may be left out. */
  pages: readonly DocumentPageInput[];
}

/** Change it when the text of the same file would come out differently: all files are read again. */
const INDEX_VERSION = '1';
/** One slice holds the event loop about this long; a single page may take a little more. */
const SLICE_MS = 10;
const MERGE_PAGES = 32;

const FAILED = ':failed:';

const version = (sha256: string): string => `${sha256}:${INDEX_VERSION}`;

/**
 * The indexed text of library files, and for each file whether it is up to date. Indexing a book
 * takes seconds, so the work is cut into short transactions: `clear` and `write` are generators,
 * and the caller lets the event loop run between their steps. From the first step to the last the
 * document is `pending` and search leaves it out, so nobody sees half of it or its old text. A
 * document whose steps were not finished stays `pending` and is not `isCurrent`.
 */
export class LocalIndexRepository {
  private readonly states: SyncStateRepository;

  constructor(private readonly db: Db) {
    this.states = new SyncStateRepository(db);
  }

  /** This content has been dealt with: indexed, without text, or not readable. */
  isCurrent(courseId: string, relPath: string, sha256: string): boolean {
    const state = this.states.get(this.key(courseId, relPath));
    if (state?.etag_or_hash !== version(sha256) || state.status === 'pending') return false;
    if (state.status !== 'ok') return true;
    const row = this.db
      .prepare('SELECT 1 FROM materials WHERE course_id = ? AND rel_path = ? AND sha256 = ?')
      .get(courseId, materialPath(relPath), sha256);
    return row !== undefined;
  }

  /** Why the text of a file is not there: a code, `null` when it is or was never asked for. */
  problem(courseId: string, relPath: string): string | null {
    return this.states.get(this.key(courseId, relPath))?.last_error ?? null;
  }

  /** Takes a document out of search at once, before its new text is ready. */
  begin(courseId: string, relPath: string): void {
    this.states.put({ ...this.key(courseId, relPath), status: 'pending' });
  }

  /** Removes all text of a file. */
  *clear(courseId: string, relPath: string): Generator<undefined, void> {
    const path = materialPath(relPath);
    const next = this.db
      .prepare('SELECT id FROM materials WHERE course_id = ? AND rel_path = ? LIMIT 1')
      .pluck();
    if (next.get(courseId, path) === undefined) return;
    this.begin(courseId, path);
    const remove = this.db.prepare('DELETE FROM materials WHERE id = ?');
    yield* this.slices(() => {
      const id = next.get(courseId, path);
      if (id === undefined) return false;
      remove.run(id);
      return true;
    });
  }

  /** Replaces the text of a file. Without a single page the file is recorded as `no_text`. */
  *write(document: IndexedDocument, now: Date = new Date()): Generator<undefined, void> {
    const { courseId, sha256, pages } = document;
    const relPath = materialPath(document.relPath);
    this.begin(courseId, relPath);
    yield* this.clear(courseId, relPath);
    const insert = this.db.prepare(
      `INSERT INTO materials (${MATERIAL_COLUMNS})
       VALUES (@courseId, @kind, @relPath, @page, @title, @content, NULL,
               @sha256, NULL, '{}', @ts, @ts)`,
    );
    const common = {
      courseId,
      relPath,
      kind: document.kind,
      title: normalizeText(relPath.slice(relPath.lastIndexOf('/') + 1)),
      sha256,
      ts: nowIso(now),
    };
    let index = 0;
    yield* this.slices(() => {
      const page = pages[index];
      if (!page) return false;
      index += 1;
      insert.run({ ...common, page: page.number, content: normalizeText(page.text) });
      return true;
    });
    this.states.put({
      ...this.key(courseId, relPath),
      etagOrHash: version(sha256),
      status: pages.length > 0 ? 'ok' : 'missing',
      lastError: pages.length > 0 ? null : 'no_text',
    });
  }

  /** How many times in a row this content failed with `retry`. */
  failures(courseId: string, relPath: string, sha256: string): number {
    const etag = this.states.get(this.key(courseId, relPath))?.etag_or_hash;
    const [content, count] = etag?.split(FAILED) ?? [];
    return content === version(sha256) && count !== undefined ? Number(count) : 0;
  }

  /**
   * The file stays in the library without text. With `retry`, how many times it has failed so far,
   * it is not `isCurrent`.
   */
  fail(
    courseId: string,
    relPath: string,
    problem: { sha256: string; code: string; retry: number | false },
  ): void {
    this.states.put({
      ...this.key(courseId, relPath),
      etagOrHash:
        version(problem.sha256) +
        (problem.retry === false ? '' : `${FAILED}${String(problem.retry)}`),
      status: 'error',
      lastError: problem.code,
    });
  }

  private key(courseId: string, relPath: string): SyncItemKey {
    // A library file belongs to no single source.
    return { courseId, sourceId: '', kind: 'local_index', externalKey: materialPath(relPath) };
  }

  /** Repeats `step` until it returns false, in transactions of about `SLICE_MS`. */
  private *slices(step: () => boolean): Generator<undefined, void> {
    const slice = this.db.transaction((): boolean => {
      const began = performance.now();
      while (step()) if (performance.now() - began >= SLICE_MS) return true;
      return false;
    });
    if (!slice.immediate()) return;
    // Left alone, FTS5 merges its segments inside some insert, which then takes 100 ms and more.
    // While a long document is written they are merged here, a little at a time.
    const tune = this.db.prepare(
      'INSERT INTO materials_fts(materials_fts, rank) VALUES (?, CAST(? AS INTEGER))',
    );
    tune.run('automerge', 0);
    try {
      do {
        yield;
        tune.run('merge', MERGE_PAGES);
        yield;
      } while (slice.immediate());
      // The rest, so that the next insert does not have to: fewer than two changes is «all done».
      const changes = this.db.prepare('SELECT total_changes()').pluck();
      for (let before = -2; ;) {
        const now = changes.get() as number;
        if (now - before < 2) break;
        before = now;
        tune.run('merge', MERGE_PAGES);
        yield;
      }
    } finally {
      tune.run('automerge', DEFAULT_AUTOMERGE);
    }
  }
}
