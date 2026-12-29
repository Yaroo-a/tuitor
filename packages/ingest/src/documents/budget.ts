// Time limit and cancellation for work that runs on the caller's thread.
import { Pacer } from '../pacer.js';
import { DocumentError, throwIfAborted } from './errors.js';

export class Budget {
  readonly #deadline: number;
  readonly #pacer = new Pacer();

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
    await this.#pacer.pause();
    this.check();
  }
}
