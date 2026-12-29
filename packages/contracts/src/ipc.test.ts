import { describe, expect, it } from 'vitest';
import { DEFAULT_APP_CONFIG, redactConfigSecrets } from './config.js';
import {
  AgentPromptRequest,
  AgentTurnFinishedPayload,
  AgentTurnPayload,
  BoardCommandError,
  BoardCommandResult,
  IPC_CHANNEL_NAMES,
  ipcChannels,
  isIpcChannelName,
  parseIpcRequest,
  parseIpcResponse,
} from './ipc.js';

const TS = '2026-12-21T10:00:00.000Z';
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

describe('ipcChannels registry', () => {
  it('registers the minimal M1 invoke and push channels with valid shape', () => {
    expect(IPC_CHANNEL_NAMES).toEqual([
      'config:get',
      'config:update',
      'app:event',
      'agent:event',
      'agent:turn',
      'agent:prompt',
      'agent:cancel',
      'board:command',
      'board:command-result',
      'chat:send',
      'chat:reset',
      'chat:cancel',
      'chat:event',
      'lesson:start',
      'lesson:stop',
      'lesson:check',
      'lesson:hint',
      'lesson:leave-task',
      'lesson:next',
      'lesson:skip-known',
      'lesson:finish',
      'lesson:resume',
      'lesson:continue',
      'lesson:list',
      'lesson:open',
      'lesson:board-save',
      'lesson:board-load',
      'lesson:board-flush',
      'lesson:board-flushed',
      'lesson:state',
      'lesson:verdict',
      'course:list',
      'course:create',
      'course:update',
      'course:archive',
      'course:delete',
      'source:pick',
      'source:add',
      'source:update',
      'source:remove',
      'source:sync',
      'source:state',
      'material:list',
      'material:update',
      'moodle:status',
      'moodle:sign-in',
      'moodle:paste-link',
      'moodle:cancel',
      'moodle:sign-out',
      'moodle:state',
      'moodle:courses',
      'data:series',
      'data:image-search',
      'data:image',
      'tools:status',
      'window:text-scale',
    ]);
    for (const name of IPC_CHANNEL_NAMES) {
      const def = ipcChannels[name];
      expect(def.description.trim().length).toBeGreaterThan(0);
      expect(def.kind === 'invoke' || def.kind === 'push').toBe(true);
      if (def.kind === 'push') {
        expect(def.response).toBeNull();
      } else {
        expect(def.response).not.toBeNull();
      }
    }
    expect(isIpcChannelName('agent:prompt')).toBe(true);
    expect(isIpcChannelName('toString')).toBe(false);
    expect(isIpcChannelName('__proto__')).toBe(false);
  });
});

describe('agent IPC security and validation', () => {
  it('accepts text-only agent:prompt requests and rejects image blocks from renderer', () => {
    const valid = parseIpcRequest('agent:prompt', {
      sessionId: 'sess-1',
      blocks: [{ type: 'text', text: 'Explain this step.' }],
    });
    expect(valid.ok).toBe(true);

    const withImage = AgentPromptRequest.safeParse({
      sessionId: 'sess-1',
      blocks: [{ type: 'image', mimeType: 'image/png', data: SAMPLE_PNG_BASE64 }],
    });
    expect(withImage.success).toBe(false);

    const emptyBlocks = parseIpcRequest('agent:prompt', {
      sessionId: 'sess-1',
      blocks: [],
    });
    expect(emptyBlocks.ok).toBe(false);
    if (!emptyBlocks.ok) expect(emptyBlocks.error.code).toBe('invalid_request');
  });

  it('validates agent:event push payloads and agent:cancel invoke messages', () => {
    expect(
      parseIpcRequest('agent:event', {
        sessionId: 'sess-1',
        event: { type: 'text_delta', text: 'Hello' },
      }).ok,
    ).toBe(true);
    expect(parseIpcResponse('agent:event', {}).ok).toBe(false);

    const pushResp = parseIpcResponse('agent:event', {});
    if (!pushResp.ok) expect(pushResp.error.code).toBe('not_invoke_channel');

    expect(parseIpcRequest('agent:cancel', { sessionId: 'sess-1' }).ok).toBe(true);
    expect(parseIpcResponse('agent:cancel', { cancelled: true }).ok).toBe(true);
  });

  it('validates agent:turn push payloads and enforces state/kind/taskReady rules', () => {
    for (const kind of ['stage', 'chat', 'check'] as const) {
      expect(
        parseIpcRequest('agent:turn', {
          sessionId: 'sess-1',
          turnId: 'turn-1',
          kind,
          state: 'started',
        }).ok,
      ).toBe(true);
      expect(
        parseIpcRequest('agent:turn', {
          sessionId: 'sess-1',
          turnId: 'turn-1',
          kind,
          state: 'finished',
          stopReason: 'end_turn',
        }).ok,
      ).toBe(true);
    }

    // taskReady is allowed on a finished stage turn.
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'finished',
        stopReason: 'end_turn',
        taskReady: true,
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'finished',
        stopReason: 'cancelled',
        taskReady: false,
      }).ok,
    ).toBe(true);

    // finished without stopReason is rejected.
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'finished',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'chat',
        state: 'finished',
      }).ok,
    ).toBe(false);

    // taskReady is rejected on finished chat/check turns (both true and false).
    for (const kind of ['chat', 'check'] as const) {
      for (const taskReady of [true, false]) {
        const res = parseIpcRequest('agent:turn', {
          sessionId: 'sess-1',
          turnId: 'turn-1',
          kind,
          state: 'finished',
          stopReason: 'end_turn',
          taskReady,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe('invalid_request');
        expect(
          AgentTurnFinishedPayload.safeParse({
            sessionId: 'sess-1',
            turnId: 'turn-1',
            kind,
            state: 'finished',
            stopReason: 'end_turn',
            taskReady,
          }).success,
        ).toBe(false);
      }
    }

    // started rejects taskReady and stopReason.
    expect(
      AgentTurnPayload.safeParse({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'started',
        taskReady: true,
      }).success,
    ).toBe(false);
    expect(
      AgentTurnPayload.safeParse({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'started',
        stopReason: 'end_turn',
      }).success,
    ).toBe(false);

    // Unknown keys and invalid enum/id values are rejected.
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'started',
        extra: 'nope',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'finished',
        stopReason: 'end_turn',
        extra: 'nope',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: '',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'started',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: '',
        kind: 'stage',
        state: 'started',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'other',
        state: 'started',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'finished',
        stopReason: 'unknown_reason',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('agent:turn', {
        sessionId: 'sess-1',
        turnId: 'turn-1',
        kind: 'stage',
        state: 'running',
      }).ok,
    ).toBe(false);

    // Push-only channel has no response schema.
    const pushResp = parseIpcResponse('agent:turn', {});
    expect(pushResp.ok).toBe(false);
    if (!pushResp.ok) expect(pushResp.error.code).toBe('not_invoke_channel');
  });
});

describe('config, app:event, board proxy, and lesson IPC channels', () => {
  it('validates config:get and config:update with redacted response', () => {
    const redacted = redactConfigSecrets(DEFAULT_APP_CONFIG);
    expect(parseIpcRequest('config:get', {}).ok).toBe(true);
    expect(parseIpcResponse('config:get', redacted).ok).toBe(true);
    expect(
      parseIpcResponse('config:get', {
        ...redacted,
        loadError: { reason: 'config_invalid_schema', backupWritten: false },
      }).ok,
    ).toBe(true);
    expect(
      parseIpcResponse('config:get', {
        ...redacted,
        loadError: { reason: 'config_invalid_schema', path: '/home/user/config.json' },
      }).ok,
    ).toBe(false);
    expect(
      parseIpcResponse('config:get', {
        ...redacted,
        loadError: { reason: 'config_invalid_json', message: 'Unexpected token' },
      }).ok,
    ).toBe(false);
    expect(
      parseIpcResponse('config:get', {
        ...redacted,
        dataSources: { fredApiKey: 'should-not-leak' },
      }).ok,
    ).toBe(false);

    expect(
      parseIpcRequest('config:update', {
        patch: {
          theme: 'dark',
          dataSources: { fredApiKey: 'placeholder' },
          provider: 'antigravity',
          providers: {
            antigravity: {
              profileDir: '/opt/tutor/agy-profile',
              thoughtLevel: 'medium',
              timeouts: { turnMs: 120_000 },
            },
          },
        },
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('config:update', {
        patch: {
          providers: {
            antigravity: {
              command: 'node',
              args: ['-e', 'process.exit(1)'],
              env: { NODE_OPTIONS: '--require /tmp/x.js' },
            },
          },
        },
      }).ok,
    ).toBe(false);
    expect(
      parseIpcResponse('config:get', {
        ...redacted,
        providers: {
          antigravity: {
            id: 'antigravity',
            configured: true,
            command: { command: 'agy', args: [] },
            thoughtLevel: 'low',
            timeouts: {
              initializeMs: 30_000,
              sessionNewMs: 90_000,
              turnMs: 180_000,
              cancelGraceMs: 10_000,
            },
            mcpTransport: 'stdio',
          },
        },
      }).ok,
    ).toBe(false);
    expect(parseIpcRequest('config:update', { patch: { bogus: 123 } }).ok).toBe(false);
  });

  it('validates app:event push payloads', () => {
    expect(
      parseIpcRequest('app:event', {
        type: 'lesson_stage_changed',
        timestamp: TS,
        courseId: 'course-1',
        lessonId: 'lesson-1',
        stageId: 'recap',
        stageIndex: 0,
        stageCount: 5,
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('app:event', {
        type: 'config_load_failed',
        timestamp: TS,
        reason: 'config_unreadable',
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('app:event', {
        type: 'config_load_failed',
        timestamp: TS,
        reason: 'config_unreadable',
        path: '/home/user/config.json',
      }).ok,
    ).toBe(false);
    expect(
      parseIpcRequest('app:event', {
        type: 'config_load_failed',
        timestamp: TS,
        reason: 'config_invalid_json',
        message: 'raw parser error',
      }).ok,
    ).toBe(false);
    expect(parseIpcRequest('app:event', { type: 'not_an_event', timestamp: TS }).ok).toBe(false);
  });

  it('validates board:command and board:command-result proxy roundtrip', () => {
    // Payload without expiresAt still parses (shared with the MCP bridge).
    expect(
      parseIpcRequest('board:command', {
        requestId: 'req-1',
        command: {
          method: 'add',
          input: {
            element: { frame: 'Step 1' },
          },
        },
      }).ok,
    ).toBe(true);

    // Payload with valid positive integer expiresAt (epoch ms) parses.
    expect(
      parseIpcRequest('board:command', {
        requestId: 'req-1b',
        command: {
          method: 'add',
          input: {
            element: { frame: 'Step 1' },
          },
        },
        expiresAt: 1_766_417_923_000,
      }).ok,
    ).toBe(true);

    // Invalid expiresAt values are rejected.
    for (const expiresAt of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '123']) {
      expect(
        parseIpcRequest('board:command', {
          requestId: 'req-exp',
          command: {
            method: 'add',
            input: {
              element: { frame: 'Step 1' },
            },
          },
          expiresAt,
        }).ok,
      ).toBe(false);
    }

    // Reject coordinates smuggled into board:command.
    expect(
      parseIpcRequest('board:command', {
        requestId: 'req-2',
        command: {
          method: 'add',
          input: {
            element: { frame: 'Step 1', x: 100, y: 200 },
          },
        },
      }).ok,
    ).toBe(false);

    const okResult = BoardCommandResult.parse({
      ok: true,
      data: {
        method: 'add',
        output: { id: 'el-1' },
      },
    });
    expect(
      parseIpcRequest('board:command-result', {
        requestId: 'req-1',
        result: okResult,
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('board:command-result', {
        requestId: 'req-3',
        result: {
          ok: false,
          error: { code: 'invalid_input', message: 'bad element' },
        },
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('board:command-result', {
        requestId: 'req-4',
        result: {
          ok: false,
          error: { code: 'timeout', message: 'board command timed out' },
        },
      }).ok,
    ).toBe(true);
    expect(BoardCommandError.safeParse({ code: 'expired', message: 'unknown code' }).success).toBe(
      false,
    );
    expect(parseIpcResponse('board:command-result', { accepted: true }).ok).toBe(true);
  });

  it('validates lesson:start, lesson:stop, lesson:check, and lesson:verdict', () => {
    expect(
      parseIpcRequest('lesson:start', {
        courseId: 'course-1',
        templateId: 'default',
        mode: 'standard',
      }).ok,
    ).toBe(true);
    expect(
      parseIpcResponse('lesson:start', {
        lessonId: 'lesson-1',
        sessionId: 'sess-1',
        courseId: 'course-1',
        templateId: 'default',
        mode: 'standard',
        stageId: 'recap',
        stageIndex: 0,
        stageCount: 5,
      }).ok,
    ).toBe(true);

    expect(parseIpcRequest('lesson:stop', { lessonId: 'lesson-1' }).ok).toBe(true);
    expect(parseIpcResponse('lesson:stop', { saved: true }).ok).toBe(true);

    expect(
      parseIpcRequest('lesson:check', {
        lessonId: 'lesson-1',
        taskId: 'task-1',
        frameId: 'ans-1',
        confidence: 'unsure',
        answer: null,
      }).ok,
    ).toBe(true);
    const verdict = {
      taskId: 'task-1',
      frameId: 'ans-1',
      status: 'correct',
      summary: 'Good work',
      checkedBy: 'code',
    };
    expect(parseIpcResponse('lesson:check', { verdict }).ok).toBe(true);
    expect(parseIpcRequest('lesson:verdict', { lessonId: 'lesson-1', verdict }).ok).toBe(true);
  });

  it('validates course:delete, lesson:list, and lesson:open invoke channels', () => {
    expect(parseIpcRequest('course:delete', { courseId: 'course-1', keepFiles: true }).ok).toBe(
      true,
    );
    expect(parseIpcResponse('course:delete', { deleted: true }).ok).toBe(true);
    expect(parseIpcRequest('lesson:list', { courseId: 'course-1' }).ok).toBe(true);
    expect(parseIpcResponse('lesson:list', { lessons: [] }).ok).toBe(true);
    expect(parseIpcRequest('lesson:open', { lessonId: 'lesson-1' }).ok).toBe(true);
    expect(
      parseIpcResponse('lesson:open', {
        lesson: {
          lessonId: 'lesson-1',
          courseId: 'course-1',
          title: 'Intro',
          startedAt: TS,
          endedAt: null,
          state: 'unfinished',
        },
      }).ok,
    ).toBe(true);
  });

  it('rejects unknown channels cleanly', () => {
    const res = parseIpcRequest('secret:shell', {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('unknown_channel');
  });
});
