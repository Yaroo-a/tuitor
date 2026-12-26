import { describe, expect, it, vi } from 'vitest';
import { SyncQueue, type SyncJob } from './sync-queue.js';

const job = (sourceId: string): SyncJob => ({ courseId: 'c', sourceId });

function controlled() {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const signals = new Map<string, AbortSignal>();
  const run = vi.fn(
    ({ sourceId }: SyncJob, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        started.push(sourceId);
        signals.set(sourceId, signal);
        finish.set(sourceId, resolve);
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  return { started, finish, signals, run };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('SyncQueue', () => {
  it('runs one job at a time, in order, and never twice at once', async () => {
    const c = controlled();
    const queue = new SyncQueue({ run: c.run });
    for (const id of ['a', 'b', 'a', 'b']) queue.add(job(id));
    await settle();
    expect(c.started).toEqual(['a']);
    c.finish.get('a')!();
    await settle();
    expect(c.started).toEqual(['a', 'b']);
    c.finish.get('b')!();
    await settle();
    expect(c.run).toHaveBeenCalledTimes(2);
    expect(queue.has(job('a'))).toBe(false);
  });

  it('goes on after a job that fails', async () => {
    const run = vi.fn(() => Promise.reject(new Error('boom')));
    const queue = new SyncQueue({ run });
    queue.add(job('a'));
    queue.add(job('b'));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancels a waiting and a running job', async () => {
    const c = controlled();
    const queue = new SyncQueue({ run: c.run });
    for (const id of ['a', 'b', 'd']) queue.add(job(id));
    await settle();
    await queue.cancel(job('b'));
    await queue.cancel(job('a'));
    expect(c.signals.get('a')!.aborted).toBe(true);
    await settle();
    expect(c.started).toEqual(['a', 'd']);
  });

  it('stop aborts the running job, drops the rest and takes nothing more', async () => {
    const c = controlled();
    const queue = new SyncQueue({ run: c.run });
    queue.add(job('a'));
    queue.add(job('b'));
    await settle();
    await queue.stop();
    expect(c.signals.get('a')!.aborted).toBe(true);
    expect(queue.add(job('d'))).toBe(false);
    await settle();
    expect(c.started).toEqual(['a']);
  });

  it('stop does not wait forever for a job that ignores the signal', async () => {
    const queue = new SyncQueue({ run: () => new Promise(() => undefined), abortTimeoutMs: 10 });
    queue.add(job('a'));
    await settle();
    await expect(queue.stop()).resolves.toBeUndefined();
  });

  it('gives up a cancelled job that ignores the signal and goes on', async () => {
    const run = vi.fn(() => new Promise<void>(() => undefined));
    const onAbandoned = vi.fn();
    const queue = new SyncQueue({ run, onAbandoned, abortTimeoutMs: 10 });
    queue.add(job('a'));
    queue.add(job('b'));
    await settle();
    await queue.cancel(job('a'));
    expect(onAbandoned).toHaveBeenCalledWith(job('a'));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
