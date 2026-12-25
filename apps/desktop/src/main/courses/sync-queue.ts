// One sync at a time, across all courses (SHELL-10). A source that waits or runs is not queued
// again; a failed job never stops the queue; `cancel` and `stop` abort the running job.

export interface SyncJob {
  readonly courseId: string;
  readonly sourceId: string;
}

export interface SyncQueueOptions {
  /** Runs one job; must not reject. */
  readonly run: (job: SyncJob, signal: AbortSignal) => Promise<void>;
  /** How long `stop` waits for a job that ignores its abort signal. */
  readonly stopTimeoutMs?: number;
}

export const DEFAULT_STOP_TIMEOUT_MS = 3000;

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

  hasCourse(courseId: string): boolean {
    return this.#waiting.some((job) => job.courseId === courseId);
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

  /** Drops everything and aborts the running job; no job starts afterwards. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#waiting = [];
    const running = this.#running;
    if (!running) return;
    running.abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      running.done,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.#options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  #next(): void {
    if (this.#running || this.#stopped) return;
    const job = this.#waiting.shift();
    if (!job) return;
    const abort = new AbortController();
    // Starts in a microtask, so `#running` is set before the job looks at the queue.
    const done = Promise.resolve()
      .then(() => this.#options.run(job, abort.signal))
      .catch(() => undefined)
      .finally(() => {
        this.#running = null;
        this.#next();
      });
    this.#running = { job, abort, done };
  }
}
