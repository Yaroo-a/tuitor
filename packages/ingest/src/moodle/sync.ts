// The Moodle source of a course (INGEST-03): brings what is new or changed into the library. One
// request at a time, no model calls. Nothing is ever deleted locally because Moodle dropped it.
import type { CourseSource, SourceErrorCode, SyncReport } from '@tutor/contracts';
import {
  DeadlineRepository,
  LibraryPathError,
  MaterialFileRepository,
  MaterialSourceRepository,
  SyncStateRepository,
  type Db,
  type Library,
} from '@tutor/storage';
import { CourseIndexer, type IndexDocumentOptions } from '../documents/indexer.js';
import { MAX_SLICE_ITEMS, Pacer } from '../pacer.js';
import { MoodleClient, type MoodleSection } from './client.js';
import { courseDeadlines, type DeadlineModule, type ModuleDate } from './deadlines.js';
import { MoodleError, throwIfAborted } from './errors.js';
import { safeFileName } from './file-name.js';
import { LibraryWriter, type Staged } from './library-writer.js';
import { cleanName } from './secrets.js';
import {
  courseItems,
  moduleOfKey,
  withAssignments,
  type FileItem,
  type SyncItem,
} from './sync-items.js';
import type { FetchLike, MoodleLimits } from './transport.js';

/** The part of `SourceSyncContext<'moodle'>` (apps/desktop) this source uses. */
export interface MoodleSyncContext {
  readonly courseId: string;
  readonly source: Extract<CourseSource, { kind: 'moodle' }>;
  readonly library: Library;
  readonly db: Db;
  /** From the config; there is no default. */
  readonly moodleUrl: string | undefined;
  /** After an abort nothing more is written, and the sync rejects. */
  readonly signal: AbortSignal;
  /** Files and links to bring in this sync; `done` counts the failed ones too. */
  readonly progress?: ((progress: { done: number; total: number }) => void) | undefined;
}

export type MoodleSyncChanges = Pick<SyncReport, 'added' | 'updated' | 'removed' | 'skipped'>;

export interface MoodleSourceOptions {
  /** The stored token of this site; `undefined` when the student has not signed in. */
  readonly getToken: (moodleUrl: string) => string | undefined | Promise<string | undefined>;
  readonly limits?: Partial<MoodleLimits> | undefined;
  /** How files are read for search after they came. */
  readonly documents?: IndexDocumentOptions | undefined;
  /** For tests. */
  readonly fetch?: FetchLike | undefined;
}

/**
 * Why a whole sync stopped. `needs_login` leads to `moodle_relogin_required`. `detail` is a code
 * of ours, of SQLite or of the system: no address, path, server text or token.
 */
export class MoodleSyncError extends Error {
  override readonly name = 'MoodleSyncError';
  constructor(
    readonly code: SourceErrorCode,
    readonly detail: string,
    /** Files this sync had put into the library before it stopped: neither links nor failures. */
    readonly downloadedCount = 0,
  ) {
    super(`Moodle sync stopped: ${code} (${detail})`);
  }
}

/** After this many failures in a row the site is considered down. */
const MAX_FAILURES_IN_A_ROW = 3;

/** The network or the server, not the file. */
const SITE_TROUBLE: ReadonlySet<string> = new Set(['offline', 'timeout', 'server_error']);
/** Every next request would end the same way. */
const STOPS_SYNC: ReadonlySet<string> = new Set([
  'invalid_token',
  'services_disabled',
  'maintenance',
  'rate_limited',
  'output_failed',
  'invalid_options',
]);
/** Errors of the disk as a whole. */
const DISK_TROUBLE: ReadonlySet<string> = new Set(['ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EMFILE']);

function sourceCode(error: MoodleError): SourceErrorCode {
  switch (error.code) {
    case 'invalid_token':
      return 'needs_login';
    case 'offline':
    case 'timeout':
    case 'server_error':
    case 'maintenance':
    case 'rate_limited':
      return 'unreachable';
    default:
      return 'failed';
  }
}

/** A short printable code of any error, never its message. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^\w{1,64}$/.test(code) ? code : 'unexpected';
}

function toSyncError(error: unknown, downloaded = 0): MoodleSyncError {
  if (error instanceof MoodleSyncError) return error;
  if (error instanceof MoodleError) {
    return new MoodleSyncError(sourceCode(error), error.code, downloaded);
  }
  const detail = error instanceof LibraryPathError ? 'library_path' : codeOf(error);
  return new MoodleSyncError('failed', detail, downloaded);
}

/** A failure of one item; the rest goes on. `undefined`: the sync has to stop. */
function itemFailure(
  error: unknown,
): { code: string; reason: 'download_failed' | 'outside_source' } | undefined {
  if (error instanceof MoodleError) {
    return STOPS_SYNC.has(error.code) ? undefined : { code: error.code, reason: 'download_failed' };
  }
  if (error instanceof LibraryPathError) return { code: 'library_path', reason: 'outside_source' };
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  if (syscall === undefined || code === undefined || DISK_TROUBLE.has(code)) return undefined;
  return { code: codeOf(error), reason: 'download_failed' };
}

const nameOf = (item: SyncItem): string => item.wanted.slice(item.wanted.indexOf('/') + 1);

class CourseSync {
  readonly #context: MoodleSyncContext;
  readonly #client: MoodleClient;
  readonly #writer: LibraryWriter;
  readonly #indexer: CourseIndexer;
  readonly #pacer = new Pacer(MAX_SLICE_ITEMS);
  readonly #duplicates: { path: string; name: string }[] = [];
  readonly #states: SyncStateRepository;
  readonly #changes = {
    added: [] as MoodleSyncChanges['added'],
    updated: [] as MoodleSyncChanges['updated'],
    removed: [] as MoodleSyncChanges['removed'],
    skipped: [] as MoodleSyncChanges['skipped'],
  };
  #failuresInARow = 0;
  #downloaded = 0;

  constructor(
    context: MoodleSyncContext,
    client: MoodleClient,
    documents: IndexDocumentOptions | undefined,
  ) {
    const { courseId, library, db, signal } = context;
    this.#context = context;
    this.#client = client;
    this.#indexer = new CourseIndexer({ courseId, library, db, signal, documents });
    this.#writer = new LibraryWriter({
      courseId,
      sourceId: context.source.id,
      library,
      db,
      signal,
      dropText: (path) => this.#indexer.drop(path),
    });
    this.#states = new SyncStateRepository(db);
  }

  async run(): Promise<MoodleSyncChanges> {
    try {
      await this.#writer.prepare();
      return await this.#sync();
    } catch (error) {
      throwIfAborted(this.#context.signal);
      throw toSyncError(error, this.#downloaded);
    } finally {
      // What stays after a failure here is cleared by the next sync.
      await this.#writer.cleanUp().catch(() => {});
    }
  }

  async #sync(): Promise<MoodleSyncChanges> {
    const { signal, progress } = this.#context;
    const sections = await this.#contents();
    throwIfAborted(signal);
    const assignments = await this.#dated(sections, 'assign', (id) =>
      this.#client.getAssignments(id, { signal }),
    );
    const quizzes = await this.#dated(sections, 'quiz', (id) =>
      this.#client.getQuizzes(id, { signal }),
    );
    // Before the files: a slow or failing download does not keep the dates from coming.
    this.#saveDeadlines(
      sections,
      'assign',
      assignments?.map((a) => ({ ...a, at: a.dueAt })),
    );
    this.#saveDeadlines(
      sections,
      'quiz',
      quizzes?.map((q) => ({ ...q, at: q.closesAt })),
    );
    const course = await courseItems(
      withAssignments(sections, assignments ?? []),
      this.#context.moodleUrl!,
      () => this.#pause(),
    );
    for (const name of course.unsupported) {
      this.#changes.skipped.push({ name, reason: 'unsupported_format' });
    }
    for (const name of course.merged) this.#changes.skipped.push({ name, reason: 'duplicate' });

    let todo = await this.#pending(course.items);
    const files = todo.filter((item) => item.type === 'moodle_file');
    if (files.length > 0 && !(await this.#client.getSite({ signal })).canDownloadFiles) {
      throwIfAborted(signal);
      // The site says no to all of them: not asked one by one.
      for (const item of files) this.#fail(item, 'download_failed', 'downloads_disabled');
      todo = todo.filter((item) => item.type !== 'moodle_file');
    }
    const total = todo.length;
    progress?.({ done: 0, total });
    for (const [index, item] of todo.entries()) {
      throwIfAborted(signal);
      await this.#bring(item);
      throwIfAborted(signal);
      progress?.({ done: index + 1, total });
    }
    await this.#markMissing(course.keys, course.closedModules);
    for (const { path } of await this.#indexer.indexAll()) this.#unreadable(path);
    return this.#changes;
  }

  async #contents(): ReturnType<MoodleClient['getCourseContents']> {
    const { source, signal } = this.#context;
    try {
      return await this.#client.getCourseContents(source.moodleCourseId, { signal });
    } catch (error) {
      const code = error instanceof MoodleError ? error.code : undefined;
      // `invalid_options` is a course id that Moodle cannot have.
      if (code === 'not_found' || code === 'access_denied' || code === 'invalid_options') {
        throw new MoodleSyncError('not_found', code);
      }
      throw error;
    }
  }

  /**
   * Asks only when the course has such modules. `undefined`: Moodle did not say, so what is on
   * record stays, and the report names the modules.
   */
  async #dated<T>(
    sections: readonly MoodleSection[],
    type: DeadlineModule,
    ask: (courseId: string) => Promise<T[] | null>,
  ): Promise<T[] | undefined> {
    const modules = sections.flatMap((s) => s.modules).filter((module) => module.type === type);
    if (modules.length === 0) return [];
    try {
      const reply = await ask(this.#context.source.moodleCourseId);
      throwIfAborted(this.#context.signal);
      if (reply) return reply;
    } catch (error) {
      throwIfAborted(this.#context.signal);
      if (!itemFailure(error)) throw error;
    }
    for (const { id, name } of modules) {
      this.#changes.skipped.push({
        name: safeFileName(cleanName(name, `${type} ${id}`)),
        reason: 'download_failed',
      });
    }
    return undefined;
  }

  #saveDeadlines(
    sections: readonly MoodleSection[],
    type: DeadlineModule,
    dates: readonly ModuleDate[] | undefined,
  ): void {
    if (!dates) return;
    const { courseId, source, db } = this.#context;
    new DeadlineRepository(db).replaceMoodle(
      courseId,
      `${source.id}/${type}/`,
      courseDeadlines(sections, type, dates),
    );
  }

  /** New, changed, failed before or lost from the disk. */
  async #pending(items: readonly SyncItem[]): Promise<SyncItem[]> {
    const { courseId, library } = this.#context;
    const links: SyncItem[] = [];
    const files: SyncItem[] = [];
    // Last, so that a file that always fails does not keep the others from coming.
    const failedBefore: SyncItem[] = [];
    for (const item of items) {
      await this.#pause();
      const state = this.#states.get(this.#stateKey(item));
      if (state?.etag_or_hash === item.fingerprint && this.#writer.has(item.key)) {
        // Back in Moodle, unchanged.
        if (state.status !== 'ok') this.#putState(item, 'ok', null);
        continue;
      }
      try {
        // Not even downloaded when there is no safe place for it.
        library.resolveInCourse(courseId, item.wanted);
      } catch (error) {
        const failure = itemFailure(error);
        if (!failure) throw error;
        this.#fail(item, failure.reason, failure.code);
        continue;
      }
      if (item.type !== 'moodle_file') links.push(item);
      else if (state?.status === 'error') failedBefore.push(item);
      else files.push(item);
    }
    return [...links, ...files, ...failedBefore];
  }

  async #pause(): Promise<void> {
    await this.#pacer.pause();
    throwIfAborted(this.#context.signal);
  }

  /** In the library, but `search_materials` will not find it by its text. */
  #unreadable(path: string): void {
    this.#changes.skipped.push({ name: path.slice(path.indexOf('/') + 1), reason: 'unreadable' });
  }

  async #bring(item: SyncItem): Promise<void> {
    try {
      const staged =
        item.type === 'moodle_file'
          ? await this.#download(item)
          : await this.#writer.stageText(
              item.type === 'moodle_link'
                ? `[InternetShortcut]\r\nURL=${item.url}\r\n`
                : `# ${item.title}\n\n${item.text}\n`,
            );
      const { path, outcome } = await this.#writer.save(item, staged);
      if (outcome === 'duplicate') {
        this.#duplicates.push({ path, name: nameOf(item) });
      } else if (outcome !== 'unchanged') {
        this.#changes[outcome].push({ path, kind: item.kind });
        if (item.type === 'moodle_file') this.#downloaded += 1;
      }
      if ((await this.#indexer.index(path)).status === 'failed') this.#unreadable(path);
    } catch (error) {
      throwIfAborted(this.#context.signal);
      const failure = itemFailure(error);
      if (!failure) throw error;
      this.#fail(item, failure.reason, failure.code);
      this.#failuresInARow = SITE_TROUBLE.has(failure.code) ? this.#failuresInARow + 1 : 0;
      if (this.#failuresInARow >= MAX_FAILURES_IN_A_ROW) throw error;
    }
  }

  async #download(item: FileItem): Promise<Staged> {
    const { signal } = this.#context;
    const directory = await this.#writer.staging();
    const { path, size, sha256 } = await this.#client.downloadFile(item.file, directory, {
      signal,
    });
    this.#failuresInARow = 0;
    // A reply without a length can end early and still look complete.
    if (item.file.size !== null && size !== item.file.size) throw new MoodleError('bad_response');
    return { path, sha256 };
  }

  /**
   * Files stay in the library; only the record says Moodle no longer has them. After the rest,
   * because a renamed file is a new item that has just found its old library file.
   */
  async #markMissing(
    listed: ReadonlySet<string>,
    closedModules: ReadonlySet<string>,
  ): Promise<void> {
    const { courseId, source, db } = this.#context;
    const sources = new MaterialSourceRepository(db);
    const library = new MaterialFileRepository(db);
    const pathOf = sources.paths(courseId, source.id);
    const stillListed = new Set([...pathOf].filter(([key]) => listed.has(key)).map(([, p]) => p));
    const unlisted = new Set<string>();
    for (const type of ['moodle_file', 'moodle_link', 'moodle_assignment'] as const) {
      for (const key of this.#states.keys(courseId, source.id, type)) {
        if (listed.has(key) || closedModules.has(moduleOfKey(key))) continue;
        await this.#pause();
        const path = pathOf.get(key);
        if (path !== undefined) {
          unlisted.add(path);
          // Now the file belongs to the new name alone, and its next version replaces it in place.
          if (stillListed.has(path)) sources.unlink(courseId, source.id, key);
        }
        const state = this.#states.get({
          courseId,
          sourceId: source.id,
          kind: type,
          externalKey: key,
        });
        if (!state || state.status === 'missing') continue;
        this.#states.put({
          courseId,
          sourceId: source.id,
          kind: type,
          externalKey: key,
          etagOrHash: state.etag_or_hash,
          remoteModifiedAt: state.remote_modified_at ? new Date(state.remote_modified_at) : null,
          status: 'missing',
        });
        if (path !== undefined && !stillListed.has(path)) {
          const kind = library.get(courseId, path)?.kind;
          if (kind) this.#changes.removed.push({ path, kind });
        }
      }
    }
    for (const { path, name } of this.#duplicates) {
      // Not a second copy: the same file under a new name.
      if (!unlisted.has(path)) this.#changes.skipped.push({ name, reason: 'duplicate' });
    }
  }

  #stateKey(item: SyncItem) {
    const { courseId, source } = this.#context;
    return { courseId, sourceId: source.id, kind: item.type, externalKey: item.key };
  }

  #fail(item: SyncItem, reason: 'download_failed' | 'outside_source', code: string): void {
    this.#changes.skipped.push({ name: nameOf(item), reason });
    this.#putState(item, 'error', code);
  }

  /** Keeps the recorded version: it is the one in the library. */
  #putState(item: SyncItem, status: 'ok' | 'error', lastError: string | null): void {
    const key = this.#stateKey(item);
    const old = this.#states.get(key);
    this.#states.put({
      ...key,
      etagOrHash: old?.etag_or_hash,
      remoteModifiedAt: old?.remote_modified_at ? new Date(old.remote_modified_at) : null,
      status,
      lastError,
    });
  }
}

/**
 * Makes the sync function of Moodle sources. Keep one for the whole app: its client makes every
 * course of the site wait for the same pauses and the same `Retry-After`.
 */
export function createMoodleSource(
  options: MoodleSourceOptions,
): (context: MoodleSyncContext) => Promise<MoodleSyncChanges> {
  let current: { url: string; token: string; client: MoodleClient } | undefined;

  const clientFor = async (url: string | undefined): Promise<MoodleClient> => {
    if (url === undefined) throw new MoodleSyncError('failed', 'no_moodle_url');
    const token = await options.getToken(url);
    if (token === undefined) throw new MoodleSyncError('needs_login', 'no_token');
    if (current?.url !== url || current.token !== token) {
      const { limits, fetch } = options;
      const client = new MoodleClient({
        baseUrl: url,
        token,
        ...(limits && { limits }),
        ...(fetch && { fetch }),
      });
      current = { url, token, client };
    }
    return current.client;
  };

  return async (context) => {
    try {
      throwIfAborted(context.signal);
      const client = await clientFor(context.moodleUrl);
      throwIfAborted(context.signal);
      return await new CourseSync(context, client, options.documents).run();
    } catch (error) {
      throwIfAborted(context.signal);
      throw toSyncError(error);
    }
  };
}
