// Courses as main tells of them: deadlines and the state of their sources. Reading only, and
// taking a course out of the archive when the student asks for it.
import type { CourseView, SourceStatePayload, SourceView } from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';

/** The state of a sync comes whole: what it does not name is over. */
function withState(
  { id, kind, label, autosync }: SourceView,
  { status, lastSyncedAt, errorCode, report, progress }: SourceStatePayload,
): SourceView {
  return {
    ...{ id, kind, label, autosync, status },
    ...(lastSyncedAt !== undefined && { lastSyncedAt }),
    ...(errorCode !== undefined && { errorCode }),
    ...(report !== undefined && { report }),
    ...(progress !== undefined && { progress }),
  };
}

export class CoursesStore {
  #state: readonly CourseView[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #api: TutorApi | undefined;
  readonly #onChanged: () => void;
  /** Only the last answer counts. */
  #request = 0;

  constructor(api: TutorApi | undefined, onChanged: () => void = () => undefined) {
    this.#api = api;
    this.#onChanged = onChanged;
  }

  readonly getState = (): readonly CourseView[] => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  connect(): () => void {
    const off = this.#api?.on('source:state', (state) => {
      this.#set(
        this.#state.map((course) =>
          course.id === state.courseId
            ? {
                ...course,
                sources: course.sources.map((source) =>
                  source.id === state.sourceId ? withState(source, state) : source,
                ),
              }
            : course,
        ),
      );
      // A sync may bring deadlines too.
      if (state.status !== 'syncing') void this.load();
    });
    void this.load();
    return () => {
      this.#request++;
      off?.();
    };
  }

  /** Without an answer the cards say less, and nothing else is lost. */
  async load(): Promise<void> {
    const request = ++this.#request;
    try {
      const answer = await this.#api?.invoke('course:list', {});
      if (answer && request === this.#request) this.#set(answer.courses);
    } catch (error) {
      console.error('course:list failed', error);
    }
  }

  /** Whether the course is among «Мої курси» again. */
  readonly restore = async (courseId: string): Promise<boolean> => {
    try {
      await this.#api?.invoke('course:archive', { courseId, archived: false });
    } catch (error) {
      console.error('course:archive failed', error);
      return false;
    }
    this.#onChanged();
    await this.load();
    return true;
  };

  #set(state: readonly CourseView[]): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
}
