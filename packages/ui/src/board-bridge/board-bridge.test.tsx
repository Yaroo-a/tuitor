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
  return {
    BoardApiError: MockBoardApiError,
    isBoardApiError: (error: unknown): error is MockBoardApiError =>
      error instanceof MockBoardApiError,
  };
});

import { BoardApiError, type BoardApiErrorCode, type BoardHandle } from '@tutor/board';
import type { TutorApi } from '../theme/bridge';
import { BoardCommandBridge, MAX_PENDING_BOARD_COMMANDS } from './board-bridge';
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
