// From the start to the exit, in the order the data needs (SHELL-18, ADR 0012 and 0026): the page
// saves its board, then everything that writes stops, then the database closes. No `electron`
// import: the app and the window are injected, so the whole wiring is unit-tested; `index.ts` only
// names the parts, and each of them is required.
import { errorSummary, type Logger } from './logger.js';
import type { ClosableWindow, LastSave } from './lessons/last-save.js';

export const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Subset of `Electron.App`. */
export interface QuittableApp {
  on(event: 'before-quit', listener: (event: { preventDefault(): void }) => void): unknown;
  quit(): void;
}

/** Subset of `Electron.BrowserWindow`. */
export interface LessonWindow extends ClosableWindow {
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown;
  on(event: 'closed', listener: () => void): unknown;
  readonly webContents: {
    on(event: 'did-navigate', listener: () => void): unknown;
    on(
      event: 'render-process-gone',
      listener: (event: unknown, details: { readonly reason: string }) => void,
    ): unknown;
  };
}

export interface AppLifecycleDeps {
  readonly app: QuittableApp;
  readonly host: { start(): Promise<unknown>; shutdown(): Promise<void> };
  readonly courses: { start(): void; stop(): Promise<void> };
  readonly lessons: { stop(): Promise<void> };
  readonly boards: { appStarted(): void };
  readonly lastSave: Pick<LastSave, 'mayLeave' | 'pageChanged' | 'guardClose'>;
  /** Board commands that wait for the page: nobody will answer them. */
  readonly boardCommands: { dispose(): void };
  readonly externalTools: { stop(): void };
  readonly logger: Logger;
  readonly timeoutMs?: number;
}

export class AppLifecycle {
  readonly #deps: AppLifecycleDeps;
  /** `asking`: the page is saving its board and the quit may still be called off. */
  #quit: 'no' | 'asking' | 'stopping' | 'done' = 'no';
  #signalled = false;

  constructor(deps: AppLifecycleDeps) {
    this.#deps = deps;
    deps.app.on('before-quit', (event) => this.#beforeQuit(event));
  }

  /** Before the first window: the database, then what reads it. */
  async start(): Promise<void> {
    const { host, boards, courses } = this.#deps;
    await host.start();
    boards.appStarted();
    courses.start();
  }

  /** The board lives in the page, so its lesson ends with it: no CLI runs on without a board. */
  watchWindow(win: LessonWindow): void {
    const { lastSave, logger } = this.#deps;
    // A committed page load: a reload (navigation elsewhere is blocked before the commit). The
    // first load of the window finds no lesson.
    win.webContents.on('did-navigate', () => this.#pageGone());
    win.webContents.on('render-process-gone', (_event, details) => {
      logger.error('window', `renderer gone: ${details.reason}`);
      this.#pageGone();
    });
    // Not while the quit is still asking: the page is needed until it has answered.
    lastSave.guardClose(win, () => this.#quit === 'stopping' || this.#quit === 'done');
    win.on('closed', () => this.#pageGone());
  }

  /** SIGINT or SIGTERM. The system does not ask twice, so unsaved changes do not hold it. */
  signalled(): void {
    this.#signalled = true;
    this.#deps.app.quit();
  }

  #pageGone(): void {
    const { lastSave, lessons, boardCommands } = this.#deps;
    lastSave.pageChanged();
    void lessons.stop().catch((error: unknown) => this.#failed('lessons', error));
    boardCommands.dispose();
  }

  /** Holds the quit until the board is saved and the database is closed, then quits for real. */
  #beforeQuit(event: { preventDefault(): void }): void {
    if (this.#quit === 'done') return;
    event.preventDefault();
    if (this.#quit !== 'no') return;
    this.#quit = 'asking';
    void this.#deps.lastSave.mayLeave().then((may) => {
      if (may || this.#signalled) void this.#shutDown();
      else this.#quit = 'no';
    });
  }

  async #shutDown(): Promise<void> {
    const { app, boardCommands, externalTools, logger } = this.#deps;
    const { timeoutMs = SHUTDOWN_TIMEOUT_MS } = this.#deps;
    this.#quit = 'stopping';
    boardCommands.dispose();
    externalTools.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        logger.error('main', `shutdown did not finish in ${timeoutMs} ms`);
        resolve();
      }, timeoutMs);
    });
    await Promise.race([this.#stopAll(), timeout]);
    clearTimeout(timer);
    this.#quit = 'done';
    logger.info('main', 'exit');
    app.quit();
  }

  /** Whatever writes to the database stops before it closes. A failure does not skip the rest. */
  async #stopAll(): Promise<void> {
    const { courses, lessons, host } = this.#deps;
    const steps: readonly [string, () => Promise<void>][] = [
      ['courses', () => courses.stop()],
      ['lessons', () => lessons.stop()],
      ['services', () => host.shutdown()],
    ];
    for (const [name, stop] of steps) {
      try {
        await stop();
      } catch (error) {
        this.#failed(name, error);
      }
    }
  }

  #failed(name: string, error: unknown): void {
    this.#deps.logger.error('main', `${name} did not stop cleanly: ${errorSummary(error)}`);
  }
}
