import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BoardCommandBroker,
  BoardCommandError,
  DEFAULT_BOARD_COMMAND_TIMEOUT_MS,
} from './board-command-broker.js';
import type { PushTarget } from './ipc.js';

function fakeTarget(destroyed = false): PushTarget & { sent: Array<[string, unknown]> } {
  const sent: Array<[string, unknown]> = [];
  return {
    sent,
    send: (channel, payload) => {
      sent.push([channel, payload]);
    },
    isDestroyed: () => destroyed,
  };
}

const snapshotCommand = {
  method: 'snapshotFrame' as const,
  input: { frameId: 'frame-1' },
};

const errorResult = {
  ok: false as const,
  error: { code: 'not_found' as const, message: 'missing frame' },
};

afterEach(() => {
  vi.useRealTimers();
});

describe('BoardCommandBroker', () => {
  it('accepts a matching pending requestId once and rejects duplicates', async () => {
    const logError = vi.fn();
    vi.useFakeTimers({ now: 1_000_000 });
    const broker = new BoardCommandBroker({ logError });
    const target = fakeTarget();

    const promise = broker.send(target, snapshotCommand, { requestId: 'req-1' });
    expect(broker.pendingCount).toBe(1);
    expect(target.sent).toEqual([
      [
        'board:command',
        {
          requestId: 'req-1',
          command: snapshotCommand,
          expiresAt: 1_000_000 + DEFAULT_BOARD_COMMAND_TIMEOUT_MS,
        },
      ],
    ]);

    expect(broker.handleResult('req-1', errorResult)).toEqual({ accepted: true });
    expect(broker.pendingCount).toBe(0);
    await expect(promise).resolves.toEqual(errorResult);

    // Duplicate result is ignored and logged to stderr.
    expect(broker.handleResult('req-1', errorResult)).toEqual({ accepted: false });
    expect(logError).toHaveBeenCalledOnce();
  });

  it('ignores unknown requestIds and sanitizes control characters in stderr logs', () => {
    const logError = vi.fn();
    const broker = new BoardCommandBroker({ logError });

    expect(broker.handleResult('unknown\nid\r\t', errorResult)).toEqual({ accepted: false });
    expect(logError).toHaveBeenCalledOnce();
    const line = String(logError.mock.calls[0]?.[0] ?? '');
    expect(line).not.toContain('\n');
    expect(line).not.toContain('\r');
    expect(line).toContain('unknown?id??');
  });

  it('applies DEFAULT_BOARD_COMMAND_TIMEOUT_MS when no timeoutMs is passed and rejects on timeout', async () => {
    vi.useFakeTimers();
    const logError = vi.fn();
    const broker = new BoardCommandBroker({ logError });
    const target = fakeTarget();

    const promise = broker.send(target, snapshotCommand, { requestId: 'req-default' });
    const expectation = expect(promise).rejects.toMatchObject({
      name: 'BoardCommandError',
      code: 'timeout',
      requestId: 'req-default',
    });

    await vi.advanceTimersByTimeAsync(DEFAULT_BOARD_COMMAND_TIMEOUT_MS - 1);
    expect(broker.pendingCount).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await expectation;
    expect(broker.pendingCount).toBe(0);
    expect(logError).toHaveBeenCalledOnce();
  });

  it('stamps expiresAt with the same deadline as its own timeout', async () => {
    vi.useFakeTimers({ now: 5_000 });
    const broker = new BoardCommandBroker({ logError: vi.fn() });
    const target = fakeTarget();
    let rejectedAt = 0;
    const done = broker
      .send(target, snapshotCommand, { timeoutMs: 250 })
      .catch(() => (rejectedAt = Date.now()));
    const payload = target.sent[0]?.[1] as { expiresAt: number };
    expect(payload.expiresAt).toBe(5_250);
    await vi.advanceTimersByTimeAsync(250);
    await done;
    expect(rejectedAt).toBe(payload.expiresAt);
  });

  it('rejects non-positive or non-finite timeouts', () => {
    expect(() => new BoardCommandBroker({ defaultTimeoutMs: 0 })).toThrow(RangeError);
    expect(() => new BoardCommandBroker({ defaultTimeoutMs: -5 })).toThrow(RangeError);
    expect(() => new BoardCommandBroker({ defaultTimeoutMs: Number.NaN })).toThrow(RangeError);

    const broker = new BoardCommandBroker({ logError: vi.fn() });
    expect(() =>
      broker.send(fakeTarget(), snapshotCommand, { requestId: 'req-bad', timeoutMs: 0 }),
    ).toThrow(RangeError);
    expect(broker.pendingCount).toBe(0);
  });

  it('times out pending commands, deletes them, and ignores late results', async () => {
    vi.useFakeTimers();
    const logError = vi.fn();
    const broker = new BoardCommandBroker({ logError });
    const target = fakeTarget();

    const promise = broker.send(target, snapshotCommand, { requestId: 'req-late', timeoutMs: 100 });
    const expectation = expect(promise).rejects.toBeInstanceOf(BoardCommandError);
    await vi.advanceTimersByTimeAsync(100);

    await expectation;
    expect(broker.pendingCount).toBe(0);

    // Late response after timeout must be rejected.
    expect(broker.handleResult('req-late', errorResult)).toEqual({ accepted: false });
    expect(logError).toHaveBeenCalledTimes(2);
  });

  it('resolves immediately when the push target is destroyed', async () => {
    const broker = new BoardCommandBroker({ logError: vi.fn() });
    const result = await broker.send(fakeTarget(true), snapshotCommand, { requestId: 'req-dead' });
    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(broker.pendingCount).toBe(0);
  });

  it('dispose rejects all pending commands and clears timers', async () => {
    vi.useFakeTimers();
    const broker = new BoardCommandBroker({ logError: vi.fn() });
    const target = fakeTarget();

    const p1 = broker.send(target, snapshotCommand, {
      requestId: 'req-quit-1',
      timeoutMs: 5000,
    });
    const p2 = broker.send(target, snapshotCommand, {
      requestId: 'req-quit-2',
      timeoutMs: 5000,
    });
    const e1 = expect(p1).rejects.toMatchObject({
      name: 'BoardCommandError',
      code: 'cancelled',
      requestId: 'req-quit-1',
    });
    const e2 = expect(p2).rejects.toMatchObject({
      name: 'BoardCommandError',
      code: 'cancelled',
      requestId: 'req-quit-2',
    });
    expect(broker.pendingCount).toBe(2);
    broker.dispose();
    expect(broker.pendingCount).toBe(0);
    await e1;
    await e2;
  });
});
