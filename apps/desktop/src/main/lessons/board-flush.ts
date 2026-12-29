// The last save before the page goes away (SHELL-18, ADR 0024): main asks with
// `lesson:board-flush` and waits, for a limited time, for `lesson:board-flushed`.
import { randomUUID } from 'node:crypto';
import type { LessonBoardFlushedRequest, LessonBoardFlushedResponse } from '@tutor/contracts';
import { sendPush, type PushTarget } from '../ipc.js';
import type { Logger } from '../logger.js';

export const BOARD_FLUSH_TIMEOUT_MS = 5000;

/** `unsaved`: the page says that changes are not on disk. `silent`: it did not answer. */
export type FlushResult = 'saved' | 'unsaved' | 'silent';

export class BoardFlush {
  readonly #logger: Logger;
  readonly #timeoutMs: number;
  #pending: {
    readonly requestId: string;
    readonly result: Promise<FlushResult>;
    readonly settle: (result: FlushResult) => void;
  } | null = null;

  constructor(logger: Logger, timeoutMs = BOARD_FLUSH_TIMEOUT_MS) {
    this.#logger = logger;
    this.#timeoutMs = timeoutMs;
  }

  /** A second request while one waits gets the same answer. Never rejects. */
  request(target: PushTarget): Promise<FlushResult> {
    if (this.#pending) return this.#pending.result;
    const requestId = randomUUID();
    let settle!: (result: FlushResult) => void;
    const result = new Promise<FlushResult>((resolve) => {
      const timer = setTimeout(() => settle('silent'), this.#timeoutMs);
      settle = (value) => {
        if (this.#pending?.requestId !== requestId) return;
        this.#pending = null;
        clearTimeout(timer);
        if (value !== 'saved') this.#logger.error('boards', `last save of the page: ${value}`);
        resolve(value);
      };
    });
    this.#pending = { requestId, result, settle };
    try {
      if (!sendPush(target, 'lesson:board-flush', { requestId })) settle('silent');
    } catch {
      settle('silent');
    }
    return result;
  }

  answer({ requestId, unsaved }: LessonBoardFlushedRequest): LessonBoardFlushedResponse {
    if (this.#pending?.requestId !== requestId) return { accepted: false };
    this.#pending.settle(unsaved ? 'unsaved' : 'saved');
    return { accepted: true };
  }

  /** The page is gone: nobody will answer. */
  pageGone(): void {
    this.#pending?.settle('silent');
  }
}
