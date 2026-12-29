// TEMPORARY (UI-14): lesson lifecycle state outside React (same pattern as `ChatStore`).
// Handles `config:get` course loading, `lesson:start`, `lesson:stop`, and `lesson:check`.
// Will be replaced together with the temporary toolbar when the human designs the lesson screen
// (QUESTIONS п.20, п.21).
import type { AnswerCheckPayload, BoardHandle } from '@tutor/board';
import {
  DEFAULT_HOTKEYS,
  type HotkeysConfig,
  ipcErrorCodeOf,
  type CourseConfig,
  type IpcErrorCode,
  type LessonViewState,
  type NextRefusal,
} from '@tutor/contracts';
import {
  formatLessonCheckError,
  formatLessonStartError,
  formatLessonStopError,
} from '../i18n/errors';
import type { Text } from '../i18n/messages';
import type { TutorApi } from '../theme/bridge';

export type LessonPhase = 'idle' | 'starting' | 'active' | 'stopping';

export interface LessonState {
  phase: LessonPhase;
  /** Without the finished ones, which are in `archived`. */
  courses: readonly CourseConfig[];
  archived: readonly CourseConfig[];
  selectedCourseId: string | null;
  coursesLoaded: boolean;
  /** The config was not read: that there are no courses is not known. */
  configFailed: boolean;
  hotkeys: HotkeysConfig;
  lessonId: string | null;
  sessionId: string | null;
  checkPending: boolean;
  /** The last `lesson:state` of this lesson; null until main sends one. */
  view: LessonViewState | null;
  /** The last «Next»: on its way, accepted until the next snapshot, or why not. */
  nextStatus: 'pending' | 'moved' | NextRefusal | 'failed' | null;
  /** What the student wrote about the next lesson, by course; kept until a lesson starts with it. */
  topics: Readonly<Record<string, string>>;
  /** The course whose last start failed; forgotten with the next word or start. */
  startFailedFor: string | null;
}

export interface LessonStoreOptions {
  /** Called when `lesson:start` succeeds so chat follows the new session. */
  readonly onSession?: (sessionId: string) => void;
  /** Called when `lesson:start` is refused, with main's error code if it has one. */
  readonly onStartFailed?: (code: IpcErrorCode | null) => void;
  /** Called when `lesson:stop` is requested, before main starts ending the session. */
  readonly onStopping?: () => void;
  /** Called when `lesson:stop` failed and the lesson goes on. */
  readonly onStopFailed?: () => void;
  /** Called when the active lesson stops so chat retires the session and keeps queued items. */
  readonly onSessionEnded?: () => void;
  /** Called to display a short safe notice line in the chat. */
  readonly onNotice?: (text: Text) => void;
}

const NO_COURSES: Text = (t) => t.lesson.noCourses;

export class LessonStore {
  #state: LessonState = {
    phase: 'idle',
    courses: [],
    archived: [],
    selectedCourseId: null,
    coursesLoaded: false,
    configFailed: false,
    hotkeys: DEFAULT_HOTKEYS,
    lessonId: null,
    sessionId: null,
    checkPending: false,
    view: null,
    nextStatus: null,
    topics: {},
    startFailedFor: null,
  };
  readonly #listeners = new Set<() => void>();
  readonly #api: TutorApi | undefined;
  readonly #options: LessonStoreOptions;
  #board: BoardHandle | null = null;
  /** Bumped on connect/disconnect so results arriving after unmount are ignored. */
  #mountToken = 0;
  /** Bumped on start/stop so results from an older lesson are ignored. */
  #lessonToken = 0;
  #noCoursesNoticeShown = false;
  /** Only while starting, until main tells us which lesson the pushes belong to. */
  readonly #earlyViews = new Map<string, LessonViewState>();

  constructor(api: TutorApi | undefined, options: LessonStoreOptions = {}) {
    this.#api = api;
    this.#options = options;
  }

  readonly getState = (): LessonState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getBoard = (): BoardHandle | null => this.#board;

  setBoard(board: BoardHandle | null): void {
    this.#board = board;
  }

  /** Connects the store to IPC on mount and loads config; returns an unmount disposer. */
  connect(): () => void {
    const token = ++this.#mountToken;
    const off = this.#api?.on('lesson:state', (view) => {
      if (this.#mountToken !== token) return;
      const { phase, lessonId, nextStatus } = this.#state;
      // The first push can reach the renderer before lesson:start resolves.
      if (phase === 'starting') {
        this.#earlyViews.set(view.lessonId, view);
        return;
      }
      if (lessonId !== view.lessonId) return;
      this.#set({ view, nextStatus: nextStatus === 'pending' ? 'pending' : null });
    });
    void this.loadConfig();
    return () => {
      off?.();
      if (this.#mountToken === token) {
        this.#mountToken += 1;
      }
    };
  }

  async loadConfig(): Promise<void> {
    if (!this.#api) return;
    const mountToken = this.#mountToken;
    try {
      const config = await this.#api.invoke('config:get', {});
      if (mountToken !== this.#mountToken) return;
      const courses = config.courses.filter((course) => !course.archived);
      const currentSelected = this.#state.selectedCourseId;
      const keepSelected =
        currentSelected !== null && courses.some((course) => course.id === currentSelected);
      const selectedCourseId = keepSelected ? currentSelected : (courses[0]?.id ?? null);
      this.#set({
        courses,
        archived: config.courses.filter((course) => course.archived),
        selectedCourseId,
        coursesLoaded: true,
        configFailed: false,
        hotkeys: config.hotkeys,
      });
      if (config.courses.length === 0 && !this.#noCoursesNoticeShown) {
        this.#noCoursesNoticeShown = true;
        this.#options.onNotice?.(NO_COURSES);
      }
    } catch {
      if (mountToken !== this.#mountToken) return;
      this.#set({
        ...{ courses: [], archived: [], selectedCourseId: null },
        ...{ coursesLoaded: true, configFailed: true },
      });
      this.#options.onNotice?.((t) => t.lesson.configFailed);
    }
  }

  selectCourse(courseId: string): void {
    if (this.#state.phase !== 'idle') return;
    if (!this.#state.courses.some((course) => course.id === courseId)) return;
    if (this.#state.selectedCourseId === courseId) return;
    this.#set({ selectedCourseId: courseId });
  }

  setTopic(courseId: string, topic: string): void {
    this.#set({ topics: { ...this.#state.topics, [courseId]: topic }, startFailedFor: null });
  }

  /** The topic of the course goes as `title`; without one the field is left out. */
  start(courseId?: string): Promise<void> {
    if (this.#state.phase !== 'idle' || !this.#api) return Promise.resolve();
    const targetCourseId = courseId ?? this.#state.selectedCourseId;
    if (targetCourseId === null) {
      this.#options.onNotice?.(NO_COURSES);
      return Promise.resolve();
    }

    const mountToken = this.#mountToken;
    const lessonToken = ++this.#lessonToken;
    this.#set({ phase: 'starting', checkPending: false, startFailedFor: null });
    const title = (this.#state.topics[targetCourseId] ?? '').trim();

    return this.#api
      .invoke('lesson:start', { courseId: targetCourseId, ...(title && { title }) })
      .then(
        (response) => {
          if (this.#isStale(mountToken, lessonToken)) return;
          this.#set({
            phase: 'active',
            lessonId: response.lessonId,
            view: this.#earlyViews.get(response.lessonId) ?? null,
            sessionId: response.sessionId,
            checkPending: false,
            topics: { ...this.#state.topics, [targetCourseId]: '' },
          });
          this.#options.onSession?.(response.sessionId);
        },
        (error: unknown) => {
          if (this.#isStale(mountToken, lessonToken)) return;
          this.#set({
            phase: 'idle',
            lessonId: null,
            sessionId: null,
            checkPending: false,
            startFailedFor: targetCourseId,
          });
          this.#options.onStartFailed?.(ipcErrorCodeOf(error));
          this.#options.onNotice?.(formatLessonStartError(error));
        },
      );
  }

  /** Use exactly the snapshot the student saw, even if a push has just arrived. */
  async next(view: LessonViewState): Promise<void> {
    const { phase, nextStatus } = this.#state;
    if (
      !this.#api ||
      phase !== 'active' ||
      this.#state.view !== view ||
      nextStatus === 'pending' ||
      nextStatus === 'moved' ||
      !view.controls?.includes('next')
    )
      return;
    const stage = view.stages.find((item) => item.status === 'current');
    if (!stage) return;

    const mount = this.#mountToken;
    const lesson = this.#lessonToken;
    this.#set({ nextStatus: 'pending' });
    let result: LessonState['nextStatus'];
    try {
      const reply = await this.#api.invoke('lesson:next', {
        lessonId: view.lessonId,
        stageId: stage.id,
        step: view.step?.current ?? null,
      });
      result = reply.moved ? 'moved' : reply.reason;
    } catch {
      result = 'failed';
    }
    if (this.#isStale(mount, lesson)) return;
    // After success the button waits for the next snapshot, which can arrive before the reply. A
    // refusal is about the step, so it is said while that step can still be left.
    const now = this.#state.view;
    const applies = now === view || (result !== 'moved' && now !== null && isSameStep(now, view));
    this.#set({ nextStatus: applies ? result : null });
  }

  stop(): Promise<void> {
    const { phase, lessonId } = this.#state;
    // Main cannot cancel a running start, and double clicks send only one request.
    if (phase !== 'active' || lessonId === null || !this.#api) return Promise.resolve();

    const mountToken = this.#mountToken;
    const lessonToken = this.#lessonToken;
    this.#set({ phase: 'stopping' });
    this.#options.onStopping?.();

    return this.#api.invoke('lesson:stop', { lessonId }).then(
      () => {
        if (this.#isStale(mountToken, lessonToken)) return;
        this.#lessonToken += 1;
        this.#set({
          phase: 'idle',
          lessonId: null,
          sessionId: null,
          checkPending: false,
        });
        this.#options.onSessionEnded?.();
        this.#options.onNotice?.((t) => t.lesson.stopped);
      },
      (error: unknown) => {
        if (this.#isStale(mountToken, lessonToken)) return;
        if (ipcErrorCodeOf(error) === 'no_lesson') {
          this.#lessonToken += 1;
          this.#set({
            phase: 'idle',
            lessonId: null,
            sessionId: null,
            checkPending: false,
          });
          this.#options.onSessionEnded?.();
        } else {
          this.#set({ phase: 'active' });
          this.#options.onStopFailed?.();
        }
        this.#options.onNotice?.(formatLessonStopError(error));
      },
    );
  }

  /**
   * Handles `<Board onCheck={...} />`. Returns the promise so the board keeps its pending guard
   * until `lesson:check` settles. Shows the verdict only if the lesson and board did not change.
   */
  check(payload: AnswerCheckPayload, board: BoardHandle | null = this.#board): Promise<void> {
    const { phase, lessonId, checkPending } = this.#state;
    if (phase !== 'active' || lessonId === null) {
      this.#options.onNotice?.((t) => t.errors.check.no_lesson);
      return Promise.resolve();
    }
    if (!this.#api || checkPending) return Promise.resolve();

    // Frames of former tasks stay on the board: only the current one is sent. Without a
    // `lesson:state` main alone decides.
    const task = this.#state.view?.task;
    if (task === null) return Promise.resolve();
    if (task && (task.taskId !== payload.taskId || task.frameId !== payload.frameId)) {
      this.#options.onNotice?.((t) => t.errors.codes.task_mismatch);
      return Promise.resolve();
    }

    const mountToken = this.#mountToken;
    const lessonToken = this.#lessonToken;
    const submittedBoard = board;
    this.#set({ checkPending: true });

    return this.#api
      .invoke('lesson:check', {
        lessonId,
        taskId: payload.taskId,
        frameId: payload.frameId,
        confidence: payload.confidence,
        answer: payload.answer,
      })
      .then(
        (response) => {
          if (this.#isStale(mountToken, lessonToken)) return;
          this.#set({ checkPending: false });
          if (
            submittedBoard !== null &&
            this.#board === submittedBoard &&
            this.#state.lessonId === lessonId
          ) {
            try {
              submittedBoard.showVerdict(response.verdict, payload.frameId);
            } catch {
              this.#options.onNotice?.((t) => t.lesson.verdictNotShown);
            }
          }
        },
        (error: unknown) => {
          if (this.#isStale(mountToken, lessonToken)) return;
          this.#set({ checkPending: false });
          this.#options.onNotice?.(formatLessonCheckError(error));
        },
      );
  }

  #isStale(mountToken: number, lessonToken: number): boolean {
    return mountToken !== this.#mountToken || lessonToken !== this.#lessonToken;
  }

  #set(patch: Partial<LessonState>): void {
    if (this.#state.phase === 'starting' && patch.phase) this.#earlyViews.clear();
    if (patch.phase === 'idle') patch = { ...patch, view: null, nextStatus: null };
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

/** Both offer to leave the same step of the same stage. */
function isSameStep(a: LessonViewState, b: LessonViewState): boolean {
  const stage = ({ stages }: LessonViewState) => stages.find((s) => s.status === 'current')?.id;
  return (
    Boolean(a.controls?.includes('next')) &&
    stage(a) === stage(b) &&
    a.step?.current === b.step?.current
  );
}
