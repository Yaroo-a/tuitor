import { DataSourceError } from './errors.js';

interface Flight<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

/**
 * Merges identical concurrent requests. Each caller may cancel on its own; the shared work is
 * cancelled only when nobody is waiting for it any more.
 */
export class SingleFlight<T> {
  private readonly flights = new Map<string, Flight<T>>();

  run(key: string, signal: AbortSignal | undefined, work: (s: AbortSignal) => Promise<T>) {
    const cancelled = (): DataSourceError =>
      new DataSourceError('aborted', 'The request was cancelled.');
    if (signal?.aborted) return Promise.reject<T>(cancelled());

    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = work(controller.signal);
      const created: Flight<T> = { promise, controller, waiters: 0 };
      this.flights.set(key, created);
      const drop = (): void => {
        if (this.flights.get(key) === created) this.flights.delete(key);
      };
      void promise.then(drop, drop);
      flight = created;
    }

    const current = flight;
    current.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        current.waiters -= 1;
        if (current.waiters === 0) {
          if (this.flights.get(key) === current) this.flights.delete(key);
          current.controller.abort();
        }
        reject(cancelled());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      current.promise.then(
        (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error instanceof Error ? error : cancelled());
        },
      );
    });
  }
}
