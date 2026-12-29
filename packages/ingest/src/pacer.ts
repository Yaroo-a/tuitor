import { setImmediate } from 'node:timers/promises';

const SLICE_MS = 10;
/** For loops over the items of a course: a pause at least once per so many of them. */
export const MAX_SLICE_ITEMS = 25;

/**
 * Cuts long work on the main thread into short slices. Call `pause` between small steps: from
 * time to time it lets the event loop run. What was true before it may not be true after it.
 */
export class Pacer {
  #began = performance.now();
  #steps = 0;

  /** `maxSteps`: a slice also ends after so many steps, however fast they were. */
  constructor(private readonly maxSteps = Infinity) {}

  async pause(): Promise<void> {
    this.#steps += 1;
    if (this.#steps < this.maxSteps && performance.now() - this.#began < SLICE_MS) return;
    await setImmediate();
    this.#began = performance.now();
    this.#steps = 0;
  }
}
