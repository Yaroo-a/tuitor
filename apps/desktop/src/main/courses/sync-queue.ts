// One sync at a time, across all courses (SHELL-10). A source that waits or runs is not queued
// again; a failed job never stops the queue; `cancel`, `cancelCourse` and `stop` abort the running
// job, and a job that ignores that is given up after a while, so nothing waits for it forever.

export interface SyncJob {
  readonly courseId: string;
  readonly sourceId: string;
}

export interface SyncQueueOptions {
  /** Runs one job; must not reject. */
  readonly run: (job: SyncJob, signal: AbortSignal) => Promise<void>;
  /** How long an aborted job may go on before the queue gives it up. */
  readonly abortTimeoutMs?: number;
  readonly onAbandoned?: (job: SyncJob) => void;
  /** A job is over and no other job of its course waits or runs. Not called after `stop`. */
  readonly onCourseIdle?: (courseId: string) => void;
}

export const DEFAULT_ABORT_TIMEOUT_MS = 3000;

interface Running {
  readonly job: SyncJob;
  readonly abort: AbortController;
  readonly done: Promise<void>;
}

const same = (a: SyncJob, b: SyncJob): boolean =>
  a.courseId === b.courseId && a.sourceId === b.sourceId;

export class SyncQueue {
  readonly #options: SyncQueueOptions;
  #waiting: SyncJob[] = [];
  #running: Running | null = null;
  #stopped = false;

  constructor(options: SyncQueueOptions) {
    this.#options = options;
  }

  /** True while the job waits or runs (an aborted one that is still finishing does not count). */
  has(job: SyncJob): boolean {
    const running = this.#running;
    return (
      (running !== null && !running.abort.signal.aborted && same(running.job, job)) ||
      this.#waiting.some((other) => same(other, job))
    );
  }

  /** True while any job of the course waits or runs. */
  hasCourse(courseId: string): boolean {
    const running = this.#running;
    return (
      (running !== null && !running.abort.signal.aborted && running.job.courseId === courseId) ||
      this.#waiting.some((job) => job.courseId === courseId)
    );
  }

  /** False after `stop`. */
  add(job: SyncJob): boolean {
    if (this.#stopped) return false;
    if (!this.has(job)) {
      this.#waiting.push(job);
      this.#next();
    }
    return true;
  }

  /** Drops the job; resolves when it no longer runs. */
  async cancel(job: SyncJob): Promise<void> {
    this.#waiting = this.#waiting.filter((other) => !same(other, job));
    const running = this.#running;
    if (running && same(running.job, job)) {
      running.abort.abort();
      await running.done;
    }
  }

  /** Drops and aborts every job of the course, without waiting; returns the dropped ones. */
  cancelCourse(courseId: string): SyncJob[] {
    const dropped = this.#waiting.filter((job) => job.courseId === courseId);
    this.#waiting = this.#waiting.filter((job) => job.courseId !== courseId);
    const running = this.#running;
    if (running && !running.abort.signal.aborted && running.job.courseId === courseId) {
      running.abort.abort();
      dropped.unshift(running.job);
    }
    return dropped;
  }

  /** Drops everything and aborts the running job; no job starts afterwards. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#waiting = [];
    const running = this.#running;
    if (!running) return;
    running.abort.abort();
    await running.done;
  }

  #next(): void {
    if (this.#running || this.#stopped) return;
    const job = this.#waiting.shift();
    if (!job) return;
    const abort = new AbortController();
    // Starts in a microtask, so `#running` is set before the job looks at the queue.
    const work = Promise.resolve()
      .then(() => this.#options.run(job, abort.signal))
      .catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const givenUp = new Promise<void>((resolve) => {
      abort.signal.addEventListener('abort', () => {
        timer = setTimeout(() => {
          this.#options.onAbandoned?.(job);
          resolve();
        }, this.#options.abortTimeoutMs ?? DEFAULT_ABORT_TIMEOUT_MS);
      });
    });
    const done = Promise.race([work, givenUp])
      .then(() => {
        clearTimeout(timer);
        this.#running = null;
        this.#next();
        if (!this.#stopped && !this.hasCourse(job.courseId)) {
          this.#options.onCourseIdle?.(job.courseId);
        }
      })
      .catch(() => undefined);
    this.#running = { job, abort, done };
  }
}
