// Unit tests for `createPendingHostToolBridge` and host refusal validation helpers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HostToolBridgeError,
  MAX_HOST_TOOL_ERROR_MESSAGE_CHARS,
  createPendingHostToolBridge,
  isValidHostToolErrorCode,
  parseHostToolError,
  type HostToolPushPayload,
  type HostToolRequest,
} from '../src/host-tools.js';

const SET_TASK: HostToolRequest = {
  toolName: 'lesson_set_micro_task',
  input: {
    task: {
      id: 'task-1',
      conceptId: 'concept-a',
      prompt: 'Compute equilibrium price.',
      check: 'number',
      tolerance: 0.5,
      expectedAnswer: { check: 'number', value: 918273 },
      hints: [{ level: 'hint', text: 'HINT-host-bridge-secret' }],
    },
  },
};

const SUBMIT_VERDICT: HostToolRequest = {
  toolName: 'submit_verdict',
  input: {
    taskId: 'task-1',
    frameId: 'answer-1',
    status: 'partial',
    summary: 'Direction is right; explain why.',
  },
};

function seqIds(prefix = 'host'): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('host tool error validation', () => {
  it('accepts open short snake_case refusal codes and rejects malformed ones', () => {
    for (const code of [
      'no_active_check',
      'verdict_mismatch',
      'verdict_already_submitted',
      'task_frame_mismatch',
      'no_active_turn',
      'timeout',
      'internal',
      'a',
      'code_2',
    ]) {
      expect(isValidHostToolErrorCode(code), code).toBe(true);
    }

    for (const bad of [
      '',
      'UPPERCASE',
      'no-hyphens',
      'has space',
      '1_leading_digit',
      '_leading_underscore',
      'trailing_',
      'double__underscore',
      'bad]\n[inject',
      'a'.repeat(65),
      123,
      null,
    ]) {
      expect(isValidHostToolErrorCode(bad), String(bad)).toBe(false);
    }
  });

  it('validates refusal shape and bounds message length', () => {
    expect(
      parseHostToolError({ code: 'no_active_check', message: '  No active check.  ' }),
    ).toEqual({ code: 'no_active_check', message: 'No active check.' });
    expect(
      parseHostToolError({
        code: 'no_active_check',
        message: 'x'.repeat(MAX_HOST_TOOL_ERROR_MESSAGE_CHARS),
      }),
    ).toEqual({
      code: 'no_active_check',
      message: 'x'.repeat(MAX_HOST_TOOL_ERROR_MESSAGE_CHARS),
    });

    expect(parseHostToolError({ code: 'no_active_check', message: '   ' })).toBeNull();
    expect(
      parseHostToolError({
        code: 'no_active_check',
        message: 'x'.repeat(MAX_HOST_TOOL_ERROR_MESSAGE_CHARS + 1),
      }),
    ).toBeNull();
    expect(parseHostToolError({ code: 'BAD_CODE', message: 'msg' })).toBeNull();
    expect(parseHostToolError({ code: 'no_active_check', message: 'msg', extra: 1 })).toBeNull();
    expect(parseHostToolError({ code: 'no_active_check' })).toBeNull();
    expect(parseHostToolError(null)).toBeNull();
  });
});

describe('createPendingHostToolBridge', () => {
  it('correlates concurrent host tool calls out of order and resolves each once', async () => {
    const sent: HostToolPushPayload[] = [];
    const bridge = createPendingHostToolBridge({
      transport: {
        send(payload) {
          sent.push(payload);
        },
      },
      createRequestId: seqIds(),
    });

    const first = bridge.request(SET_TASK);
    const second = bridge.request(SUBMIT_VERDICT);

    expect(sent.map((p) => [p.requestId, p.request.toolName])).toEqual([
      ['host-1', 'lesson_set_micro_task'],
      ['host-2', 'submit_verdict'],
    ]);
    expect(bridge.pendingCount()).toBe(2);

    expect(
      bridge.resolve({
        requestId: 'host-2',
        result: {
          ok: true,
          output: { accepted: true, taskId: 'task-1', status: 'partial', recordedEvidence: true },
        },
      }),
    ).toEqual({ accepted: true });

    expect(
      bridge.resolve({
        requestId: 'host-1',
        result: { ok: true, output: { taskId: 'task-1', check: 'number' } },
      }),
    ).toEqual({ accepted: true });

    expect(bridge.pendingCount()).toBe(0);
    await expect(first).resolves.toEqual({
      ok: true,
      output: { taskId: 'task-1', check: 'number' },
    });
    await expect(second).resolves.toEqual({
      ok: true,
      output: { accepted: true, taskId: 'task-1', status: 'partial', recordedEvidence: true },
    });
  });

  it('ignores unknown, duplicate, and malformed payloads without consuming pending entries', async () => {
    const bridge = createPendingHostToolBridge({
      transport: { send() {} },
      createRequestId: seqIds(),
    });

    expect(
      bridge.resolve({
        requestId: 'unknown-1',
        result: { ok: true, output: { taskId: 'task-1', check: 'number' } },
      }),
    ).toEqual({ accepted: false });

    const promise = bridge.request(SET_TASK);

    for (const bad of [
      { requestId: 'host-1', result: { ok: true } },
      { requestId: 'host-1', result: { ok: true, output: {}, extra: true } },
      { requestId: 'host-1', result: { ok: false, error: { code: 'BAD', message: 'nope' } } },
      { requestId: 'host-1', result: { ok: false, error: { code: 'timeout', message: '' } } },
      {
        requestId: 'host-1',
        result: { ok: true, output: { taskId: 'task-1', check: 'number' } },
        extra: true,
      },
    ]) {
      expect(bridge.resolve(bad)).toEqual({ accepted: false });
    }
    expect(bridge.pendingCount()).toBe(1);

    expect(
      bridge.resolve({
        requestId: 'host-1',
        result: { ok: true, output: { taskId: 'task-1', check: 'number' } },
      }),
    ).toEqual({ accepted: true });
    expect(
      bridge.resolve({
        requestId: 'host-1',
        result: { ok: true, output: { taskId: 'task-1', check: 'choice' } },
      }),
    ).toEqual({ accepted: false });

    await expect(promise).resolves.toEqual({
      ok: true,
      output: { taskId: 'task-1', check: 'number' },
    });
  });

  it('times out pending calls and ignores late results', async () => {
    vi.useFakeTimers();
    const bridge = createPendingHostToolBridge({
      transport: { send() {} },
      timeoutMs: 200,
      createRequestId: seqIds(),
    });

    const promise = bridge.request(SUBMIT_VERDICT);
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'HostToolBridgeError',
      code: 'bridge_timeout',
      requestId: 'host-1',
    });

    await vi.advanceTimersByTimeAsync(200);
    await assertion;
    expect(bridge.pendingCount()).toBe(0);

    expect(
      bridge.resolve({
        requestId: 'host-1',
        result: {
          ok: true,
          output: { accepted: true, taskId: 'task-1', status: 'partial', recordedEvidence: true },
        },
      }),
    ).toEqual({ accepted: false });
  });

  it('supports synchronous re-entrant resolution inside transport.send', async () => {
    const bridge = createPendingHostToolBridge({
      transport: {
        send(payload) {
          bridge.resolve({
            requestId: payload.requestId,
            result: { ok: true, output: { taskId: 'task-1', check: 'number' } },
          });
        },
      },
      createRequestId: seqIds(),
    });

    await expect(bridge.request(SET_TASK)).resolves.toEqual({
      ok: true,
      output: { taskId: 'task-1', check: 'number' },
    });
    expect(bridge.pendingCount()).toBe(0);
  });

  it('rejects without echoing exception messages when transport.send throws or rejects', async () => {
    const SECRET = 'SECRET-send-payload-4411';
    const syncFail = createPendingHostToolBridge({
      transport: {
        send() {
          throw new Error(SECRET);
        },
      },
      createRequestId: seqIds(),
    });
    const syncErr = await syncFail.request(SET_TASK).then(
      () => {
        throw new Error('expected syncFail.request to reject');
      },
      (err: unknown) => err,
    );
    expect(syncErr).toBeInstanceOf(HostToolBridgeError);
    expect((syncErr as HostToolBridgeError).code).toBe('bridge_error');
    expect((syncErr as HostToolBridgeError).message).not.toContain(SECRET);
    expect(syncFail.pendingCount()).toBe(0);

    const asyncFail = createPendingHostToolBridge({
      transport: {
        send() {
          return Promise.reject(new Error(SECRET));
        },
      },
      createRequestId: seqIds(),
    });
    const asyncErr = await asyncFail.request(SUBMIT_VERDICT).then(
      () => {
        throw new Error('expected asyncFail.request to reject');
      },
      (err: unknown) => err,
    );
    expect(asyncErr).toBeInstanceOf(HostToolBridgeError);
    expect((asyncErr as HostToolBridgeError).code).toBe('bridge_error');
    expect((asyncErr as HostToolBridgeError).message).not.toContain(SECRET);
    expect(asyncFail.pendingCount()).toBe(0);
  });

  it('rejects pending and future requests after dispose', async () => {
    const bridge = createPendingHostToolBridge({
      transport: { send() {} },
      createRequestId: seqIds(),
    });

    const pending = bridge.request(SET_TASK);
    bridge.dispose();

    await expect(pending).rejects.toMatchObject({
      name: 'HostToolBridgeError',
      code: 'bridge_disposed',
    });
    await expect(bridge.request(SUBMIT_VERDICT)).rejects.toMatchObject({
      name: 'HostToolBridgeError',
      code: 'bridge_disposed',
    });
    expect(bridge.pendingCount()).toBe(0);
  });

  it('rejects invalid outgoing requests without calling transport or echoing secrets', async () => {
    const send = vi.fn();
    const bridge = createPendingHostToolBridge({
      transport: { send },
      createRequestId: seqIds(),
    });

    const err = await bridge
      .request({
        toolName: 'lesson_set_micro_task',
        input: {
          task: {
            id: 'task-bad',
            conceptId: 'concept-a',
            prompt: 'Bad task.',
            check: 'freehand',
            rubric: 'RUBRIC-secret-7712',
            // @ts-expect-error testing runtime rejection of invalid outgoing input
            expectedAnswer: { check: 'number', value: 551122 },
          },
        },
      })
      .then(
        () => {
          throw new Error('expected invalid request to reject');
        },
        (e: unknown) => e,
      );

    expect(err).toBeInstanceOf(HostToolBridgeError);
    expect((err as HostToolBridgeError).code).toBe('bridge_error');
    expect((err as HostToolBridgeError).message).not.toContain('551122');
    expect((err as HostToolBridgeError).message).not.toContain('RUBRIC-secret-7712');
    expect(send).not.toHaveBeenCalled();
  });

  it('validates timeoutMs option', () => {
    expect(() =>
      createPendingHostToolBridge({
        transport: { send() {} },
        timeoutMs: 0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createPendingHostToolBridge({
        transport: { send() {} },
        timeoutMs: Number.NaN,
      }),
    ).toThrow(RangeError);
  });
});
