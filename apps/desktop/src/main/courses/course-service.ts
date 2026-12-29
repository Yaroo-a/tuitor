// Courses, sources, sync and materials of the app (SHELL-10, ADR 0017; QUESTIONS п.29, 30). The
// config is the description of the courses; every change is one synchronous read-modify-write of
// it, so two calls cannot lose each other's work. Nothing here calls the model.
//
// Paths of the student's files stay in the config and in main: views carry names, refusals carry
// codes, and errors are logged by name only.
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import {
  CourseDeadlineView,
  DeadlineRow,
  capSyncReport,
  courseSources,
  SyncReport,
  type AppConfig,
  type CourseArchiveRequest,
  type CourseConfig,
  type CourseCreateRequest,
  type CourseErrorCode,
  type CourseSource,
  type CourseUpdateRequest,
  type CourseView,
  type MaterialEntry,
  type MaterialUpdateRequest,
  type NewSource,
  type SourceErrorCode,
  type SourceGrant,
  type SourceRemoveRequest,
  type SourceStatePayload,
  type SourceSyncRequest,
  type SourceUpdateRequest,
  type SourceView,
} from '@tutor/contracts';
import { Library, type Db } from '@tutor/storage';
import type { ConfigStore } from '../config-store.js';
import type { AppEventInput } from '../event-bus.js';
import { errorSummary, type Logger } from '../logger.js';
import { syncCourseRows } from './course-rows.js';
import { GrantStore, MAX_GRANTS_PER_CALL, pathLabel, type GrantKind } from './grants.js';
import {
  listMaterials,
  moodleDeadlines,
  readSourceRecord,
  removeSourceRecords,
  updateMaterial,
  writeSourceRecord,
  type SourceRecord,
} from './material-store.js';
import { SourceSyncError, type SourceAdapter, type SourceAdapters } from './source-adapter.js';
import { SyncQueue, type SyncJob } from './sync-queue.js';

/** Limits of `AppConfig.courses` and `CourseConfig.sources`. */
const MAX_COURSES = 50;
const MAX_SOURCES = 50;
const MAX_FILES_PER_SOURCE = 500;

/** A refusal of a course, source or material call. */
export class CourseError extends Error {
  override readonly name = 'CourseError';
  constructor(readonly code: CourseErrorCode) {
    super(code);
  }
}

/** The database is not open, so a call that needs it cannot be done. */
export class LibraryUnavailableError extends Error {
  override readonly name = 'LibraryUnavailableError';
}

export interface CourseServiceDeps {
  readonly config: ConfigStore;
  /** `null` when storage did not open or is already closed. */
  readonly db: () => Db | null;
  /** The system dialog; empty when the student closed it. */
  readonly pickPaths: (kind: GrantKind) => Promise<readonly string[]>;
  readonly adapters: SourceAdapters;
  readonly pushState: (state: SourceStatePayload) => void;
  readonly emitEvent: (event: AppEventInput) => void;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** How long an adapter may ignore the abort of its sync. */
  readonly abortTimeoutMs?: number;
}

interface Totals {
  added: number;
  updated: number;
  errors: number;
}

const LOG = 'courses';

const newId = (prefix: string): string =>
  `${prefix}-${randomUUID().replaceAll('-', '').slice(0, 12)}`;

const key = (job: SyncJob): string => `${job.courseId}\n${job.sourceId}`;

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function sourceLabel(source: CourseSource): string {
  switch (source.kind) {
    case 'folder':
      return pathLabel(source.path);
    case 'files': {
      const more = source.paths.length - 1;
      return pathLabel(source.paths[0]!) + (more > 0 ? ` (+${String(more)})` : '');
    }
    case 'link':
      return source.url;
    case 'moodle':
      return source.moodleCourseId;
  }
}

/** An adapter's name for a skipped file; of anything that reaches outside the source, the last part. */
function skippedName(name: string): string {
  const parts = name.split(/[/\\]/);
  const outside = /^([/\\~]|[A-Za-z]:|file:)/i.test(name) || parts.includes('..');
  return outside ? (parts.findLast((part) => part !== '' && part !== '..') ?? '_') : name;
}

/** True when both point at the same place, so adding the second would only duplicate the first. */
function sameOrigin(a: CourseSource, b: CourseSource): boolean {
  switch (a.kind) {
    case 'folder':
      return b.kind === 'folder' && a.path === b.path;
    case 'files':
      return (
        b.kind === 'files' &&
        a.paths.length === b.paths.length &&
        a.paths.every((path) => b.paths.includes(path))
      );
    case 'link':
      return b.kind === 'link' && a.url === b.url;
    case 'moodle':
      return b.kind === 'moodle' && a.moodleCourseId === b.moodleCourseId;
  }
}

export class CourseService {
  readonly #deps: CourseServiceDeps;
  readonly #grants = new GrantStore();
  readonly #queue: SyncQueue;
  /** Last results while the database is not there to keep them. */
  readonly #records = new Map<string, SourceRecord>();
  readonly #totals = new Map<string, Totals>();
  readonly #unsubscribe: () => void;

  constructor(deps: CourseServiceDeps) {
    this.#deps = deps;
    this.#queue = new SyncQueue({
      run: (job, signal) => this.#runJob(job, signal),
      onCourseIdle: (courseId) => this.#finishCourse(courseId),
      onAbandoned: ({ sourceId }) =>
        deps.logger.warn(LOG, `sync of ${sourceId} ignored the abort and was given up`),
      ...(deps.abortTimeoutMs === undefined ? {} : { abortTimeoutMs: deps.abortTimeoutMs }),
    });
    // Covers `config:update` too: a course or the library set there gets its row at once.
    this.#unsubscribe = deps.config.onChange(({ changedKeys }) => {
      if (changedKeys.includes('courses') || changedKeys.includes('libraryPath')) this.#syncRows();
    });
  }

  /**
   * At app start only, after storage opened: rows of all courses, then the sources with autosync
   * on (QUESTIONS п.29). Archived courses are left alone.
   */
  start(): void {
    this.#syncRows();
    for (const course of this.#deps.config.getConfig().courses) {
      if (course.archived) continue;
      this.#enqueue(
        course.id,
        courseSources(course).filter((source) => source.autosync),
      );
    }
  }

  /** Aborts the sync; nothing is written after this resolves. */
  async stop(): Promise<void> {
    this.#unsubscribe();
    await this.#queue.stop();
  }

  list(): CourseView[] {
    return this.#deps.config.getConfig().courses.map((course) => this.#view(course));
  }

  create(request: CourseCreateRequest): CourseView {
    let id = newId('course');
    const { title, color, plant } = request;
    this.#deps.config.updateCourses((courses) => {
      if (courses.length >= MAX_COURSES) throw new CourseError('course_limit');
      while (courses.some((course) => course.id === id)) id = newId('course');
      const look = { ...(color && { color }), ...(plant && { plant }) };
      return [...courses, { id, title, manualDeadlines: [], ...look }];
    });
    return this.#viewOf(id);
  }

  update(request: CourseUpdateRequest): CourseView {
    const { courseId, title, color, plant, syllabusPath, manualDeadlines } = request;
    this.#changeCourse(courseId, (course) => {
      const next: CourseConfig = {
        ...course,
        ...(title === undefined ? {} : { title }),
        ...(color === undefined ? {} : { color }),
        ...(plant ? { plant } : {}),
        ...(manualDeadlines === undefined ? {} : { manualDeadlines }),
        ...(typeof syllabusPath === 'string' ? { syllabusPath } : {}),
      };
      if (syllabusPath === null) delete next.syllabusPath;
      if (plant === null) delete next.plant;
      return next;
    });
    return this.#viewOf(courseId);
  }

  archive(request: CourseArchiveRequest): CourseView {
    const { courseId, archived } = request;
    this.#changeCourse(courseId, (course) => ({ ...course, archived }));
    if (archived) {
      for (const job of this.#queue.cancelCourse(courseId)) this.#push(job);
      // What the sync brought before it was cancelled is still reported.
      this.#finishCourse(courseId);
    }
    return this.#viewOf(courseId);
  }

  async pick(kind: GrantKind): Promise<SourceGrant[]> {
    const paths = await this.#deps.pickPaths(kind);
    // Refused as a whole: a silently shortened choice would look complete.
    if (paths.length > MAX_GRANTS_PER_CALL) throw new CourseError('course_limit');
    return this.#grants.issue(paths, kind);
  }

  /** Paths of a drag and drop, from the private preload channel. */
  grantDropped(paths: readonly string[]): SourceGrant[] {
    return this.#grants.issue(paths);
  }

  addSource(courseId: string, request: NewSource): CourseView {
    this.#course(courseId);
    const id = newId('source');
    let source: CourseSource;
    let used: readonly string[] = [];
    switch (request.kind) {
      case 'moodle':
        source = {
          ...{ id, autosync: false, kind: 'moodle', moodleCourseId: request.moodleCourseId },
          ...(request.title === undefined ? {} : { title: request.title }),
        };
        break;
      case 'link':
        source = { id, autosync: false, kind: 'link', url: request.url };
        break;
      case 'folder':
        used = [request.grantId];
        source = { id, autosync: false, kind: 'folder', path: this.#granted(used, 'folder')[0]! };
        break;
      case 'files': {
        used = request.grantIds;
        const paths = [...new Set(this.#granted(used, 'files'))];
        if (paths.length > MAX_FILES_PER_SOURCE) throw new CourseError('course_limit');
        source = { id, autosync: false, kind: 'files', paths };
        break;
      }
    }
    this.#changeCourse(courseId, (course) => {
      const sources = courseSources(course);
      if (sources.some((other) => sameOrigin(other, source))) {
        if (source.kind !== 'moodle' || source.title === undefined) return course;
        // Added again: only its name may be newer, or missing until now.
        const { title } = source;
        return {
          ...course,
          sources: sources.map((s) => (sameOrigin(s, source) ? { ...s, title } : s)),
        };
      }
      if (sources.length >= MAX_SOURCES) throw new CourseError('course_limit');
      return { ...course, sources: [...sources, source] };
    });
    this.#grants.release(used);
    return this.#viewOf(courseId);
  }

  updateSource(request: SourceUpdateRequest): CourseView {
    const { courseId, sourceId, autosync } = request;
    this.#changeCourse(courseId, (course) => {
      const sources = courseSources(course);
      if (!sources.some((s) => s.id === sourceId)) throw new CourseError('unknown_source');
      return {
        ...course,
        sources: sources.map((s) => (s.id === sourceId ? { ...s, autosync } : s)),
      };
    });
    return this.#viewOf(courseId);
  }

  async removeSource(request: SourceRemoveRequest): Promise<CourseView> {
    const { courseId, sourceId, files } = request;
    this.#source(courseId, sourceId);
    // Deleting needs the database and the library: refuse before the source is gone.
    if (files === 'delete') this.#openLibrary();
    // The adapter must be done before its files are touched; a sync asked for meanwhile too.
    do await this.#queue.cancel({ courseId, sourceId });
    while (this.#queue.has({ courseId, sourceId }));
    this.#source(courseId, sourceId);
    this.#changeCourse(courseId, (course) => {
      const { moodleCourseId: _, ...rest } = course;
      const sources = courseSources(course).filter((s) => s.id !== sourceId);
      return { ...rest, sources };
    });
    this.#records.delete(key({ courseId, sourceId }));
    const db = this.#deps.db();
    if (db) {
      const library = files === 'delete' ? this.#openLibrary().library : null;
      const failed = removeSourceRecords(db, courseId, sourceId, library);
      if (failed > 0) this.#deps.logger.warn(LOG, `${String(failed)} library files not deleted`);
    }
    this.#finishCourse(courseId);
    return this.#viewOf(courseId);
  }

  /**
   * `accepted` is false when there is nothing to sync (no sources, or the course is archived).
   * A named source of a kind without an adapter, or only such sources, is refused.
   */
  sync(request: SourceSyncRequest): { accepted: boolean } {
    const course = this.#course(request.courseId);
    const sources = courseSources(course);
    const wanted = request.sourceIds?.map((id) => {
      const source = sources.find((s) => s.id === id);
      if (!source) throw new CourseError('unknown_source');
      return source;
    });
    if (course.archived) return { accepted: false };
    const asked = wanted ?? sources;
    const supported = asked.filter((source) => this.#adapter(source));
    if (supported.length < asked.length && (wanted || supported.length === 0)) {
      throw new CourseError('sync_not_supported');
    }
    return { accepted: this.#enqueue(course.id, supported) };
  }

  materials(courseId: string): MaterialEntry[] {
    this.#course(courseId);
    return listMaterials(this.#openDb(), courseId);
  }

  updateMaterial(request: MaterialUpdateRequest): MaterialEntry {
    this.#course(request.courseId);
    const entry = updateMaterial(this.#openDb(), request.courseId, request.path, request);
    if (!entry) throw new CourseError('unknown_material');
    return entry;
  }

  #syncRows(): void {
    const db = this.#deps.db();
    if (db) syncCourseRows(db, this.#deps.config.getConfig(), this.#deps.logger);
  }

  #course(courseId: string): CourseConfig {
    const course = this.#deps.config.getConfig().courses.find((c) => c.id === courseId);
    if (!course) throw new CourseError('unknown_course');
    return course;
  }

  #source(courseId: string, sourceId: string): CourseSource {
    const source = courseSources(this.#course(courseId)).find((s) => s.id === sourceId);
    if (!source) throw new CourseError('unknown_source');
    return source;
  }

  /** `change` gets the course as it is now; returning it unchanged writes nothing. */
  #changeCourse(courseId: string, change: (course: CourseConfig) => CourseConfig): void {
    const current = this.#course(courseId);
    const next = change(current);
    if (next === current) return;
    this.#deps.config.updateCourses((courses) =>
      courses.map((course) => (course.id === courseId ? next : course)),
    );
  }

  /** The paths of the grants; a folder or file that overlaps the library is refused too. */
  #granted(ids: readonly string[], kind: GrantKind): string[] {
    const paths = this.#grants.peek(ids, kind);
    if (!paths) throw new CourseError('invalid_grant');
    const { libraryPath } = this.#deps.config.getConfig();
    if (libraryPath === undefined) return paths;
    let library: string;
    try {
      library = realpathSync(libraryPath);
    } catch {
      return paths;
    }
    // Copies would be read as originals, and removing them would delete the student's files.
    if (paths.some((path) => isWithin(library, path) || isWithin(path, library))) {
      throw new CourseError('invalid_grant');
    }
    return paths;
  }

  #openDb(): Db {
    const db = this.#deps.db();
    if (!db) throw new LibraryUnavailableError('the database is not open');
    return db;
  }

  #openLibrary(): { db: Db; library: Library; config: AppConfig } {
    const db = this.#openDb();
    const config = this.#deps.config.getConfig();
    try {
      const { libraryPath, courses } = config;
      return { db, config, library: new Library({ libraryPath, courses }) };
    } catch {
      throw new LibraryUnavailableError('the course library is not configured');
    }
  }

  #adapter(source: CourseSource): SourceAdapter | undefined {
    // The adapter of a kind gets sources of that kind only.
    return this.#deps.adapters[source.kind] as SourceAdapter | undefined;
  }

  #enqueue(courseId: string, sources: readonly CourseSource[]): boolean {
    let accepted = false;
    for (const source of sources) {
      if (!this.#adapter(source)) {
        this.#deps.logger.info(LOG, `sync of "${source.kind}" sources is not supported yet`);
        continue;
      }
      const job = { courseId, sourceId: source.id };
      if (this.#queue.has(job)) {
        accepted = true;
      } else if (this.#queue.add(job)) {
        accepted = true;
        this.#push(job);
      }
    }
    return accepted;
  }

  async #runJob(job: SyncJob, signal: AbortSignal): Promise<void> {
    const { courseId, sourceId } = job;
    const source = this.#find(job);
    const adapter = source && this.#adapter(source);
    if (!source || !adapter || signal.aborted) return;
    let result: SyncReport | SourceErrorCode;
    try {
      const { db, library, config } = this.#openLibrary();
      const changes = await adapter({
        courseId,
        source,
        library,
        db,
        moodleUrl: config.moodleUrl,
        signal,
      });
      const finishedAt = (this.#deps.now?.() ?? new Date()).toISOString();
      const skipped = changes.skipped.map((s) => ({ ...s, name: skippedName(s.name) }));
      result = SyncReport.parse(capSyncReport({ ...changes, skipped, finishedAt }));
    } catch (error) {
      result = error instanceof SourceSyncError ? error.code : 'failed';
      if (!signal.aborted) {
        this.#deps.logger.warn(LOG, `sync of ${sourceId} failed: ${result} ${errorSummary(error)}`);
      }
    }
    // Removed or quitting: nothing is recorded, the source keeps its last result.
    if (signal.aborted || !this.#find(job)) return;
    this.#record(job, result, source.kind);
    this.#push(job, this.#readRecord(job));
  }

  #find(job: SyncJob): CourseSource | undefined {
    const course = this.#deps.config.getConfig().courses.find((c) => c.id === job.courseId);
    return course && courseSources(course).find((s) => s.id === job.sourceId);
  }

  #record(job: SyncJob, result: SyncReport | SourceErrorCode, kind: CourseSource['kind']): void {
    const totals = this.#totals.get(job.courseId) ?? { added: 0, updated: 0, errors: 0 };
    this.#totals.set(job.courseId, totals);
    let record: SourceRecord;
    if (typeof result === 'string') {
      totals.errors += 1;
      const { lastSyncedAt, report } = this.#readRecord(job);
      record = { status: 'error', errorCode: result, lastSyncedAt, report };
      if (result === 'needs_login' && kind === 'moodle') {
        this.#emit({ type: 'moodle_relogin_required', courseId: job.courseId });
      }
    } else {
      totals.added += result.added.length + result.omitted.added;
      totals.updated += result.updated.length + result.omitted.updated;
      record = { status: 'ok', lastSyncedAt: result.finishedAt, report: result };
    }
    this.#records.set(key(job), record);
    try {
      const db = this.#deps.db();
      if (db) writeSourceRecord(db, job.courseId, job.sourceId, record);
    } catch (error) {
      this.#deps.logger.error(LOG, `sync state not saved: ${errorSummary(error)}`);
    }
  }

  #readRecord(job: SyncJob): SourceRecord {
    const kept = this.#records.get(key(job));
    if (kept) return kept;
    try {
      const db = this.#deps.db();
      return (db && readSourceRecord(db, job.courseId, job.sourceId)) || { status: 'never' };
    } catch (error) {
      this.#deps.logger.error(LOG, `sync state not read: ${errorSummary(error)}`);
      return { status: 'never' };
    }
  }

  /** `sync_done` once the last job of a course is over. */
  #finishCourse(courseId: string): void {
    const totals = this.#totals.get(courseId);
    if (!totals || this.#queue.hasCourse(courseId)) return;
    this.#totals.delete(courseId);
    this.#emit({
      type: 'sync_done',
      courseId,
      downloadedCount: totals.added,
      updatedCount: totals.updated,
      errorCount: totals.errors,
    });
  }

  #emit(event: Record<string, unknown>): void {
    const timestamp = (this.#deps.now?.() ?? new Date()).toISOString();
    this.#deps.emitEvent({ ...event, timestamp } as AppEventInput);
  }

  /** What the renderer sees of a source now: the queue wins over the stored result. */
  #state(job: SyncJob, record: SourceRecord): Omit<SourceStatePayload, 'courseId' | 'sourceId'> {
    const syncing = this.#queue.has(job);
    const { lastSyncedAt, report, errorCode } = record;
    return {
      status: syncing ? 'syncing' : record.status,
      ...(lastSyncedAt === undefined ? {} : { lastSyncedAt }),
      ...(report === undefined ? {} : { report }),
      ...(syncing || !errorCode ? {} : { errorCode }),
    };
  }

  /** `record` given: the job has just finished, whatever the queue still says about it. */
  #push(job: SyncJob, record?: SourceRecord): void {
    const state = record
      ? {
          status: record.status,
          ...(record.lastSyncedAt === undefined ? {} : { lastSyncedAt: record.lastSyncedAt }),
          ...(record.report === undefined ? {} : { report: record.report }),
          ...(record.errorCode ? { errorCode: record.errorCode } : {}),
        }
      : this.#state(job, this.#readRecord(job));
    try {
      this.#deps.pushState({ ...job, ...state });
    } catch (error) {
      this.#deps.logger.error(LOG, `source state not sent: ${errorSummary(error)}`);
    }
  }

  #viewOf(courseId: string): CourseView {
    return this.#view(this.#course(courseId));
  }

  #view(course: CourseConfig): CourseView {
    const sources = courseSources(course).map((source): SourceView => {
      const job = { courseId: course.id, sourceId: source.id };
      return {
        id: source.id,
        kind: source.kind,
        label: sourceLabel(source),
        ...(source.kind === 'moodle' && source.title !== undefined ? { title: source.title } : {}),
        autosync: source.autosync,
        ...this.#state(job, this.#readRecord(job)),
      };
    });
    const manual = course.manualDeadlines.map((d) => ({ ...d, source: 'manual' as const }));
    return {
      id: course.id,
      title: course.title,
      ...(course.color === undefined ? {} : { color: course.color }),
      ...(course.plant === undefined ? {} : { plant: course.plant }),
      archived: course.archived ?? false,
      ...(course.syllabusPath === undefined ? {} : { syllabusPath: course.syllabusPath }),
      deadlines: [...this.#moodleDeadlines(course.id), ...manual].slice(0, 200),
      sources,
    };
  }

  #moodleDeadlines(courseId: string): CourseView['deadlines'] {
    const db = this.#deps.db();
    if (!db) return [];
    // One odd row must not take the whole course list down.
    return moodleDeadlines(db, courseId).flatMap((raw) => {
      const row = DeadlineRow.safeParse(raw).data;
      if (!row) return [];
      const { id, title, kind, due_at } = row;
      const dueDate = due_at.slice(0, 10);
      const view = CourseDeadlineView.safeParse({ id, title, kind, dueDate, source: 'moodle' });
      return view.success ? [view.data] : [];
    });
  }
}
