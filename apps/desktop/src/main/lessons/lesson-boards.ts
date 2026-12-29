// Boards of the lessons: where they are, who may write them and in what order (SHELL-18, ADR 0024
// and 0026). The rows of `lessons` are written here too: a board without a row cannot be found
// after a restart.
//
// - Calls for one lesson run one after another. Of the saves that wait only the newest is written;
//   the older ones get its answer.
// - A page may overwrite only a board it has loaded or saved itself. Every page load starts anew;
//   a call belongs to the page that sent it, also if it runs after a reload.
// - A database that does not answer never stops the save of a lesson that has started in this run:
//   its row is written with a later save.
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  lessonHistoryState,
  MAX_BOARD_SAVE_CHARS,
  type AppConfig,
  type BoardCopy,
  type BoardSaveRefusal,
  type LessonBoardLoadRequest,
  type LessonBoardLoadResponse,
  type LessonBoardSaveRequest,
  type LessonBoardSaveResponse,
  type LessonListRequest,
  type LessonListResponse,
  type LessonOpenResponse,
  type LessonRow,
  type LessonSummary,
} from '@tutor/contracts';
import { Library } from '@tutor/storage';
import { errorSummary, type Logger } from '../logger.js';
import {
  BoardFiles,
  boardFileName,
  diskOps,
  type BoardCopies,
  type DiskOps,
} from './board-files.js';
import type { LessonRows, StartedLesson } from './lesson-rows.js';

/** Under `userData`: lessons of a student without a library, laid out like the library. */
export const FALLBACK_LIBRARY_DIR = 'library';
const MAX_TITLE_CHARS = 300;

export interface LessonBoardsDeps {
  readonly userDataDir: string;
  readonly getConfig: () => Pick<AppConfig, 'libraryPath' | 'courses'>;
  /** `null` while the database is not open. */
  readonly rows: () => LessonRows | null;
  readonly logger: Logger;
  readonly ops?: DiskOps;
  /** Longest board; smaller in tests. */
  readonly maxChars?: number;
}

/** What one load of the page has loaded or saved: lesson -> the copy it came from. */
type Page = Map<string, BoardCopy>;

interface WaitingSave {
  readonly page: Page;
  json: string;
  result: Promise<LessonBoardSaveResponse>;
}

interface Queue {
  tail: Promise<unknown>;
  /** The last save, while it has not begun and nothing is queued after it. */
  waiting: WaitingSave | null;
}

interface Known {
  readonly courseId: string;
  /** Its board was written once, so a missing file is not "no board yet". */
  readonly hadFile: boolean;
  /**
   * Started in this run and not saved yet. Its id is new, so there is no file to look for, and a
   * library that does not answer must not keep the board from going under `userData`.
   */
  readonly isNew: boolean;
}

interface Place {
  /** `lessons/` of the course. */
  readonly dir: string;
  /** The library folder must be there: creating it could hide a disk that is not connected. */
  readonly libraryRoot: string | null;
}

const LOG = 'boards';
const refuse = (reason: BoardSaveRefusal): LessonBoardSaveResponse => ({ saved: false, reason });

export class LessonBoards {
  readonly #deps: LessonBoardsDeps;
  readonly #ops: DiskOps;
  readonly #maxChars: number;
  /** Lessons of this run, with or without a row. */
  readonly #started = new Map<string, StartedLesson>();
  /** Started lessons whose row is still missing. */
  readonly #withoutRow = new Set<string>();
  /** Where a board was loaded or saved. It stays there while the app runs. */
  readonly #places = new Map<string, Place>();
  readonly #queues = new Map<string, Queue>();
  #page: Page = new Map();
  #pageUsed = false;

  constructor(deps: LessonBoardsDeps) {
    this.#deps = deps;
    this.#ops = deps.ops ?? diskOps;
    this.#maxChars = deps.maxChars ?? MAX_BOARD_SAVE_CHARS;
  }

  // --- Lessons ----------------------------------------------------------------------------------

  /** Once, when the database is open and no lesson runs. */
  appStarted(): void {
    this.#withRows((rows) => rows.pauseAll());
  }

  lessonStarted(lesson: StartedLesson): void {
    this.#started.set(lesson.id, lesson);
    this.#withoutRow.add(lesson.id);
    this.#addMissingRow(lesson.id);
  }

  lessonEnded(lessonId: string): void {
    this.#addMissingRow(lessonId);
    // The database may have been away when the board was saved.
    if (this.#places.has(lessonId)) this.#recordFile(lessonId);
    this.#withRows((rows) => rows.pause(lessonId));
  }

  /** Throws if the lessons cannot be read: an empty list would say that there were none. */
  async list({ courseId, limit }: LessonListRequest): Promise<LessonListResponse> {
    const rows = this.#rowsOrThrow().list(courseId, limit);
    return { lessons: await Promise.all(rows.map((row) => this.#summary(row))) };
  }

  async open(lessonId: string): Promise<LessonOpenResponse | null> {
    const row = this.#rowsOrThrow().get(lessonId);
    if (row === null) return null;
    const lesson = await this.#summary(row);
    return row.summary_text ? { lesson, summaryText: row.summary_text } : { lesson };
  }

  async #summary(row: LessonRow): Promise<LessonSummary> {
    const state = lessonHistoryState(row.status);
    return {
      lessonId: row.id,
      courseId: row.course_id,
      title: row.title.slice(0, MAX_TITLE_CHARS),
      startedAt: row.started_at,
      endedAt: row.ended_at,
      state,
      ...(state === 'unfinished' && row.current_stage !== null
        ? { currentStage: { id: row.current_stage } }
        : {}),
      hasSavedBoard: await this.#hasBoard(row),
    };
  }

  async #hasBoard(row: LessonRow): Promise<boolean> {
    const known = this.#knownRow(row);
    if (known.hadFile) return true;
    // The file may be there without its note in the row (the database refused).
    return (await this.#find(row.id, known).catch(() => null)) !== null;
  }

  // --- The page ---------------------------------------------------------------------------------

  /** A new page has loaded nothing yet. */
  pageLoaded(): void {
    this.#page = new Map();
    this.#pageUsed = false;
  }

  /** Whether this page has loaded or saved a board, so it may hold unsaved work. */
  get pageUsed(): boolean {
    return this.#pageUsed;
  }

  // --- Boards -----------------------------------------------------------------------------------

  save({ lessonId, json, skippedCount }: LessonBoardSaveRequest): Promise<LessonBoardSaveResponse> {
    this.#pageUsed = true;
    const page = this.#page;
    if (skippedCount > 0) {
      this.#deps.logger.warn(
        LOG,
        `lesson ${lessonId}: ${skippedCount} elements left out of a save`,
      );
    }
    if (json.length > this.#maxChars) {
      this.#deps.logger.warn(LOG, `lesson ${lessonId}: the board is too large to save`);
      return Promise.resolve(refuse('too_large'));
    }
    const queue = this.#queueOf(lessonId);
    if (queue.waiting?.page === page) {
      queue.waiting.json = json;
      return queue.waiting.result;
    }
    const save: WaitingSave = { page, json, result: Promise.resolve(refuse('write_failed')) };
    save.result = this.#enqueue(queue, () => {
      if (queue.waiting === save) queue.waiting = null;
      return this.#save(page, lessonId, save.json);
    });
    queue.waiting = save;
    return save.result;
  }

  load({ lessonId, copy = 'current' }: LessonBoardLoadRequest): Promise<LessonBoardLoadResponse> {
    this.#pageUsed = true;
    const page = this.#page;
    return this.#enqueue(this.#queueOf(lessonId), () => this.#load(page, lessonId, copy));
  }

  /** Resolves when every save and load asked for so far has ended. */
  async idle(): Promise<void> {
    await Promise.all([...this.#queues.values()].map((queue) => queue.tail));
  }

  #queueOf(lessonId: string): Queue {
    let queue = this.#queues.get(lessonId);
    if (!queue) {
      queue = { tail: Promise.resolve(), waiting: null };
      this.#queues.set(lessonId, queue);
    }
    return queue;
  }

  /** `operation` never rejects. */
  #enqueue<T>(queue: Queue, operation: () => Promise<T>): Promise<T> {
    queue.waiting = null;
    const result = queue.tail.then(operation);
    queue.tail = result;
    return result;
  }

  async #save(page: Page, lessonId: string, json: string): Promise<LessonBoardSaveResponse> {
    try {
      const known = this.#known(lessonId);
      if (known === null) return refuse('unknown_lesson');
      const found = known.isNew ? null : await this.#find(lessonId, known);
      const loaded = page.get(lessonId);
      if (loaded === undefined && (known.hadFile || found !== null)) return refuse('not_opened');
      const place = this.#places.get(lessonId) ?? found;
      const places = place ? [place] : this.#candidates(known.courseId);
      this.#places.set(
        lessonId,
        await this.#writeToFirst(places, lessonId, json, loaded === 'previous'),
      );
      page.set(lessonId, 'current');
      this.#addMissingRow(lessonId);
      this.#recordFile(lessonId);
      return { saved: true };
    } catch (error) {
      this.#logError(lessonId, 'the board was not saved', error);
      return refuse('write_failed');
    }
  }

  async #load(page: Page, lessonId: string, copy: BoardCopy): Promise<LessonBoardLoadResponse> {
    // The page is about to replace what it shows. If this fails, it has nothing it may save here.
    page.delete(lessonId);
    let hasPrevious = false;
    try {
      const known = this.#known(lessonId);
      if (known === null) return { state: 'unknown_lesson' };
      const found = known.isNew ? null : await this.#find(lessonId, known);
      if (found === null) {
        if (!known.hadFile) return { state: 'none' };
        this.#deps.logger.error(LOG, `lesson ${lessonId}: the saved board is not in its place`);
        return { state: 'read_failed', hasPrevious };
      }
      hasPrevious = copy === 'current' && found.copies.previous;
      const read = await this.#files(found, lessonId).read(copy, this.#maxChars);
      if (read.state !== 'loaded') {
        this.#deps.logger.error(LOG, `lesson ${lessonId}: the ${copy} copy is ${read.state}`);
        return { state: read.state, hasPrevious };
      }
      this.#places.set(lessonId, found);
      page.set(lessonId, copy);
      return { state: 'loaded', json: read.json, hasPrevious };
    } catch (error) {
      this.#logError(lessonId, 'the board was not read', error);
      return { state: 'read_failed', hasPrevious };
    }
  }

  // --- Places -----------------------------------------------------------------------------------

  #files({ dir }: Place, lessonId: string): BoardFiles {
    return new BoardFiles(dir, lessonId, this.#ops);
  }

  /**
   * The place with a copy of the board. If both have one, the library decides: the app never
   * writes a second one, so somebody has put it there by hand. The other stays as it is.
   */
  async #find(
    lessonId: string,
    { courseId }: Known,
  ): Promise<(Place & { readonly copies: BoardCopies }) | null> {
    const pinned = this.#places.get(lessonId);
    const places = pinned ? [pinned] : this.#candidates(courseId);
    const looked = await Promise.all(
      places.map(async (place) => ({
        ...place,
        copies: await this.#files(place, lessonId).copies(),
      })),
    );
    const found = looked.filter(({ copies }) => copies.current || copies.previous);
    if (found.length > 1) {
      this.#deps.logger.warn(LOG, `lesson ${lessonId}: boards in two places, using the library`);
    }
    return found[0] ?? null;
  }

  /** The library, then `userData`; without a place that cannot belong to the course. */
  #candidates(courseId: string): Place[] {
    const { libraryPath, courses } = this.#deps.getConfig();
    const fallback = join(this.#deps.userDataDir, FALLBACK_LIBRARY_DIR);
    const roots = new Set(libraryPath === undefined ? [fallback] : [libraryPath, fallback]);
    return [...roots].flatMap((root) => {
      try {
        const library = new Library({ libraryPath: root, courses });
        const dir = dirname(library.resolveInCourse(courseId, 'lessons/board.json'));
        return [{ dir, libraryRoot: root === fallback ? null : root }];
      } catch (error) {
        this.#deps.logger.warn(LOG, `a folder of lessons cannot be used: ${errorSummary(error)}`);
        return [];
      }
    });
  }

  /** A board without a file may go to the next place; one with a file has only its own. */
  async #writeToFirst(
    places: readonly Place[],
    lessonId: string,
    json: string,
    keepRefused: boolean,
  ): Promise<Place> {
    let last: unknown = new Error('no folder for the lessons of the course');
    for (const place of places) {
      try {
        if (place.libraryRoot !== null) await this.#ops.stat(place.libraryRoot);
        await mkdir(place.dir, { recursive: true, mode: 0o700 });
        await this.#files(place, lessonId).write(json, { keepRefused });
        return place;
      } catch (error) {
        last = error;
        if (places.length > 1) this.#logError(lessonId, 'a folder refused the board', error);
      }
    }
    throw last;
  }

  // --- Rows -------------------------------------------------------------------------------------

  /** `null`: no such lesson. Throws if that cannot be known. */
  #known(lessonId: string): Known | null {
    const started = this.#started.get(lessonId);
    if (started) {
      const hadFile = this.#places.has(lessonId);
      return { courseId: started.courseId, hadFile, isNew: !hadFile };
    }
    const row = this.#rowsOrThrow().get(lessonId);
    return row && this.#knownRow(row);
  }

  #knownRow(row: LessonRow): Known {
    const hadFile = row.lesson_rel_path !== null || this.#places.has(row.id);
    return { courseId: row.course_id, hadFile, isNew: false };
  }

  #rowsOrThrow(): LessonRows {
    const rows = this.#deps.rows();
    if (rows === null) throw new Error('the database is not open');
    return rows;
  }

  #addMissingRow(lessonId: string): void {
    const lesson = this.#started.get(lessonId);
    if (!lesson || !this.#withoutRow.has(lessonId)) return;
    this.#withRows((rows) => {
      rows.add(lesson);
      this.#withoutRow.delete(lessonId);
    });
  }

  #recordFile(lessonId: string): void {
    this.#withRows((rows) => rows.setFile(lessonId, `lessons/${boardFileName(lessonId)}`));
  }

  #withRows(use: (rows: LessonRows) => void): void {
    try {
      use(this.#rowsOrThrow());
    } catch (error) {
      this.#deps.logger.error(LOG, `the lesson table was not updated: ${errorSummary(error)}`);
    }
  }

  #logError(lessonId: string, what: string, error: unknown): void {
    this.#deps.logger.error(LOG, `lesson ${lessonId}: ${what}: ${errorSummary(error)}`);
  }
}
