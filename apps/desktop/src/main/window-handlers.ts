// `window:text-scale` (SHELL-22, ADR 0022). The scale is known once per window, shortly before the
// window is shown; a page that asks earlier waits for it, a reloaded page gets the same value.
import { DEFAULT_SYSTEM_TEXT_SCALE, WindowTextScaleResponse } from '@tutor/contracts';
import type { InvokeHandlers } from './ipc.js';

export class WindowTextScale {
  #settle: (scale: number) => void = () => {};
  #scale: Promise<number> = Promise.resolve(DEFAULT_SYSTEM_TEXT_SCALE);

  /** A new window: whatever was measured for the previous one no longer counts. */
  startMeasuring(): void {
    this.#scale = new Promise((resolve) => {
      this.#settle = resolve;
    });
  }

  /** The first value counts; an unknown or implausible one becomes 1. */
  measured(scale: unknown): void {
    const parsed = WindowTextScaleResponse.safeParse({ systemTextScale: scale });
    this.#settle(parsed.success ? parsed.data.systemTextScale : DEFAULT_SYSTEM_TEXT_SCALE);
  }

  get(): Promise<number> {
    return this.#scale;
  }
}

export type WindowHandlers = Pick<InvokeHandlers, 'window:text-scale'>;

export function createWindowHandlers(scale: Pick<WindowTextScale, 'get'>): WindowHandlers {
  return { 'window:text-scale': async () => ({ systemTextScale: await scale.get() }) };
}
