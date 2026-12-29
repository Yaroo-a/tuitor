// Closing the window and quitting wait for the last save of the page (SHELL-18, ADR 0026). No
// `electron` import: the window is injected, so this is unit-tested.
import type { PushTarget } from '../ipc.js';
import { BOARD_FLUSH_TIMEOUT_MS, type BoardFlush, type FlushResult } from './board-flush.js';
import type { LessonBoards } from './lesson-boards.js';

export interface LastSaveDeps {
  readonly boards: Pick<LessonBoards, 'pageUsed' | 'pageLoaded' | 'idle'>;
  readonly flush: Pick<BoardFlush, 'request' | 'pageGone'>;
  readonly getPage: () => PushTarget | null;
  readonly timeoutMs?: number;
}

/** Subset of `Electron.BrowserWindow`. */
export interface ClosableWindow {
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown;
  isDestroyed(): boolean;
  close(): void;
}

export class LastSave {
  readonly #deps: LastSaveDeps;
  #held = false;

  constructor(deps: LastSaveDeps) {
    this.#deps = deps;
  }

  /** A page that never touched a board is not waited for. */
  get needed(): boolean {
    return this.#deps.boards.pageUsed;
  }

  /** Ends in a limited time and never rejects. */
  async run(): Promise<FlushResult> {
    const { boards, flush, getPage, timeoutMs = BOARD_FLUSH_TIMEOUT_MS } = this.#deps;
    const page = this.needed ? getPage() : null;
    const result = page ? await flush.request(page) : 'saved';
    // A page that closed or fell silent may have sent its save before.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)));
    await Promise.race([boards.idle(), timeout]);
    clearTimeout(timer);
    return result;
  }

  /**
   * Whether the app stays open because of unsaved changes: once, so that the student sees what the
   * page says about them. Asked again, it closes: a full disk must not lock the app.
   */
  holds(result: FlushResult): boolean {
    if (result !== 'unsaved' || this.#held) return false;
    this.#held = true;
    return true;
  }

  /** A new page, or the old one is gone. */
  pageChanged(): void {
    this.#held = false;
    this.#deps.flush.pageGone();
    this.#deps.boards.pageLoaded();
  }

  /** `isQuitting`: the quit has made the last save itself. */
  guardClose(win: ClosableWindow, isQuitting: () => boolean): void {
    let state: 'open' | 'saving' | 'saved' = 'open';
    win.on('close', (event) => {
      if (state === 'saved' || isQuitting() || !this.needed) return;
      event.preventDefault();
      if (state === 'saving') return;
      state = 'saving';
      void this.run().then((result) => {
        state = this.holds(result) ? 'open' : 'saved';
        if (state === 'saved' && !win.isDestroyed()) win.close();
      });
    });
  }
}
