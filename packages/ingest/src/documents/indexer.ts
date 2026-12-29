// Text of library files for `search_materials`. Shared by every source: after a file is in the
// library and in `material_files`, `index` reads it; `indexAll` picks up whatever was left.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  LibraryPathError,
  LocalIndexRepository,
  MaterialFileRepository,
  type Db,
  type Library,
} from '@tutor/storage';
import { MAX_SLICE_ITEMS, Pacer } from '../pacer.js';
import { DocumentError, throwIfAborted } from './errors.js';
import { isSupportedDocument, processDocument } from './process.js';
import type { ProcessDocumentOptions, ProcessedDocument } from './types.js';

/** `pdfjsRoot` is needed in a bundled app. */
export type IndexDocumentOptions = Pick<ProcessDocumentOptions, 'pdfjsRoot' | 'limits'>;

export interface IndexerOptions {
  readonly courseId: string;
  readonly library: Library;
  readonly db: Db;
  readonly signal: AbortSignal;
  readonly documents?: IndexDocumentOptions | undefined;
}

export type IndexOutcome =
  | { readonly status: 'indexed' | 'no_text' | 'unchanged' | 'unsupported' }
  /** The file stays in the library; `code` is stored with it. */
  | { readonly status: 'failed'; readonly code: string };

/** Not about the content: the same file may well be read the next time. */
const RETRY: ReadonlySet<string> = new Set([
  'not_found',
  'unavailable',
  'invalid_options',
  'unexpected',
]);
/** A busy machine is enough for these, but a file may also be too much for any. */
const RETRY_A_FEW_TIMES: ReadonlySet<string> = new Set(['timeout', 'out_of_memory']);
/** One in each sync, for the same content. */
const MAX_TRIES = 3;

export class CourseIndexer {
  readonly #options: IndexerOptions;
  readonly #files: MaterialFileRepository;
  readonly #index: LocalIndexRepository;
  readonly #pacer = new Pacer(MAX_SLICE_ITEMS);
  /** Content that failed here, by path: the next try is up to the next sync. */
  readonly #failed = new Map<string, string>();

  constructor(options: IndexerOptions) {
    this.#options = options;
    this.#files = new MaterialFileRepository(options.db);
    this.#index = new LocalIndexRepository(options.db);
  }

  /** Reads one library file, unless this very content was read before. */
  async index(relPath: string): Promise<IndexOutcome> {
    const { courseId, library, signal } = this.#options;
    throwIfAborted(signal);
    const file = this.#files.get(courseId, relPath);
    if (!file || !isSupportedDocument(relPath)) return { status: 'unsupported' };
    if (this.#index.isCurrent(courseId, relPath, file.sha256)) return { status: 'unchanged' };
    if (this.#failed.get(relPath) === file.sha256) return { status: 'unchanged' };

    const failures = this.#index.failures(courseId, relPath, file.sha256);
    // From here on search does not show the text of an older version.
    this.#index.begin(courseId, relPath);
    let document: ProcessedDocument | undefined;
    let code = 'unexpected';
    try {
      // Slide text comes from the presentation itself: no LibreOffice run just for the words.
      document = await processDocument(library.resolveInCourse(courseId, relPath), {
        ...this.#options.documents,
        libreOffice: null,
        signal,
      });
    } catch (error) {
      throwIfAborted(signal);
      if (error instanceof DocumentError) code = error.code;
      else if (error instanceof LibraryPathError) code = 'not_found';
    }
    throwIfAborted(signal);
    // Reading and writing take time: the file may be replaced or removed meanwhile, and whoever
    // did it has taken care of its text.
    const isThere = () => this.#files.get(courseId, relPath)?.sha256 === file.sha256;
    if (!isThere()) return { status: 'unchanged' };

    if (!document) {
      await this.drop(relPath);
      if (!isThere()) return { status: 'unchanged' };
      this.#failed.set(relPath, file.sha256);
      // Only what may be the fault of the file counts.
      const tries = failures + (RETRY_A_FEW_TIMES.has(code) ? 1 : 0);
      const again = RETRY.has(code) || (RETRY_A_FEW_TIMES.has(code) && tries < MAX_TRIES);
      const retry = again && tries;
      this.#index.fail(courseId, relPath, { sha256: file.sha256, code, retry });
      return { status: 'failed', code };
    }
    const pages = document.pages.filter((page) => page.hasText);
    const { sha256, kind } = file;
    const steps = this.#index.write({ courseId, relPath, kind, sha256, pages });
    if (!(await this.#run(steps, isThere))) return { status: 'unchanged' };
    return { status: pages.length > 0 ? 'indexed' : 'no_text' };
  }

  /**
   * Every file of the course that is not indexed yet: brought by an interrupted sync or by an
   * older version of the app. Text of files that are no longer on the disk is removed.
   */
  async indexAll(): Promise<{ path: string; code: string }[]> {
    const { courseId, library } = this.#options;
    const failed: { path: string; code: string }[] = [];
    const courseDir = library.courseDir(courseId);
    for (const path of this.#files.paths(courseId)) {
      await this.#pause();
      if (!existsSync(join(courseDir, path))) {
        await this.drop(path);
        continue;
      }
      const outcome = await this.index(path);
      if (outcome.status === 'failed') failed.push({ path, code: outcome.code });
    }
    return failed;
  }

  /** Removes the text of a file from search. */
  async drop(relPath: string): Promise<void> {
    await this.#run(this.#index.clear(this.#options.courseId, relPath));
  }

  /** Stops, with `false`, as soon as `goOn` says no: nothing is written after that. */
  async #run(steps: Generator<undefined, void>, goOn = () => true): Promise<boolean> {
    for (const _ of steps) {
      await this.#pause();
      if (!goOn()) return false;
    }
    return true;
  }

  async #pause(): Promise<void> {
    await this.#pacer.pause();
    throwIfAborted(this.#options.signal);
  }
}
