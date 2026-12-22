// @vitest-environment jsdom
import { StrictMode, useEffect, useRef } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AddElementInput,
  BoardApi,
  BoardCommandError,
  BoardCommandPushPayload,
  BoardCommandResultRequest,
  BoardCommandResultResponse,
} from '@tutor/contracts';

// Avoid loading Excalidraw and its CSS through the `@tutor/board` barrel inside jsdom.
// `BUILTIN_CURVES` mirrors the ids exported from `packages/board/src/curves/catalog.ts`
// (`packages/ui/tsconfig.json` has `rootDir: "src"`, so tests cannot import that file directly).
vi.mock('@tutor/board', () => {
  class MockBoardApiError extends Error {
    override readonly name = 'BoardApiError';
    constructor(
      readonly code: string,
      message: string,
      readonly details?: unknown,
    ) {
      super(message);
    }
  }
  const BUILTIN_CURVE_IDS = [
    'demand',
    'supply',
    'ad',
    'as',
    'ad-as',
    'is-lm',
    'phillips',
    'ppf',
    'labor-market',
    'budget-constraint',
    'indifference',
    'cost-curves',
  ] as const;
  return {
    BUILTIN_CURVES: BUILTIN_CURVE_IDS.map((id) => ({ id })),
    BoardApiError: MockBoardApiError,
    isBoardApiError: (error: unknown): error is MockBoardApiError =>
      error instanceof MockBoardApiError,
  };
});

import {
  BUILTIN_CURVES,
  BoardApiError,
  type BoardApiErrorCode,
  type BoardHandle,
} from '@tutor/board';
import type { TutorApi } from '../theme/bridge';
import {
  BoardCommandBridge,
  MAX_PENDING_BOARD_COMMANDS,
  formatUnknownCurveMessage,
} from './board-bridge';
import { useBoardBridge } from './use-board-bridge';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// 1x1 transparent PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

type CommandListener = (payload: BoardCommandPushPayload) => void;

function createFakeTutorApi(
  invokeImpl?: (
    request: BoardCommandResultRequest,
  ) => Promise<BoardCommandResultResponse> | BoardCommandResultResponse,
) {
  const listeners = new Set<CommandListener>();
  const results: BoardCommandResultRequest[] = [];
  const api = {
    on: (_channel: string, listener: CommandListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invoke: (
      _channel: string,
      request: BoardCommandResultRequest,
    ): Promise<BoardCommandResultResponse> => {
      results.push(request);
      if (invokeImpl) {
        const out = invokeImpl(request);
        return out instanceof Promise ? out : Promise.resolve(out);
      }
      return Promise.resolve({ accepted: true });
    },
  } as unknown as TutorApi;

  const push = (payload: BoardCommandPushPayload) => {
    for (const listener of listeners) listener(payload);
  };

  return { api, listeners, results, push };
}

function createFakeBoardApi(overrides: Partial<BoardApi> = {}): BoardApi {
  return {
    add: vi.fn(() => Promise.resolve({ id: 't1' })),
    update: vi.fn(() => Promise.resolve({ id: 't1' })),
    annotate: vi.fn(() => Promise.resolve({ id: 'a1' })),
    snapshotFrame: vi.fn(() =>
      Promise.resolve({
        frameId: 'f1',
        image: { mimeType: 'image/png' as const, data: PNG },
        answer: null,
      }),
    ),
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resultsById(results: readonly BoardCommandResultRequest[], requestId: string) {
  return results.filter((entry) => entry.requestId === requestId);
}

describe('BoardCommandBridge', () => {
  it('dispatches every contract operation and returns its output unchanged', async () => {
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn(() => Promise.resolve({ id: 'f1' })),
      update: vi.fn(() => Promise.resolve({ id: 't1' })),
      annotate: vi.fn(() => Promise.resolve({ id: 'an1' })),
      snapshotFrame: vi.fn(() =>
        Promise.resolve({
          frameId: 'f1',
          image: { mimeType: 'image/png' as const, data: PNG },
          answer: { check: 'number' as const, value: 42 },
        }),
      ),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    const commands: BoardCommandPushPayload[] = [
      { requestId: 'r-add', command: { method: 'add', input: { element: { frame: 'Крок 1' } } } },
      {
        requestId: 'r-upd',
        command: { method: 'update', input: { id: 't1', element: { text: 'Y = C + I' } } },
      },
      {
        requestId: 'r-ann',
        command: { method: 'annotate', input: { annotate: 't1', kind: 'arrow', label: 'Тут' } },
      },
      {
        requestId: 'r-snap',
        command: { method: 'snapshotFrame', input: { frameId: 'f1' } },
      },
    ];

    for (const payload of commands) fake.push(payload);
    await waitFor(() => expect(fake.results).toHaveLength(4));

    expect(board.add).toHaveBeenCalledWith({ element: { frame: 'Крок 1' } });
    expect(board.update).toHaveBeenCalledWith({ id: 't1', element: { text: 'Y = C + I' } });
    expect(board.annotate).toHaveBeenCalledWith({
      annotate: 't1',
      kind: 'arrow',
      label: 'Тут',
    });
    expect(board.snapshotFrame).toHaveBeenCalledWith({ frameId: 'f1' });

    expect(fake.results).toEqual([
      { requestId: 'r-add', result: { ok: true, data: { method: 'add', output: { id: 'f1' } } } },
      {
        requestId: 'r-upd',
        result: { ok: true, data: { method: 'update', output: { id: 't1' } } },
      },
      {
        requestId: 'r-ann',
        result: { ok: true, data: { method: 'annotate', output: { id: 'an1' } } },
      },
      {
        requestId: 'r-snap',
        result: {
          ok: true,
          data: {
            method: 'snapshotFrame',
            output: {
              frameId: 'f1',
              image: { mimeType: 'image/png', data: PNG },
              answer: { check: 'number', value: 42 },
            },
          },
        },
      },
    ]);

    disconnect();
  });

  it('passes the optional warning field through for add and update', async () => {
    const fake = createFakeTutorApi();
    const addWarning = { code: 'latex_invalid' as const, message: 'Invalid LaTeX in add' };
    const updateWarning = { code: 'latex_invalid' as const, message: 'Invalid LaTeX in update' };
    const board = createFakeBoardApi({
      add: vi.fn(() => Promise.resolve({ id: 't1', warning: addWarning })),
      update: vi.fn(() => Promise.resolve({ id: 't1', warning: updateWarning })),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'w-add',
      command: {
        method: 'add',
        input: { frameId: 'f1', element: { text: '\\frac{', latex: true } },
      },
    });
    fake.push({
      requestId: 'w-upd',
      command: { method: 'update', input: { id: 't1', element: { text: '\\left(', latex: true } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(fake.results).toEqual([
      {
        requestId: 'w-add',
        result: {
          ok: true,
          data: { method: 'add', output: { id: 't1', warning: addWarning } },
        },
      },
      {
        requestId: 'w-upd',
        result: {
          ok: true,
          data: { method: 'update', output: { id: 't1', warning: updateWarning } },
        },
      },
    ]);

    disconnect();
  });

  it('maps every BoardApiError code to a typed error without leaking details', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const expected: Record<BoardApiErrorCode, BoardCommandError['code']> = {
      invalid_input: 'invalid_input',
      unsupported_primitive: 'invalid_input',
      not_found: 'not_found',
      kind_mismatch: 'invalid_input',
      conflict: 'invalid_input',
      not_ready: 'internal',
      render_failed: 'internal',
      unknown_curve: 'invalid_input',
    };
    const entries = Object.entries(expected) as [BoardApiErrorCode, BoardCommandError['code']][];
    let index = 0;
    const rawSecret = 'RAW_BOARD_ERROR_SECRET_8421';
    const inputSecret = 'TASK_PROMPT_SECRET_9912';
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn(() => {
        const entry = entries[index++];
        if (!entry) throw new Error('unexpected extra call');
        return Promise.reject(new BoardApiError(entry[0], rawSecret, { leaked: inputSecret }));
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    for (const [boardCode] of entries) {
      fake.push({
        requestId: `err-${boardCode}`,
        command: { method: 'add', input: { frameId: 'f1', element: { text: inputSecret } } },
      });
    }

    await waitFor(() => expect(fake.results).toHaveLength(entries.length));
    for (const [boardCode, contractCode] of entries) {
      const matched = resultsById(fake.results, `err-${boardCode}`);
      expect(matched).toHaveLength(1);
      expect(matched[0]?.result.ok).toBe(false);
      if (matched[0] && !matched[0].result.ok) {
        expect(matched[0].result.error.code).toBe(contractCode);
      }
    }

    const serializedResults = JSON.stringify(fake.results);
    const serializedConsole = JSON.stringify(errorSpy.mock.calls);
    expect(serializedResults).not.toContain(rawSecret);
    expect(serializedResults).not.toContain(inputSecret);
    expect(serializedConsole).not.toContain(rawSecret);
    expect(serializedConsole).not.toContain(inputSecret);
    expect(errorSpy).toHaveBeenCalledTimes(entries.length);

    disconnect();
  });

  it('maps unknown exceptions to internal without leaking text to result or console', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const asyncSecret = 'UNIQUE_ASYNC_EXCEPTION_SECRET_7319';
    const syncSecret = 'UNIQUE_SYNC_THROW_SECRET_4628';
    const inputSecret = 'UNIQUE_TASK_PAYLOAD_SECRET_5510';

    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn(() => Promise.reject(new Error(asyncSecret))),
      update: vi.fn(() => {
        throw new Error(syncSecret);
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'u-async',
      command: { method: 'add', input: { frameId: 'f1', element: { text: inputSecret } } },
    });
    fake.push({
      requestId: 'u-sync',
      command: { method: 'update', input: { id: 't1', element: { text: inputSecret } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(fake.results).toEqual([
      {
        requestId: 'u-async',
        result: {
          ok: false,
          error: { code: 'internal', message: 'Board command failed due to an internal error.' },
        },
      },
      {
        requestId: 'u-sync',
        result: {
          ok: false,
          error: { code: 'internal', message: 'Board command failed due to an internal error.' },
        },
      },
    ]);

    const allLogs = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
    const allResults = JSON.stringify(fake.results);
    for (const secret of [asyncSecret, syncSecret, inputSecret]) {
      expect(allResults).not.toContain(secret);
      expect(allLogs).not.toContain(secret);
    }

    disconnect();
  });

  it('queues commands arriving before board is ready and runs them in arrival order', async () => {
    const fake = createFakeTutorApi();
    const order: string[] = [];
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) => {
        const label = 'frame' in input.element ? input.element.frame : 'content';
        order.push(`add:${label}`);
        return Promise.resolve({ id: `el-${order.length}` });
      }),
      update: vi.fn(() => {
        order.push('update');
        return Promise.resolve({ id: 'el-1' });
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();

    fake.push({ requestId: 'q1', command: { method: 'add', input: { element: { frame: 'F1' } } } });
    fake.push({
      requestId: 'q2',
      command: { method: 'add', input: { frameId: 'el-1', element: { text: 'hello' } } },
    });
    fake.push({
      requestId: 'q3',
      command: { method: 'update', input: { id: 'el-1', element: { frame: 'F1-updated' } } },
    });

    expect(order).toEqual([]);
    expect(fake.results).toEqual([]);

    bridge.setBoard(board);
    await waitFor(() => expect(fake.results).toHaveLength(3));

    expect(order).toEqual(['add:F1', 'add:content', 'update']);
    expect(fake.results.map((r) => r.requestId)).toEqual(['q1', 'q2', 'q3']);

    disconnect();
  });

  it('returns an immediate error on queue overflow without losing earlier commands', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    const executed: number[] = [];
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) => {
        const text = 'frame' in input.element ? input.element.frame : '';
        executed.push(Number(text.replace('F', '')));
        return Promise.resolve({ id: text });
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();

    for (let i = 0; i < MAX_PENDING_BOARD_COMMANDS; i++) {
      fake.push({
        requestId: `q-${i}`,
        command: { method: 'add', input: { element: { frame: `F${i}` } } },
      });
    }
    expect(fake.results).toHaveLength(0);

    fake.push({
      requestId: 'overflow-1',
      command: { method: 'add', input: { element: { frame: 'OVERFLOW_SECRET' } } },
    });
    expect(fake.results).toHaveLength(1);
    expect(fake.results[0]).toEqual({
      requestId: 'overflow-1',
      result: {
        ok: false,
        error: { code: 'internal', message: 'Board command queue is full.' },
      },
    });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('OVERFLOW_SECRET');

    bridge.setBoard(board);
    await waitFor(() => expect(fake.results).toHaveLength(MAX_PENDING_BOARD_COMMANDS + 1));
    expect(executed).toEqual(Array.from({ length: MAX_PENDING_BOARD_COMMANDS }, (_, i) => i));

    disconnect();
  });

  it('runs commands strictly sequentially across a slow async command', async () => {
    const fake = createFakeTutorApi();
    const slow = createDeferred<{
      frameId: string;
      image: { mimeType: 'image/png'; data: string };
      answer: null;
    }>();
    const events: string[] = [];
    const board = createFakeBoardApi({
      snapshotFrame: vi.fn(async () => {
        events.push('start:snapshotFrame');
        const out = await slow.promise;
        events.push('end:snapshotFrame');
        return out;
      }),
      add: vi.fn(() => {
        events.push('start:add');
        events.push('end:add');
        return Promise.resolve({ id: 't2' });
      }),
      update: vi.fn(() => {
        events.push('start:update');
        events.push('end:update');
        return Promise.resolve({ id: 't2' });
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({ requestId: 's1', command: { method: 'snapshotFrame', input: { frameId: 'f1' } } });
    fake.push({ requestId: 's2', command: { method: 'add', input: { element: { frame: 'F2' } } } });
    fake.push({
      requestId: 's3',
      command: { method: 'update', input: { id: 't2', element: { frame: 'F2b' } } },
    });

    await waitFor(() => expect(events).toEqual(['start:snapshotFrame']));
    expect(fake.results).toHaveLength(0);

    slow.resolve({ frameId: 'f1', image: { mimeType: 'image/png', data: PNG }, answer: null });
    await waitFor(() => expect(fake.results).toHaveLength(3));

    expect(events).toEqual([
      'start:snapshotFrame',
      'end:snapshotFrame',
      'start:add',
      'end:add',
      'start:update',
      'end:update',
    ]);
    expect(fake.results.map((r) => r.requestId)).toEqual(['s1', 's2', 's3']);

    disconnect();
  });

  it('continues processing subsequent commands after a failure in the middle', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    let call = 0;
    const board = createFakeBoardApi({
      add: vi.fn(() => {
        call += 1;
        if (call === 2) return Promise.reject(new BoardApiError('not_found', 'missing'));
        if (call === 3) return Promise.reject(new Error('unexpected failure'));
        return Promise.resolve({ id: `el-${call}` });
      }),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    for (const id of ['m1', 'm2', 'm3', 'm4']) {
      fake.push({ requestId: id, command: { method: 'add', input: { element: { frame: id } } } });
    }

    await waitFor(() => expect(fake.results).toHaveLength(4));
    expect(
      fake.results.map((r) => ({
        requestId: r.requestId,
        ok: r.result.ok,
        code: r.result.ok ? null : r.result.error.code,
      })),
    ).toEqual([
      { requestId: 'm1', ok: true, code: null },
      { requestId: 'm2', ok: false, code: 'not_found' },
      { requestId: 'm3', ok: false, code: 'internal' },
      { requestId: 'm4', ok: true, code: null },
    ]);

    disconnect();
  });

  it('handles invoke rejection, sync throw, and accepted: false safely', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      let attempt = 0;
      const fake = createFakeTutorApi(() => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new Error('REJECT_SECRET_111'));
        if (attempt === 2) throw new Error('SYNC_INVOKE_SECRET_222');
        if (attempt === 3) return Promise.resolve({ accepted: false });
        return Promise.resolve({ accepted: true });
      });
      const board = createFakeBoardApi();
      const bridge = new BoardCommandBridge(fake.api);
      const disconnect = bridge.connect();
      bridge.setBoard(board);

      for (const id of ['i1', 'i2', 'i3', 'i4']) {
        fake.push({ requestId: id, command: { method: 'add', input: { element: { frame: id } } } });
      }

      await waitFor(() => expect(fake.results).toHaveLength(4));
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      expect(unhandled).toEqual([]);
      expect(board.add).toHaveBeenCalledTimes(4);
      const allLogs = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      expect(allLogs).not.toContain('REJECT_SECRET_111');
      expect(allLogs).not.toContain('SYNC_INVOKE_SECRET_222');
      expect(warnSpy).toHaveBeenCalledWith('[board-bridge] board:command-result was not accepted', {
        requestId: 'i3',
      });

      disconnect();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('unsubscribes and fails queued commands with a typed error on dispose', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi();
    const bridge = new BoardCommandBridge(fake.api);
    bridge.connect();

    fake.push({ requestId: 'd1', command: { method: 'add', input: { element: { frame: 'F1' } } } });
    expect(fake.listeners.size).toBe(1);

    bridge.dispose();
    expect(fake.listeners.size).toBe(0);
    expect(fake.results).toEqual([
      {
        requestId: 'd1',
        result: {
          ok: false,
          error: { code: 'internal', message: 'Board unmounted before command could run.' },
        },
      },
    ]);

    fake.push({ requestId: 'd2', command: { method: 'add', input: { element: { frame: 'F2' } } } });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(fake.results).toHaveLength(1);
    expect(board.add).not.toHaveBeenCalled();
  });

  it('fails queued commands on setBoard(null) and resumes on a new board', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    const board2 = createFakeBoardApi({ add: vi.fn(() => Promise.resolve({ id: 'b2' })) });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();

    fake.push({ requestId: 'n1', command: { method: 'add', input: { element: { frame: 'F1' } } } });
    bridge.setBoard(null);

    expect(fake.results).toEqual([
      {
        requestId: 'n1',
        result: {
          ok: false,
          error: { code: 'internal', message: 'Board unmounted before command could run.' },
        },
      },
    ]);

    bridge.setBoard(board2);
    fake.push({ requestId: 'n2', command: { method: 'add', input: { element: { frame: 'F2' } } } });
    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(fake.results[1]).toEqual({
      requestId: 'n2',
      result: { ok: true, data: { method: 'add', output: { id: 'b2' } } },
    });

    disconnect();
  });

  it('ignores duplicate requestId while queued so a command executes only once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi();
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();

    const payload: BoardCommandPushPayload = {
      requestId: 'dup-1',
      command: { method: 'add', input: { element: { frame: 'F1' } } },
    };
    fake.push(payload);
    fake.push(payload);

    bridge.setBoard(board);
    await waitFor(() => expect(fake.results).toHaveLength(1));
    expect(board.add).toHaveBeenCalledTimes(1);
    expect(resultsById(fake.results, 'dup-1')).toHaveLength(1);

    disconnect();
  });

  it('drops a command that is already expired on arrival and runs the next one', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const now = 1_000;
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) =>
        Promise.resolve({ id: 'frame' in input.element ? input.element.frame : 'el' }),
      ),
    });
    const bridge = new BoardCommandBridge(fake.api, { now: () => now });
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'exp-arrival',
      expiresAt: 999,
      command: { method: 'add', input: { element: { frame: 'SECRET_EXPIRED' } } },
    });
    fake.push({
      requestId: 'fresh-after-exp',
      expiresAt: 1_001,
      command: { method: 'add', input: { element: { frame: 'OK' } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(resultsById(fake.results, 'exp-arrival')).toEqual([
      {
        requestId: 'exp-arrival',
        result: {
          ok: false,
          error: {
            code: 'timeout',
            message: 'Board command expired before it started and was not drawn.',
          },
        },
      },
    ]);
    expect(resultsById(fake.results, 'fresh-after-exp')).toEqual([
      {
        requestId: 'fresh-after-exp',
        result: { ok: true, data: { method: 'add', output: { id: 'OK' } } },
      },
    ]);
    expect(board.add).toHaveBeenCalledTimes(1);
    expect(board.add).toHaveBeenCalledWith({ element: { frame: 'OK' } });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('SECRET_EXPIRED');

    disconnect();
  });

  it('drops commands that expire while waiting for the board', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let now = 1_000;
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) =>
        Promise.resolve({ id: 'frame' in input.element ? input.element.frame : 'el' }),
      ),
    });
    const bridge = new BoardCommandBridge(fake.api, { now: () => now });
    const disconnect = bridge.connect();

    fake.push({
      requestId: 'wait-exp',
      expiresAt: 1_500,
      command: { method: 'add', input: { element: { frame: 'Expired' } } },
    });
    fake.push({
      requestId: 'wait-fresh',
      expiresAt: 2_500,
      command: { method: 'add', input: { element: { frame: 'Fresh' } } },
    });
    expect(fake.results).toHaveLength(0);

    // Clock crosses wait-exp's deadline before the board becomes ready.
    now = 2_000;
    bridge.setBoard(board);
    await waitFor(() => expect(fake.results).toHaveLength(2));

    expect(resultsById(fake.results, 'wait-exp')).toEqual([
      {
        requestId: 'wait-exp',
        result: {
          ok: false,
          error: {
            code: 'timeout',
            message: 'Board command expired before it started and was not drawn.',
          },
        },
      },
    ]);
    expect(resultsById(fake.results, 'wait-fresh')).toEqual([
      {
        requestId: 'wait-fresh',
        result: { ok: true, data: { method: 'add', output: { id: 'Fresh' } } },
      },
    ]);
    expect(board.add).toHaveBeenCalledTimes(1);
    expect(board.add).toHaveBeenCalledWith({ element: { frame: 'Fresh' } });

    disconnect();
  });

  it('drops commands that expire behind a slow command and keeps running later ones', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let now = 1_000;
    const slow = createDeferred<{ id: string }>();
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) => {
        const label = 'frame' in input.element ? input.element.frame : 'el';
        if (label === 'Slow') return slow.promise;
        return Promise.resolve({ id: label });
      }),
    });
    const bridge = new BoardCommandBridge(fake.api, { now: () => now });
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'slow-1',
      expiresAt: 1_500,
      command: { method: 'add', input: { element: { frame: 'Slow' } } },
    });
    fake.push({
      requestId: 'behind-exp',
      expiresAt: 2_000,
      command: { method: 'add', input: { element: { frame: 'BehindExpired' } } },
    });
    fake.push({
      requestId: 'behind-fresh',
      expiresAt: 3_000,
      command: { method: 'add', input: { element: { frame: 'BehindFresh' } } },
    });

    await waitFor(() => expect(board.add).toHaveBeenCalledTimes(1));
    // Slow command finishes after its own deadline and after behind-exp's deadline.
    now = 2_500;
    slow.resolve({ id: 'slow-done' });

    await waitFor(() => expect(fake.results).toHaveLength(3));
    expect(resultsById(fake.results, 'slow-1')).toEqual([
      {
        requestId: 'slow-1',
        result: { ok: true, data: { method: 'add', output: { id: 'slow-done' } } },
      },
    ]);
    expect(resultsById(fake.results, 'behind-exp')).toEqual([
      {
        requestId: 'behind-exp',
        result: {
          ok: false,
          error: {
            code: 'timeout',
            message: 'Board command expired before it started and was not drawn.',
          },
        },
      },
    ]);
    expect(resultsById(fake.results, 'behind-fresh')).toEqual([
      {
        requestId: 'behind-fresh',
        result: { ok: true, data: { method: 'add', output: { id: 'BehindFresh' } } },
      },
    ]);
    expect(board.add).toHaveBeenCalledTimes(2);

    disconnect();
  });

  it('treats now === expiresAt as expired and now < expiresAt as runnable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const now = 5_000;
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) =>
        Promise.resolve({ id: 'frame' in input.element ? input.element.frame : 'el' }),
      ),
    });
    const bridge = new BoardCommandBridge(fake.api, { now: () => now });
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'at-limit',
      expiresAt: 5_000,
      command: { method: 'add', input: { element: { frame: 'AtLimit' } } },
    });
    fake.push({
      requestId: 'before-limit',
      expiresAt: 5_001,
      command: { method: 'add', input: { element: { frame: 'BeforeLimit' } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(resultsById(fake.results, 'at-limit')).toEqual([
      {
        requestId: 'at-limit',
        result: {
          ok: false,
          error: {
            code: 'timeout',
            message: 'Board command expired before it started and was not drawn.',
          },
        },
      },
    ]);
    expect(resultsById(fake.results, 'before-limit')).toEqual([
      {
        requestId: 'before-limit',
        result: { ok: true, data: { method: 'add', output: { id: 'BeforeLimit' } } },
      },
    ]);
    expect(board.add).toHaveBeenCalledTimes(1);

    disconnect();
  });

  it('runs commands without expiresAt normally regardless of the clock', async () => {
    const nowSpy = vi.fn(() => Number.MAX_SAFE_INTEGER);
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({ add: vi.fn(() => Promise.resolve({ id: 'no-exp' })) });
    const bridge = new BoardCommandBridge(fake.api, { now: nowSpy });
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'no-expiry',
      command: { method: 'add', input: { element: { frame: 'NoExpiry' } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(1));
    expect(fake.results).toEqual([
      {
        requestId: 'no-expiry',
        result: { ok: true, data: { method: 'add', output: { id: 'no-exp' } } },
      },
    ]);
    expect(nowSpy).not.toHaveBeenCalled();

    disconnect();
  });

  it('sends the real result when a command started in time finishes after expiresAt', async () => {
    let now = 1_000;
    const deferredOk = createDeferred<{ id: string }>();
    const deferredErr = createDeferred<{ id: string }>();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) => {
        const label = 'frame' in input.element ? input.element.frame : 'el';
        return label === 'LateOk' ? deferredOk.promise : deferredErr.promise;
      }),
    });
    const bridge = new BoardCommandBridge(fake.api, { now: () => now });
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'late-ok',
      expiresAt: 1_500,
      command: { method: 'add', input: { element: { frame: 'LateOk' } } },
    });
    await waitFor(() => expect(board.add).toHaveBeenCalledTimes(1));
    now = 9_999;
    deferredOk.resolve({ id: 'finished-late' });

    await waitFor(() => expect(resultsById(fake.results, 'late-ok')).toHaveLength(1));
    expect(resultsById(fake.results, 'late-ok')).toEqual([
      {
        requestId: 'late-ok',
        result: { ok: true, data: { method: 'add', output: { id: 'finished-late' } } },
      },
    ]);

    now = 2_000;
    fake.push({
      requestId: 'late-err',
      expiresAt: 2_500,
      command: { method: 'add', input: { element: { frame: 'LateErr' } } },
    });
    await waitFor(() => expect(board.add).toHaveBeenCalledTimes(2));
    now = 10_000;
    deferredErr.reject(new BoardApiError('not_found', 'raw missing'));

    await waitFor(() => expect(resultsById(fake.results, 'late-err')).toHaveLength(1));
    const lateErr = resultsById(fake.results, 'late-err')[0];
    expect(lateErr?.result.ok).toBe(false);
    if (lateErr && !lateErr.result.ok) {
      expect(lateErr.result.error.code).toBe('not_found');
    }

    disconnect();
  });

  it('lists curve ids on unknown_curve without leaking input or exception text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const inputCurveSecret = 'SECRET_CURVE_INPUT_7741';
    const rawExceptionSecret = 'SECRET_CURVE_EXCEPTION_8822';
    const detailsSecret = 'SECRET_CURVE_DETAILS_9933';
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn(() =>
        Promise.reject(
          new BoardApiError('unknown_curve', rawExceptionSecret, {
            curve: inputCurveSecret,
            available: [detailsSecret],
          }),
        ),
      ),
    });
    const bridge = new BoardCommandBridge(fake.api);
    const disconnect = bridge.connect();
    bridge.setBoard(board);

    fake.push({
      requestId: 'uc-1',
      command: {
        method: 'add',
        input: {
          frameId: 'f1',
          element: { curve: inputCurveSecret, shift: { from: 0, to: 1 } },
        },
      },
    });

    await waitFor(() => expect(fake.results).toHaveLength(1));
    const entry = fake.results[0];
    expect(entry?.result.ok).toBe(false);
    if (entry && !entry.result.ok) {
      expect(entry.result.error.code).toBe('invalid_input');
      expect(entry.result.error.message.length).toBeLessThanOrEqual(1000);
      for (const curve of BUILTIN_CURVES) {
        expect(entry.result.error.message).toContain(curve.id);
      }
      expect(entry.result.error.message).not.toContain(inputCurveSecret);
      expect(entry.result.error.message).not.toContain(rawExceptionSecret);
      expect(entry.result.error.message).not.toContain(detailsSecret);
    }

    const serializedConsole = JSON.stringify(errorSpy.mock.calls);
    expect(serializedConsole).not.toContain(inputCurveSecret);
    expect(serializedConsole).not.toContain(rawExceptionSecret);
    expect(serializedConsole).not.toContain(detailsSecret);

    disconnect();
  });

  it('truncates long curve id lists at a whole id within the 1000-character contract limit', () => {
    const longIds = Array.from(
      { length: 80 },
      (_, index) => `curve-entry-${String(index).padStart(3, '0')}`,
    );
    const message = formatUnknownCurveMessage(longIds);

    expect(message.length).toBeLessThanOrEqual(1000);
    const prefix =
      'Board error (unknown_curve): curve id is not in the catalogue. Available curves: ';
    expect(message.startsWith(prefix)).toBe(true);

    const suffixMatch = /, and (\d+) more\.$/.exec(message);
    expect(suffixMatch).not.toBeNull();
    const omittedCount = Number(suffixMatch?.[1]);
    expect(omittedCount).toBeGreaterThan(0);
    expect(omittedCount).toBeLessThan(longIds.length);

    const listEnd = message.length - (suffixMatch?.[0].length ?? 0);
    const listPart = message.slice(prefix.length, listEnd);
    const includedIds = listPart.split(', ');
    expect(includedIds).toEqual(longIds.slice(0, longIds.length - omittedCount));

    // When even the first id does not fit, no partial id is emitted.
    const hugeOnly = formatUnknownCurveMessage(['x'.repeat(1000), 'y'.repeat(1000)]);
    expect(hugeOnly.length).toBeLessThanOrEqual(1000);
    expect(hugeOnly).toContain('2 available curves not shown');
    expect(hugeOnly).not.toContain('xxxx');
  });
});

describe('useBoardBridge', () => {
  function FakeBoard({
    handle,
    onReady,
  }: {
    handle: BoardHandle;
    onReady: (handle: BoardHandle) => void;
  }) {
    const calledRef = useRef(false);
    useEffect(() => {
      // Mirrors Board.tsx: onReady fires once per instance, even under StrictMode double effects.
      if (calledRef.current) return;
      calledRef.current = true;
      onReady(handle);
    }, [handle, onReady]);
    return null;
  }

  function Harness({ api, handle }: { api?: TutorApi; handle: BoardHandle }) {
    const onReady = useBoardBridge(api);
    return <FakeBoard handle={handle} onReady={onReady} />;
  }

  it('survives StrictMode double mount with one result per requestId', async () => {
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({
      add: vi.fn((input: AddElementInput) =>
        Promise.resolve({ id: 'frame' in input.element ? input.element.frame : 'el' }),
      ),
    });
    const handle = { api: board } as unknown as BoardHandle;

    const view = render(
      <StrictMode>
        <Harness api={fake.api} handle={handle} />
      </StrictMode>,
    );

    expect(fake.listeners.size).toBe(1);

    fake.push({
      requestId: 'sm-1',
      command: { method: 'add', input: { element: { frame: 'F1' } } },
    });
    fake.push({
      requestId: 'sm-2',
      command: { method: 'add', input: { element: { frame: 'F2' } } },
    });

    await waitFor(() => expect(fake.results).toHaveLength(2));
    expect(board.add).toHaveBeenCalledTimes(2);
    expect(resultsById(fake.results, 'sm-1')).toHaveLength(1);
    expect(resultsById(fake.results, 'sm-2')).toHaveLength(1);

    view.unmount();
    expect(fake.listeners.size).toBe(0);
  });

  it('queues commands arriving before delayed onReady under StrictMode', async () => {
    const fake = createFakeTutorApi();
    const board = createFakeBoardApi({ add: vi.fn(() => Promise.resolve({ id: 'late-1' })) });
    const handle = { api: board } as unknown as BoardHandle;
    let triggerReady: ((h: BoardHandle) => void) | undefined;

    function DelayedHarness() {
      const onReady = useBoardBridge(fake.api);
      triggerReady = onReady;
      return null;
    }

    const view = render(
      <StrictMode>
        <DelayedHarness />
      </StrictMode>,
    );

    expect(fake.listeners.size).toBe(1);
    fake.push({
      requestId: 'pre-1',
      command: { method: 'add', input: { element: { frame: 'Pre' } } },
    });
    expect(fake.results).toHaveLength(0);

    triggerReady?.(handle);
    await waitFor(() => expect(fake.results).toHaveLength(1));
    expect(fake.results).toEqual([
      {
        requestId: 'pre-1',
        result: { ok: true, data: { method: 'add', output: { id: 'late-1' } } },
      },
    ]);

    view.unmount();
    expect(fake.listeners.size).toBe(0);
  });

  it('does nothing and renders cleanly when window.tutor is absent', () => {
    const board = createFakeBoardApi();
    const handle = { api: board } as unknown as BoardHandle;

    const view = render(<Harness handle={handle} />);
    expect(board.add).not.toHaveBeenCalled();
    view.unmount();
  });
});
