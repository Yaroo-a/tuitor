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
  /** The student has already been kept once for the changes that are not on disk now. */
  #held = false;
  #asking: Promise<boolean> | null = null;
  /** Page loads so far. */
  #pages = 0;

  constructor(deps: LastSaveDeps) {
    this.#deps = deps;
  }

  /** A page that never touched a board is not waited for. */
  get needed(): boolean {
    return this.#deps.boards.pageUsed;
  }

  /**
   * Asks the page for its last save. `false`: changes are not on disk, and the app stays open once,
   * so that the student sees what the page says about them. Asked again, it lets go: a full disk
   * must not lock the app. The window and the quit asking at the same time get one answer. Ends in
   * a limited time and never rejects.
   */
  mayLeave(): Promise<boolean> {
    this.#asking ??= this.#ask().finally(() => (this.#asking = null));
    return this.#asking;
  }

  async #ask(): Promise<boolean> {
    // As it was when the student asked: a page that saves something during every flush and still
    // reports unsaved changes must not hold the app for ever.
    const heldBefore = this.#held;
    const page = this.#pages;
    const result = await this.#flush();
    // The page that answered is gone, and what it had not saved with it.
    if (result !== 'unsaved' || heldBefore || page !== this.#pages) return true;
    this.#held = true;
    return false;
  }

  async #flush(): Promise<FlushResult> {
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
   * A board is on disk, so changes that fail after this are new ones and hold the app again. A save
   * during a flush is a part of that attempt to leave.
   */
  boardSaved(): void {
    if (this.#asking !== null) return;
    this.#held = false;
  }

  /** A new page, or the old one is gone. */
  pageChanged(): void {
    this.#pages += 1;
    this.#held = false;
    this.#deps.flush.pageGone();
    this.#deps.boards.pageLoaded();
  }

  /** `hasLeft`: the quit has asked the page itself and nothing calls it off any more. */
  guardClose(win: ClosableWindow, hasLeft: () => boolean): void {
    let state: 'open' | 'asking' | 'free' = 'open';
    win.on('close', (event) => {
      if (state === 'free' || hasLeft() || !this.needed) return;
      event.preventDefault();
      if (state === 'asking') return;
      state = 'asking';
      void this.mayLeave().then((may) => {
        state = may ? 'free' : 'open';
        if (may && !win.isDestroyed()) win.close();
      });
    });
  }
}
