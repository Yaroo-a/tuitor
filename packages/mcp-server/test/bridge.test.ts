// Unit tests for the transport-agnostic `PendingBoardBridge` (ADR 0010 correlation rules).
import type { BoardCommand, BoardCommandPushPayload } from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BoardBridgeError,
  createPendingBoardBridge,
  createUnconfiguredBoardBridge,
} from '../src/bridge.js';

const ADD_FRAME: BoardCommand = {
  method: 'add',
  input: { element: { frame: 'Step 1: overview' } },
};

function seqIds(prefix = 'req'): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createPendingBoardBridge', () => {
  it('correlates concurrent commands by requestId and resolves each once', async () => {
    const sent: BoardCommandPushPayload[] = [];
    const bridge = createPendingBoardBridge({
      transport: {
        send(payload) {
          sent.push(payload);
        },
      },
      createRequestId: seqIds(),
    });

    const first = bridge.request(ADD_FRAME);
    const second = bridge.request({
      method: 'annotate',
      input: { annotate: 'el-1', kind: 'arrow', label: 'focus' },
    });

    expect(sent.map((p) => p.requestId)).toEqual(['req-1', 'req-2']);
    expect(bridge.pendingCount()).toBe(2);

    // Resolve out of order.
    expect(
      bridge.resolve({
        requestId: 'req-2',
        result: { ok: true, data: { method: 'annotate', output: { id: 'ann-1' } } },
      }),
    ).toEqual({ accepted: true });

    expect(
      bridge.resolve({
        requestId: 'req-1',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-1' } } },
      }),
    ).toEqual({ accepted: true });

    expect(bridge.pendingCount()).toBe(0);
    await expect(first).resolves.toEqual({
      ok: true,
      data: { method: 'add', output: { id: 'frame-1' } },
    });
    await expect(second).resolves.toEqual({
      ok: true,
      data: { method: 'annotate', output: { id: 'ann-1' } },
    });
  });

  it('ignores duplicate and unknown requestIds', async () => {
    const bridge = createPendingBoardBridge({
      transport: { send() {} },
      createRequestId: seqIds(),
    });

    expect(
      bridge.resolve({
        requestId: 'unknown-99',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-x' } } },
      }),
    ).toEqual({ accepted: false });

    const promise = bridge.request(ADD_FRAME);

    expect(
      bridge.resolve({
        requestId: 'req-1',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-1' } } },
      }),
    ).toEqual({ accepted: true });

    // Duplicate result must be rejected and ignored.
    expect(
      bridge.resolve({
        requestId: 'req-1',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-duplicate' } } },
      }),
    ).toEqual({ accepted: false });

    await expect(promise).resolves.toEqual({
      ok: true,
      data: { method: 'add', output: { id: 'frame-1' } },
    });
  });

  it('rejects malformed board:command-result payloads without consuming the pending request', async () => {
    const bridge = createPendingBoardBridge({
      transport: { send() {} },
      createRequestId: seqIds(),
    });

    const promise = bridge.request(ADD_FRAME);

    expect(bridge.resolve({ requestId: 'req-1', result: { ok: true } })).toEqual({
      accepted: false,
    });
    expect(bridge.pendingCount()).toBe(1);

    expect(
      bridge.resolve({
        requestId: 'req-1',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-1' } } },
      }),
    ).toEqual({ accepted: true });

    await expect(promise).resolves.toEqual({
      ok: true,
      data: { method: 'add', output: { id: 'frame-1' } },
    });
  });

  it('times out pending commands and ignores late results', async () => {
    vi.useFakeTimers();
    const bridge = createPendingBoardBridge({
      transport: { send() {} },
      timeoutMs: 250,
      createRequestId: seqIds(),
    });

    const promise = bridge.request(ADD_FRAME);
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'BoardBridgeError',
      code: 'bridge_timeout',
      requestId: 'req-1',
    });

    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(bridge.pendingCount()).toBe(0);

    // Late result after timeout must be ignored.
    expect(
      bridge.resolve({
        requestId: 'req-1',
        result: { ok: true, data: { method: 'add', output: { id: 'frame-late' } } },
      }),
    ).toEqual({ accepted: false });
  });

  it('supports synchronous re-entrant resolution inside transport.send', async () => {
    const bridge = createPendingBoardBridge({
      transport: {
        send(payload) {
          bridge.resolve({
            requestId: payload.requestId,
            result: { ok: true, data: { method: 'add', output: { id: 'frame-sync' } } },
          });
        },
      },
      createRequestId: seqIds(),
    });

    await expect(bridge.request(ADD_FRAME)).resolves.toEqual({
      ok: true,
      data: { method: 'add', output: { id: 'frame-sync' } },
    });
    expect(bridge.pendingCount()).toBe(0);
  });

  it('rejects and clears pending entry when transport.send throws or rejects', async () => {
    const syncFail = createPendingBoardBridge({
      transport: {
        send() {
          throw new Error('pipe closed');
        },
      },
      createRequestId: seqIds(),
    });
    const syncErr = await syncFail.request(ADD_FRAME).then(
      () => {
        throw new Error('expected syncFail.request to reject');
      },
      (err: unknown) => err,
    );
    expect(syncErr).toBeInstanceOf(BoardBridgeError);
    expect((syncErr as BoardBridgeError).code).toBe('bridge_error');
    expect((syncErr as BoardBridgeError).message).toContain('pipe closed');
    expect(syncFail.pendingCount()).toBe(0);

    const asyncFail = createPendingBoardBridge({
      transport: {
        send() {
          return Promise.reject(new Error('socket reset'));
        },
      },
      createRequestId: seqIds(),
    });
    const asyncErr = await asyncFail.request(ADD_FRAME).then(
      () => {
        throw new Error('expected asyncFail.request to reject');
      },
      (err: unknown) => err,
    );
    expect(asyncErr).toBeInstanceOf(BoardBridgeError);
    expect((asyncErr as BoardBridgeError).code).toBe('bridge_error');
    expect((asyncErr as BoardBridgeError).message).toContain('socket reset');
    expect(asyncFail.pendingCount()).toBe(0);
  });

  it('rejects pending and future requests after dispose', async () => {
    const bridge = createPendingBoardBridge({
      transport: { send() {} },
      createRequestId: seqIds(),
    });

    const pending = bridge.request(ADD_FRAME);
    bridge.dispose();

    await expect(pending).rejects.toMatchObject({
      name: 'BoardBridgeError',
      code: 'bridge_disposed',
    });
    await expect(bridge.request(ADD_FRAME)).rejects.toMatchObject({
      name: 'BoardBridgeError',
      code: 'bridge_disposed',
    });
    expect(bridge.pendingCount()).toBe(0);
  });

  it('validates timeoutMs option', () => {
    expect(() =>
      createPendingBoardBridge({
        transport: { send() {} },
        timeoutMs: 0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createPendingBoardBridge({
        transport: { send() {} },
        timeoutMs: Number.NaN,
      }),
    ).toThrow(RangeError);
  });

  it('createUnconfiguredBoardBridge rejects with a clear bridge_error', async () => {
    const bridge = createUnconfiguredBoardBridge();
    const error = await bridge.request(ADD_FRAME).then(
      () => {
        throw new Error('expected unconfigured bridge to reject');
      },
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(BoardBridgeError);
    expect((error as BoardBridgeError).code).toBe('bridge_error');
    expect((error as BoardBridgeError).message).toContain('SHELL-02/03');
  });
});
