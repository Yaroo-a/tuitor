// Time limit and cancellation for work that runs on the caller's thread.
import { setImmediate } from 'node:timers/promises';
import { DocumentError, throwIfAborted } from './errors.js';

const SLICE_MS = 15;

export class Budget {
  readonly #deadline: number;
  #yieldedAt = performance.now();

  constructor(
    private readonly signal: AbortSignal | undefined,
    timeoutMs: number,
  ) {
    this.#deadline = performance.now() + timeoutMs;
  }

  check(): void {
    throwIfAborted(this.signal);
    if (performance.now() > this.#deadline) {
      throw new DocumentError('timeout', 'processing took too long');
    }
  }

  /** `check`, and let the event loop run if this slice has been long enough. */
  async breathe(): Promise<void> {
    if (performance.now() - this.#yieldedAt > SLICE_MS) {
      await setImmediate();
      this.#yieldedAt = performance.now();
    }
    this.check();
  }
}
