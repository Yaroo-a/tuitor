// Desktop leak boundary test (SHELL-06, ADR 0014).
//
// Proves that micro-task secrets (expected numeric answer, 25% of it, choice option id, hint
// sentence, rubric sentence) never reach pushed IPC payloads (`agent:event`, `agent:turn`,
// `app:event`, `lesson:verdict`, `board:command`), `lesson:start` / `lesson:check` / `lesson:stop`
// answers, the file logger, stderr, or MCP tool results.
//
// Cross-platform: uses `BoardIpcServer`'s native local socket (Unix domain socket on POSIX, named
// pipe on Windows), `node:path`/`node:os` temp paths, and CRLF-safe assertions. No Electron window,
// no real agents, and no timing-sensitive assertions.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_APP_CONFIG,
  maxModelTolerance,
  type AgentEventPayload,
  type AgentProvider,
  type AgentSession,
  type AgentSessionEvent,
  type AgentTurnPayload,
  type AppEvent,
  type BoardCommandOutput,
  type BoardCommandPushPayload,
  type BoardCommandResult,
  type IpcRequest,
  type IpcResponse,
  type PromptContentBlock,
  type PromptResult,
  type SessionEventListener,
} from '@tutor/contracts';
import { DEFAULT_PROMPTS_DIR, DEFAULT_TEMPLATES_DIR } from '@tutor/lesson';
import { createToolDispatcher, type StartStdioServerOptions } from '@tutor/mcp-server';
import type * as McpServerModule from '@tutor/mcp-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardCommandBroker } from './board-command-broker.js';
import { BOARD_IPC_ADDRESS_ENV, BOARD_IPC_TOKEN_ENV } from './board-ipc-protocol.js';
import { BoardIpcServer, createBrokerCommandHandler } from './board-ipc-server.js';
import { ConfigStore } from './config-store.js';
import { EventBus } from './event-bus.js';
import { createAppHandlers, lessonHostDeps } from './handlers.js';
import {
  IpcError,
  registerIpcHandlers,
  sendPush,
  type IpcMainLike,
  type PushTarget,
} from './ipc.js';
import { LessonHost } from './lesson-host.js';
import { FileLogger } from './logger.js';
import { connectHostBoardBridge, startMcpHost, type HostBoardBridgeHandle } from './mcp/host.js';
import {
  createAgentEventPusher,
  createAgentTurnPusher,
  sanitizeAgentEventPayload,
  ServiceHost,
} from './service-host.js';

import { unwiredChannels } from './test-support.js';

const { capturedStdioOptions } = vi.hoisted(() => ({
  capturedStdioOptions: [] as StartStdioServerOptions[],
}));

vi.mock('@tutor/mcp-server', async (importOriginal) => {
  const actual = await importOriginal<typeof McpServerModule>();
  return {
    ...actual,
    startStdioServer: vi.fn((options: StartStdioServerOptions) => {
      capturedStdioOptions.push(options);
    }),
  };
});

// Distinctive secrets used across every scenario below.
const SECRET_NUMBER = 73.1945;
const SECRET_TOLERANCE_CAP = maxModelTolerance(SECRET_NUMBER); // 25% of 73.1945 = 18.298625
const SECRET_OPTION_ID = 'secret-opt-7f3';
const HINT_SECRET = 'Hint boundary secret 7f3: shift the demand curve left.';
const RUBRIC_SECRET = 'Rubric boundary secret 7f3: student must explain the price effect.';

const WHY_NOT_SECRET = 'Why-not boundary secret 7f3: the sign is lost.';

const FORBIDDEN_SUBSTRINGS = [
  String(SECRET_NUMBER),
  String(SECRET_TOLERANCE_CAP),
  SECRET_OPTION_ID,
  HINT_SECRET,
  RUBRIC_SECRET,
  WHY_NOT_SECRET,
] as const;

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';

const LEAKY_TEXT = FORBIDDEN_SUBSTRINGS.join(' | ');

const SECRET_INPUT_DUMP = {
  lessonId: 'lesson-1',
  task: {
    id: 'task-num-1',
    conceptId: 'supply-demand',
    prompt: 'Compute equilibrium price.',
    check: 'number',
    expectedAnswer: { check: 'number', value: SECRET_NUMBER },
    optionId: SECRET_OPTION_ID,
    hints: [{ level: 'hint', text: HINT_SECRET }],
    rubric: RUBRIC_SECRET,
  },
};

function expectNoLeak(label: string, value: unknown): void {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of FORBIDDEN_SUBSTRINGS) {
    expect(serialized, `${label} leaked "${secret}"`).not.toContain(secret);
  }
}

class FakeSession implements AgentSession {
  readonly providerId = 'antigravity' as const;
  capabilities = {} as AgentSession['capabilities'];
  readonly listeners = new Set<SessionEventListener>();
  constructor(readonly sessionId: string) {}
  prompt = vi.fn((_blocks: readonly PromptContentBlock[]): Promise<PromptResult> =>
    Promise.resolve({ stopReason: 'end_turn' }),
  );
  cancel = vi.fn(() => Promise.resolve());
  kill = vi.fn(() => Promise.resolve());
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(event: AgentSessionEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

interface CaptureEnv {
  tempDir: string;
  logsDir: string;
  logger: FileLogger;
  stderrText: () => string;
  readAllLogs: () => string;
  restoreStderr: () => void;
}

function createCaptureEnv(): CaptureEnv {
  const tempDir = mkdtempSync(join(tmpdir(), 'tutor-leak-'));
  const logsDir = join(tempDir, 'logs');
  const stderrChunks: string[] = [];
  const stderrSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: Uint8Array | string) => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
  const logger = new FileLogger({ dir: logsDir });

  return {
    tempDir,
    logsDir,
    logger,
    stderrText: () => stderrChunks.join(''),
    readAllLogs: () => {
      if (!existsSync(logsDir)) return '';
      return readdirSync(logsDir)
        .sort()
        .map((file) => readFileSync(join(logsDir, file), 'utf8'))
        .join('\n');
    },
    restoreStderr: () => {
      stderrSpy.mockRestore();
    },
  };
}

function makeFakeIpcMain(): IpcMainLike & {
  call: (channel: string, raw: unknown) => Promise<unknown>;
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    removeHandler: (channel) => {
      handlers.delete(channel);
    },
    call: (channel, raw) => {
      const listener = handlers.get(channel);
      if (!listener) return Promise.reject(new Error(`no handler for ${channel}`));
      return Promise.resolve(listener({ trusted: true }, raw));
    },
  };
}

function makeConfigStore(tempDir: string): ConfigStore {
  const file = join(tempDir, 'config.json');
  writeFileSync(file, JSON.stringify(DEFAULT_APP_CONFIG));
  const store = new ConfigStore(file, { logError: () => undefined });
  store.load();
  return store;
}

function createMissingLocalAddress(tempDir: string): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\tutor-missing-${randomUUID()}`
    : join(tempDir, 'missing.sock');
}

describe('desktop leak boundary (SHELL-06, ADR 0014)', () => {
  let env: CaptureEnv;
  const servers: BoardIpcServer[] = [];
  const hostHandles: HostBoardBridgeHandle[] = [];
  const brokers: BoardCommandBroker[] = [];

  beforeEach(() => {
    capturedStdioOptions.length = 0;
    env = createCaptureEnv();
  });

  afterEach(async () => {
    for (const broker of brokers.splice(0)) {
      broker.dispose();
    }
    for (const handle of hostHandles.splice(0)) {
      handle.close();
    }
    await Promise.all(servers.splice(0).map((server) => server.close()));
    env.restoreStderr();
    rmSync(env.tempDir, { recursive: true, force: true });
  });

  function assertLogsAndStderrClean(): void {
    expectNoLeak('file logger', env.readAllLogs());
    expectNoLeak('stderr', env.stderrText());
  }

  async function startBoardPipeline(options: {
    getTarget: () => PushTarget | null;
    defaultTimeoutMs?: number;
  }) {
    const broker = new BoardCommandBroker({
      ...(options.defaultTimeoutMs === undefined
        ? {}
        : { defaultTimeoutMs: options.defaultTimeoutMs }),
      logError: (line) => env.logger.error('board-command', line),
    });
    brokers.push(broker);

    const server = new BoardIpcServer({
      logger: env.logger,
      handleCommand: createBrokerCommandHandler(broker, options.getTarget, env.logger),
    });
    servers.push(server);
    const address = await server.listen();
    const token = server.openSession();

    const hostEnv: Record<string, string | undefined> = {
      [BOARD_IPC_ADDRESS_ENV]: address,
      [BOARD_IPC_TOKEN_ENV]: token,
    };
    const hostLogs: string[] = [];
    const handle = await startMcpHost(hostEnv, {
      logError: (line) => {
        hostLogs.push(line);
        process.stderr.write(`[tutor-mcp] ${line}\n`);
      },
    });
    hostHandles.push(handle);

    const dispatcher = createToolDispatcher({
      bridge: handle.bridge,
      logError: (line) => {
        hostLogs.push(line);
        process.stderr.write(`[tutor-mcp] ${line}\n`);
      },
    });

    return { broker, server, handle, hostEnv, hostLogs, dispatcher };
  }

  it('keeps startStdioServer default safe onError and removes IPC env secrets', async () => {
    const target: PushTarget = { send: () => undefined, isDestroyed: () => false };
    const { hostEnv } = await startBoardPipeline({ getTarget: () => target });

    expect(hostEnv[BOARD_IPC_ADDRESS_ENV]).toBeUndefined();
    expect(hostEnv[BOARD_IPC_TOKEN_ENV]).toBeUndefined();
    expect(capturedStdioOptions).toHaveLength(1);
    const stdioOptions = capturedStdioOptions[0];
    if (!stdioOptions) throw new Error('expected startStdioServer to be called');
    expect(stdioOptions.onError).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(stdioOptions, 'onError')).toBe(false);
    assertLogsAndStderrClean();
  });

  it('drops tool title/detail on agent:event and keeps logs/app:event clean', async () => {
    const pushed: Array<{ channel: string; payload: unknown }> = [];
    const target: PushTarget = {
      isDestroyed: () => false,
      send: (channel, payload) => {
        pushed.push({ channel, payload });
      },
    };
    const session = new FakeSession('session-leak-1');
    const provider: AgentProvider = {
      id: 'antigravity',
      capabilities: {} as AgentProvider['capabilities'],
      getAuthStatus: () => Promise.resolve({ status: 'ok' }),
      spawn: () => Promise.resolve(session),
    };
    const broker = new BoardCommandBroker({
      logError: (line) => env.logger.error('board-command', line),
    });
    brokers.push(broker);
    const server = new BoardIpcServer({
      logger: env.logger,
      handleCommand: createBrokerCommandHandler(broker, () => target, env.logger),
    });
    servers.push(server);

    const host = new ServiceHost({
      userDataDir: env.tempDir,
      getConfig: () => DEFAULT_APP_CONFIG,
      logger: env.logger,
      openStorage: () => ({ close: () => undefined }),
      boardChannel: server,
      mcpLaunch: { command: process.execPath, args: ['mcp-server.js'] },
      createProvider: () => provider,
      createPermissionHandler: () => () => Promise.resolve('allow'),
      pushAgentEvent: createAgentEventPusher(() => target),
      pushAgentTurn: createAgentTurnPusher(() => target),
    });
    await host.start();
    await host.startSession();

    const events: AgentSessionEvent[] = [
      {
        type: 'tool_call',
        callId: 'c1',
        identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
        title: `tutor/lesson_set_micro_task ${LEAKY_TEXT}`,
      },
      {
        type: 'tool_call',
        callId: 'c2',
        identity: null,
        title: LEAKY_TEXT,
      },
      {
        type: 'tool_call_update',
        callId: 'c1',
        status: 'pending',
        detail: LEAKY_TEXT,
      },
      {
        type: 'tool_call_update',
        callId: 'c1',
        status: 'in_progress',
        detail: JSON.stringify(SECRET_INPUT_DUMP),
      },
      {
        type: 'tool_call_update',
        callId: 'c1',
        status: 'completed',
        detail: LEAKY_TEXT,
      },
      {
        type: 'tool_call_update',
        callId: 'c2',
        status: 'failed',
        detail: LEAKY_TEXT,
      },
      {
        type: 'usage_update',
        context: { used: 100, size: 1000 },
      },
      {
        type: 'quota_update',
        quota: { five_hour: { usedPercent: 10, status: 'ok' } },
      },
      {
        type: 'session_info',
        title: 'Economics lesson',
      },
      {
        type: 'auth_required',
        status: { status: 'required', reason: 'Authentication required', onboarding: 'login' },
      },
    ];

    for (const event of events) {
      session.emit(event);
    }

    // Extra smuggled keys on a tool_call are dropped by the second line of defence as well.
    const smuggled = {
      type: 'tool_call',
      callId: 'c3',
      identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
      title: LEAKY_TEXT,
      rawInput: SECRET_INPUT_DUMP,
    } as unknown as AgentSessionEvent;
    expect(sanitizeAgentEventPayload({ sessionId: 's1', event: smuggled })).toEqual({
      sessionId: 's1',
      event: {
        type: 'tool_call',
        callId: 'c3',
        identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
      },
    });

    // Direct `createAgentEventPusher` call also drops `title`/`detail` without ServiceHost.
    const directPushed: unknown[] = [];
    const directPusher = createAgentEventPusher(() => ({
      isDestroyed: () => false,
      send: (_channel, payload) => {
        directPushed.push(payload);
      },
    }));
    directPusher({
      sessionId: 's-direct',
      event: {
        type: 'tool_call',
        callId: 'c-direct',
        identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
        title: LEAKY_TEXT,
      },
    });
    directPusher({
      sessionId: 's-direct',
      event: {
        type: 'tool_call_update',
        callId: 'c-direct',
        status: 'completed',
        detail: LEAKY_TEXT,
      },
    });
    expect(directPushed).toEqual([
      {
        sessionId: 's-direct',
        event: {
          type: 'tool_call',
          callId: 'c-direct',
          identity: { serverName: 'tutor', toolName: 'lesson_set_micro_task' },
        },
      },
      {
        sessionId: 's-direct',
        event: { type: 'tool_call_update', callId: 'c-direct', status: 'completed' },
      },
    ]);

    // Direct pusher invocation with an invalid non-tool payload must fail without logging secrets.
    const invalidEvent = {
      type: 'session_info',
      title: 'ok',
      extra: LEAKY_TEXT,
    } as unknown as AgentSessionEvent;
    session.emit(invalidEvent);

    // `agent:turn`: ids, kind and stop reason only, whatever the prompt, its result or its error
    // carry; an extra field is refused by the contract.
    const secretBlocks = [{ type: 'text' as const, text: LEAKY_TEXT }];
    session.prompt.mockRejectedValueOnce(new Error(`turn failed: ${LEAKY_TEXT}`));
    const thrown = await host.prompt(session.sessionId, secretBlocks, 'check');
    expect(thrown.stopReason).toBe('error');
    expectNoLeak('PromptResult of a thrown turn', thrown);
    await host
      .stageSession(session.sessionId, {
        taskReady: () => {
          throw new Error(LEAKY_TEXT);
        },
      })
      .prompt(secretBlocks);
    const turnPushes = pushed.filter((p) => p.channel === 'agent:turn');
    expect(turnPushes.map((p) => (p.payload as AgentTurnPayload).state)).toEqual([
      'started',
      'finished',
      'started',
      'finished',
    ]);
    expect(() =>
      createAgentTurnPusher(() => target)({
        sessionId: session.sessionId,
        turnId: 't1',
        kind: 'stage',
        state: 'started',
        blocks: secretBlocks,
      } as unknown as AgentTurnPayload),
    ).toThrow(IpcError);

    const exitEvent: AgentSessionEvent = { type: 'process_exit', code: 0, signal: null };
    session.emit(exitEvent);

    // Direct push through EventBus (`app:event`) with listener and relay failures.
    const bus = new EventBus({ logError: (line) => env.logger.error('event-bus', line) });
    bus.attachPushTarget(target);
    const throwingTarget: PushTarget = {
      isDestroyed: () => false,
      send: () => {
        throw new Error(`send failed: ${LEAKY_TEXT}`);
      },
    };
    bus.attachPushTarget(throwingTarget);
    bus.on(() => {
      throw new Error(`listener failed: ${LEAKY_TEXT}`);
    });
    const appEvents: AppEvent[] = [
      {
        type: 'task_correct',
        timestamp: '2026-12-22T10:00:00.000Z',
        courseId: 'macro-1',
        lessonId: 'lesson-1',
        taskId: 'task-num-1',
        conceptId: 'supply-demand',
        checkedBy: 'code',
        confidence: 'confident',
        attempt: 1,
        hintLevel: 'none',
      },
      {
        type: 'sync_done',
        timestamp: '2026-12-22T10:01:00.000Z',
        downloadedCount: 1,
        updatedCount: 0,
        missingTranscriptsCount: 0,
        deadlinesCount: 0,
        errorCount: 0,
      },
    ];
    for (const appEvent of appEvents) {
      bus.emit(appEvent);
    }
    expect(() =>
      bus.emit({
        type: 'task_wrong',
        timestamp: '2026-12-22T10:02:00.000Z',
        expectedAnswer: SECRET_INPUT_DUMP,
      } as unknown as AppEvent),
    ).toThrow(IpcError);

    const agentPushes = pushed.filter((p) => p.channel === 'agent:event');
    expect(agentPushes).toHaveLength(events.length + 1);
    for (const push of agentPushes) {
      const payload = push.payload as AgentEventPayload;
      if (payload.event.type === 'tool_call') {
        expect('title' in payload.event).toBe(false);
      }
      if (payload.event.type === 'tool_call_update') {
        expect('detail' in payload.event).toBe(false);
      }
    }

    expectNoLeak('pushed IPC payloads', pushed);
    assertLogsAndStderrClean();
    await host.shutdown();
  });

  it('keeps valid and invalid lesson_set_micro_task and board_* calls clean', async () => {
    const pushedBoardCommands: BoardCommandPushPayload[] = [];
    const brokerRef: { current?: BoardCommandBroker } = {};
    const renderer: PushTarget = {
      isDestroyed: () => false,
      send: (channel, payload) => {
        if (channel !== 'board:command') return;
        const commandPayload = payload as BoardCommandPushPayload;
        pushedBoardCommands.push(commandPayload);
        const method = commandPayload.command.method;
        queueMicrotask(() => {
          if (method === 'annotate') {
            brokerRef.current?.handleResult(commandPayload.requestId, {
              ok: true,
              data: { method: 'annotate', output: { id: 'ann-1' } },
            });
          } else {
            brokerRef.current?.handleResult(commandPayload.requestId, {
              ok: true,
              data: { method: 'add', output: { id: 'elem-1' } },
            });
          }
        });
      },
    };

    const { broker, dispatcher } = await startBoardPipeline({ getTarget: () => renderer });
    brokerRef.current = broker;

    const calls: Array<{ name: string; args: unknown; expectError: boolean }> = [
      {
        name: 'lesson_set_micro_task',
        expectError: true, // no host tool bridge in this pipeline; wired in the lesson test below
        args: {
          lessonId: 'lesson-1',
          task: {
            id: 'task-num-1',
            conceptId: 'supply-demand',
            prompt: 'Compute equilibrium price.',
            check: 'number',
            unit: 'UAH',
            tolerance: 0.5,
            expectedAnswer: { check: 'number', value: SECRET_NUMBER },
            hints: [{ level: 'hint', text: HINT_SECRET }],
          },
        },
      },
      {
        name: 'lesson_set_micro_task',
        expectError: true,
        args: {
          task: {
            id: 'task-choice-1',
            conceptId: 'supply-demand',
            prompt: 'Pick the correct outcome.',
            check: 'choice',
            options: [
              { id: SECRET_OPTION_ID, label: 'A' },
              { id: 'other-opt-1', label: 'B' },
            ],
            expectedAnswer: { check: 'choice', optionId: SECRET_OPTION_ID },
            hints: [{ level: 'hint', text: HINT_SECRET }],
          },
        },
      },
      {
        name: 'lesson_set_micro_task',
        expectError: true,
        args: {
          task: {
            id: 'task-free-1',
            conceptId: 'supply-demand',
            prompt: 'Sketch the shift.',
            check: 'freehand',
            rubric: RUBRIC_SECRET,
            hints: [{ level: 'hint', text: HINT_SECRET }],
          },
        },
      },
      // Invalid: tolerance exceeds 25% of |expected| (25 > 18.298625).
      {
        name: 'lesson_set_micro_task',
        expectError: true,
        args: {
          task: {
            id: 'task-num-bad',
            conceptId: 'supply-demand',
            prompt: 'Compute equilibrium price.',
            check: 'number',
            tolerance: 25,
            expectedAnswer: { check: 'number', value: SECRET_NUMBER },
            hints: [{ level: 'hint', text: HINT_SECRET }],
          },
        },
      },
      // Invalid: expectedAnswer.optionId is not in options.
      {
        name: 'lesson_set_micro_task',
        expectError: true,
        args: {
          task: {
            id: 'task-choice-bad',
            conceptId: 'supply-demand',
            prompt: 'Pick the correct outcome.',
            check: 'choice',
            options: [
              { id: 'opt-a', label: 'A' },
              { id: 'opt-b', label: 'B' },
            ],
            expectedAnswer: { check: 'choice', optionId: SECRET_OPTION_ID },
          },
        },
      },
      // Invalid: freehand task smuggling expectedAnswer.
      {
        name: 'lesson_set_micro_task',
        expectError: true,
        args: {
          task: {
            id: 'task-free-bad',
            conceptId: 'supply-demand',
            prompt: 'Sketch the shift.',
            check: 'freehand',
            rubric: RUBRIC_SECRET,
            expectedAnswer: { check: 'number', value: SECRET_NUMBER },
          },
        },
      },
      // Valid board calls through the full host -> socket -> server -> broker round trip.
      {
        name: 'board_add_frame',
        expectError: false,
        args: { element: { frame: 'Step 1' } },
      },
      {
        name: 'board_add_text',
        expectError: false,
        args: { frameId: 'elem-1', element: { text: 'Demand shifts left' } },
      },
      {
        name: 'board_add_answer_frame',
        expectError: false,
        args: {
          frameId: 'elem-1',
          element: { answer: 'task-num-1', check: 'number', unit: 'UAH' },
        },
      },
      {
        name: 'board_annotate',
        expectError: false,
        args: { annotate: 'elem-1', kind: 'highlight', label: 'Check here' },
      },
      // Invalid board calls carrying smuggled coordinates / expected answers.
      {
        name: 'board_add_frame',
        expectError: true,
        args: { element: { frame: 'Step 2', x: SECRET_NUMBER } },
      },
      {
        name: 'board_add_answer_frame',
        expectError: true,
        args: {
          frameId: 'elem-1',
          element: {
            answer: 'task-choice-1',
            check: 'choice',
            options: [
              { id: 'opt-a', label: 'A' },
              { id: 'opt-b', label: 'B' },
            ],
            expectedAnswer: { check: 'choice', optionId: SECRET_OPTION_ID },
            hints: [{ level: 'hint', text: HINT_SECRET }],
            rubric: RUBRIC_SECRET,
          },
        },
      },
    ];

    for (const entry of calls) {
      const result = await dispatcher.call(entry.name, entry.args);
      expect(Boolean(result.isError), entry.name).toBe(entry.expectError);
      expectNoLeak(`MCP result for ${entry.name}`, result);
    }

    expect(pushedBoardCommands).toHaveLength(4);
    expectNoLeak('pushed board:command payloads', pushedBoardCommands);
    assertLogsAndStderrClean();
  });

  it('keeps broker errors, timeouts, and rejected results clean', async () => {
    // 1. Rejected internal result carrying secrets.
    const brokerRef: { current?: BoardCommandBroker } = {};
    const rejectingRenderer: PushTarget = {
      isDestroyed: () => false,
      send: (_channel, payload) => {
        const { requestId } = payload as BoardCommandPushPayload;
        const rejected: BoardCommandResult = {
          ok: false,
          error: { code: 'internal', message: `boom ${LEAKY_TEXT}` },
        };
        queueMicrotask(() => {
          brokerRef.current?.handleResult(requestId, rejected);
        });
      },
    };
    const rejectedPipe = await startBoardPipeline({ getTarget: () => rejectingRenderer });
    brokerRef.current = rejectedPipe.broker;
    const rejectedResult = await rejectedPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'Reject test' },
    });
    expect(rejectedResult.isError).toBe(true);
    expectNoLeak('rejected board result', rejectedResult);

    // 2. Synchronous throw from renderer target.send with secrets in error.message.
    const throwingRenderer: PushTarget = {
      isDestroyed: () => false,
      send: () => {
        throw new Error(`target send exploded: ${LEAKY_TEXT}`);
      },
    };
    const throwingPipe = await startBoardPipeline({ getTarget: () => throwingRenderer });
    const throwingResult = await throwingPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'Throw test' },
    });
    expect(throwingResult.isError).toBe(true);
    expectNoLeak('throwing board result', throwingResult);

    // 3. Broker timeout (short real timeout, awaited without any race assertion) + late secret.
    let timedOutRequestId = '';
    const silentRenderer: PushTarget = {
      isDestroyed: () => false,
      send: (_channel, payload) => {
        timedOutRequestId = (payload as BoardCommandPushPayload).requestId;
      },
    };
    const timeoutPipe = await startBoardPipeline({
      getTarget: () => silentRenderer,
      defaultTimeoutMs: 25,
    });
    const timeoutResult = await timeoutPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'Timeout test' },
    });
    expect(timeoutResult.isError).toBe(true);
    expectNoLeak('timeout board result', timeoutResult);
    expect(
      timeoutPipe.broker.handleResult(timedOutRequestId, {
        ok: false,
        error: { code: 'internal', message: `late ${LEAKY_TEXT}` },
      }),
    ).toEqual({ accepted: false });

    // 4. Broker disposed (window closed) while a command is in flight.
    const cancelPipe = await startBoardPipeline({ getTarget: () => silentRenderer });
    const pendingCancel = cancelPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'Dispose test' },
    });
    // Wait until the command reaches the broker before disposing.
    await vi.waitFor(() => expect(cancelPipe.broker.pendingCount).toBe(1));
    cancelPipe.broker.dispose();
    const cancelledResult = await pendingCancel;
    expect(cancelledResult.isError).toBe(true);
    expectNoLeak('cancelled board result', cancelledResult);

    // 5. No renderer window open.
    const missingWindowPipe = await startBoardPipeline({ getTarget: () => null });
    const noWindowResult = await missingWindowPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'No window test' },
    });
    expect(noWindowResult.isError).toBe(true);
    expectNoLeak('no window board result', noWindowResult);

    // 6. Invalid board output carrying secrets.
    const badOutputBroker: { current?: BoardCommandBroker } = {};
    const badOutputRenderer: PushTarget = {
      isDestroyed: () => false,
      send: (_channel, payload) => {
        const { requestId } = payload as BoardCommandPushPayload;
        queueMicrotask(() => {
          badOutputBroker.current?.handleResult(requestId, {
            ok: true,
            data: {
              method: 'annotate',
              output: { id: 'ann-1' },
            },
          });
        });
      },
    };
    const badOutputPipe = await startBoardPipeline({ getTarget: () => badOutputRenderer });
    badOutputBroker.current = badOutputPipe.broker;
    const badOutputResult = await badOutputPipe.dispatcher.call('board_add_frame', {
      element: { frame: 'Bad output test' },
    });
    expect(badOutputResult.isError).toBe(true);
    expectNoLeak('bad output board result', badOutputResult);

    // 7. Unreachable local socket/pipe keeps the system error code without leaking messages.
    const connectLogs: string[] = [];
    const unreachable = await connectHostBoardBridge(
      {
        [BOARD_IPC_ADDRESS_ENV]: createMissingLocalAddress(env.tempDir),
        [BOARD_IPC_TOKEN_ENV]: 'a'.repeat(64),
      },
      { logError: (line) => connectLogs.push(line) },
    );
    hostHandles.push(unreachable);
    expect(connectLogs.join('\n')).toMatch(/cannot reach the app board channel: Error \(ENOENT\)/);
    expectNoLeak('connect logs', connectLogs);

    assertLogsAndStderrClean();
  });

  /** The same path as in the app: MCP process code -> socket -> LessonHost, and IPC -> LessonHost. */
  async function startLessonPipeline() {
    const pushed: Array<{ channel: string; payload: unknown }> = [];
    const broker = new BoardCommandBroker({
      logError: (line) => env.logger.error('board-command', line),
    });
    brokers.push(broker);
    const target: PushTarget = {
      isDestroyed: () => false,
      send: (channel, payload) => {
        pushed.push({ channel, payload });
        if (channel !== 'board:command') return;
        const { requestId, command } = payload as BoardCommandPushPayload;
        const data: BoardCommandOutput =
          command.method === 'snapshotFrame'
            ? {
                method: 'snapshotFrame',
                output: {
                  frameId: command.input.frameId,
                  image: { mimeType: 'image/png', data: PNG },
                  answer: null,
                },
              }
            : { method: 'add', output: { id: 'elem-1' } };
        queueMicrotask(() => broker.handleResult(requestId, { ok: true, data }));
      },
    };
    const server: BoardIpcServer = new BoardIpcServer({
      logger: env.logger,
      handleCommand: (command) => lessons.handleBoardCommand(command),
      handleTool: (toolName, input) => lessons.handleTool(toolName, input),
    });
    servers.push(server);

    const session = new FakeSession('session-lesson');
    session.capabilities = { imagePrompts: true } as AgentSession['capabilities'];
    let endTurn: () => void = () => undefined;
    const prompts: string[] = [];
    session.prompt.mockImplementation((blocks) => {
      prompts.push(JSON.stringify(blocks));
      return new Promise((resolve) => (endTurn = () => resolve({ stopReason: 'end_turn' })));
    });
    const bus = new EventBus({ logError: (line) => env.logger.error('event-bus', line) });
    bus.attachPushTarget(target);
    let mcpEnv: Record<string, string | undefined> = {};
    const host: ServiceHost = new ServiceHost({
      userDataDir: env.tempDir,
      getConfig: () => DEFAULT_APP_CONFIG,
      logger: env.logger,
      openStorage: () => ({ close: () => undefined }),
      boardChannel: server,
      mcpLaunch: { command: process.execPath, args: ['mcp-server.js'] },
      createProvider: () => ({
        id: 'antigravity',
        capabilities: {} as AgentProvider['capabilities'],
        getAuthStatus: () => Promise.resolve({ status: 'ok' }),
        spawn: ({ mcpServers }) => {
          const mcp = mcpServers[0];
          if (mcp?.transport === 'stdio') mcpEnv = { ...mcp.command.env };
          return Promise.resolve(session);
        },
      }),
      createPermissionHandler: () => () => Promise.resolve('allow'),
      pushAgentEvent: createAgentEventPusher(() => target),
      pushAgentTurn: createAgentTurnPusher(() => target),
    });
    const lessons: LessonHost = new LessonHost({
      host,
      getConfig: () => ({
        ...DEFAULT_APP_CONFIG,
        courses: [{ id: 'macro-1', title: 'Macro', manualDeadlines: [] }],
      }),
      getTutorLanguage: () => 'uk',
      templatesDir: DEFAULT_TEMPLATES_DIR,
      promptsDir: DEFAULT_PROMPTS_DIR,
      drawOnBoard: createBrokerCommandHandler(broker, () => target, env.logger),
      emitEvent: (event) => void bus.emit(event),
      pushState: (state) => void sendPush(target, 'lesson:state', state),
      logger: env.logger,
    });
    const ipc = makeFakeIpcMain();
    registerIpcHandlers(
      ipc,
      createAppHandlers({
        configStore: makeConfigStore(env.tempDir),
        boardCommands: broker,
        ...unwiredChannels,
        getActiveSessionId: () => host.activeSessionId(),
        ...lessonHostDeps(lessons),
      }),
      () => true,
      { logError: (line) => env.logger.error('ipc', line) },
    );
    await host.start();

    const started = (await ipc.call('lesson:start', {
      courseId: 'macro-1',
    })) as IpcResponse<'lesson:start'>;
    expectNoLeak('lesson:start response', started);
    expect(started.stageId).toBe('overview');

    const logError = (line: string) => void process.stderr.write(`[tutor-mcp] ${line}\n`);
    const mcp = await startMcpHost(mcpEnv, { logError });
    hostHandles.push(mcp);
    const dispatcher = createToolDispatcher({
      bridge: mcp.bridge,
      hostToolBridge: mcp.hostToolBridge,
      logError,
    });
    await dispatcher.call('board_add_text', { frameId: 'elem-0', element: { text: 'Overview' } });
    endTurn();
    await vi.waitFor(() =>
      expect(pushed.at(-1)).toMatchObject({
        channel: 'lesson:state',
        payload: { now: 'read_step', controls: ['next'] },
      }),
    );
    expect(
      await ipc.call('lesson:next', {
        lessonId: started.lessonId,
        stageId: started.stageId,
        step: null,
      }),
    ).toEqual({ moved: true });

    return {
      pushed,
      host,
      session,
      prompts,
      ipc,
      started,
      dispatcher,
      mcp,
      endTurn: () => endTurn(),
    };
  }

  it('lesson:start, a code-graded lesson:check, the `tool` socket message and lesson:stop stay clean', async () => {
    const { pushed, host, ipc, started, dispatcher, mcp, endTurn } = await startLessonPipeline();
    expect(capturedStdioOptions.at(-1)?.hostToolBridge).toBe(mcp.hostToolBridge);
    const task = {
      id: 'task-choice-1',
      conceptId: 'supply-demand',
      prompt: 'Pick the correct outcome.',
      check: 'choice',
      options: [
        { id: SECRET_OPTION_ID, label: 'A' },
        { id: 'other', label: 'B' },
      ],
      expectedAnswer: { check: 'choice', optionId: SECRET_OPTION_ID },
      hints: [{ level: 'hint', text: HINT_SECRET }],
      wrongAnswers: [{ optionId: 'other', text: WHY_NOT_SECRET }],
    };
    const numberTask = {
      ...{ id: 'task-num-1', conceptId: 'supply-demand', prompt: 'Compute it.' },
      ...{ check: 'number', unit: 'UAH', tolerance: 0.5 },
      expectedAnswer: { check: 'number', value: SECRET_NUMBER },
      hints: [{ level: 'hint', text: HINT_SECRET }],
      // Never given below, so its text must never leave main.
      wrongAnswers: [{ value: -1, text: WHY_NOT_SECRET }, { text: 'Not yet.' }],
    };
    const numberFrame = (unit: string) => ({
      frameId: 'elem-1',
      element: { answer: 'task-num-1', check: 'number', unit },
    });
    const calls: ReadonlyArray<readonly [name: string, args: unknown, expectError: boolean]> = [
      ['lesson_set_micro_task', { lessonId: 'foreign', task }, true],
      ['lesson_set_micro_task', { task }, false],
      ['lesson_set_micro_task', { task: numberTask }, false],
      ['board_add_answer_frame', numberFrame('USD'), true],
      ['board_add_answer_frame', numberFrame('UAH'), false],
      ['lesson_set_micro_task', { task: numberTask }, true],
      [
        'submit_verdict',
        { taskId: 'task-num-1', status: 'wrong', summary: `Expected ${LEAKY_TEXT}` },
        true,
      ],
    ];
    for (const [name, args, expectError] of calls) {
      const result = await dispatcher.call(name, args);
      expect(Boolean(result.isError), `${name} ${JSON.stringify(result)}`).toBe(expectError);
      expectNoLeak(`MCP result for ${name}`, result);
    }
    // The text of the overview and the one accepted answer frame.
    expect(pushed.filter((p) => p.channel === 'board:command')).toMatchObject([
      { payload: { command: { input: { element: { text: 'Overview' } } } } },
      { payload: { command: { input: { element: { answer: 'task-num-1' } } } } },
    ]);

    endTurn();
    await vi.waitFor(() =>
      expect(pushed.filter((p) => p.channel === 'agent:turn').at(-1)).toMatchObject({
        channel: 'agent:turn',
        payload: { state: 'finished', taskReady: true },
      }),
    );

    const check = (value: number, frameId = 'elem-1') =>
      ipc
        .call('lesson:check', {
          ...{ lessonId: started.lessonId, taskId: 'task-num-1', frameId, confidence: 'confident' },
          answer: { check: 'number', value, unit: 'UAH' },
        })
        .catch((error: unknown) => (error as Error).message);
    const wrong = await check(12);
    expect(wrong).toMatchObject({ verdict: { status: 'wrong', checkedBy: 'code' } });
    const foreign = await check(12, 'elem-2');
    expect(foreign).toContain('[frame_mismatch]');
    // The student's own right answer may be echoed; hints and the rest may not.
    const right = await check(SECRET_NUMBER);
    expect(right).toMatchObject({ verdict: { status: 'correct' } });
    expectNoLeak('lesson:check responses', [wrong, foreign]);
    expect(JSON.stringify(right)).not.toContain(HINT_SECRET);
    expect(
      pushed
        .filter((p) => p.channel === 'app:event')
        .map((p) => p.payload as AppEvent)
        .map((e) => e.type),
    ).toEqual(['lesson_stage_changed', 'lesson_stage_changed', 'task_wrong', 'task_correct']);

    const again = await ipc.call('lesson:start', { courseId: 'macro-1' }).catch((e: unknown) => e);
    expect(again).toMatchObject({ code: 'lesson_active' });
    const stopped = await ipc.call('lesson:stop', { lessonId: started.lessonId });
    expect(stopped).toEqual({ saved: false });

    expectNoLeak('pushed IPC payloads', pushed);
    assertLogsAndStderrClean();
    await host.shutdown();
  });

  it('a freehand lesson:check stays clean: the rubric goes only into the prompt', async () => {
    const { pushed, host, session, prompts, ipc, started, dispatcher, endTurn } =
      await startLessonPipeline();
    const task = {
      ...{ id: 'task-free-1', conceptId: 'supply-demand', prompt: 'Sketch the shift.' },
      ...{ check: 'freehand', rubric: `${RUBRIC_SECRET} ${LEAKY_TEXT}` },
      hints: [{ level: 'hint', text: HINT_SECRET }],
    };
    const element = { answer: 'task-free-1', check: 'freehand' };
    await dispatcher.call('lesson_set_micro_task', { task });
    await dispatcher.call('board_add_answer_frame', { frameId: 'elem-1', element });
    endTurn();

    const check = () =>
      ipc
        .call('lesson:check', {
          ...{ lessonId: started.lessonId, taskId: 'task-free-1', frameId: 'elem-1' },
          ...{ confidence: 'guessing', answer: null },
        })
        .catch((error: unknown) => error);
    const answers: unknown[] = [];

    // The turn fails with an error that quotes the prompt.
    const waitForStage = () =>
      expect(pushed.filter((p) => p.channel === 'agent:turn')).toHaveLength(4);
    await vi.waitFor(waitForStage);
    session.prompt.mockRejectedValueOnce(new Error(`failed: ${LEAKY_TEXT}`));
    const failed = await check();
    expect(failed).toMatchObject({ code: 'check_failed' });
    answers.push((failed as Error).message);

    const pending = check();
    await vi.waitFor(() => expect(prompts).toHaveLength(3));
    expect(prompts[2]).toContain(RUBRIC_SECRET);
    const verdict = { taskId: 'task-free-1', status: 'wrong', summary: 'Look at the direction.' };
    // Refused calls quote the secrets back to us.
    for (const bad of [
      { ...verdict, taskId: 'other', summary: LEAKY_TEXT },
      { ...verdict, status: LEAKY_TEXT },
    ]) {
      const refused = await dispatcher.call('submit_verdict', bad);
      expect(refused.isError).toBe(true);
      answers.push(refused);
    }
    const accepted = await dispatcher.call('submit_verdict', verdict);
    expect(accepted.isError).toBeFalsy();
    const response = await pending;
    expect(response).toMatchObject({ verdict: { status: 'wrong', checkedBy: 'model' } });
    answers.push(accepted, response);
    endTurn();

    expect(pushed.filter((p) => p.channel === 'app:event')).toMatchObject([
      { payload: { type: 'lesson_stage_changed', stageId: 'overview' } },
      { payload: { type: 'lesson_stage_changed', stageId: 'case' } },
      { payload: { type: 'task_wrong', attempt: 1, confidence: 'guessing' } },
    ]);
    expectNoLeak('tool results and lesson:check answers', answers);
    expectNoLeak('pushed IPC payloads', pushed);
    const logs = env.readAllLogs() + env.stderrText();
    expect(logs).not.toContain('Sketch the shift.');
    expect(logs).not.toContain(verdict.summary);
    expect(logs).not.toContain(PNG);
    assertLogsAndStderrClean();
    await host.shutdown();
  });

  it('lesson:verdict push validates payload and rejects extra secret fields', () => {
    const pushed: Array<{ channel: string; payload: unknown }> = [];
    const target: PushTarget = {
      isDestroyed: () => false,
      send: (channel, payload) => {
        pushed.push({ channel, payload });
      },
    };

    expect(
      sendPush(target, 'lesson:verdict', {
        lessonId: 'lesson-1',
        verdict: {
          taskId: 'task-num-1',
          frameId: 'answer-1',
          status: 'wrong',
          summary: 'Try again.',
          checkedBy: 'code',
          nextHintAvailable: true,
        },
      }),
    ).toBe(true);

    expect(() =>
      sendPush(target, 'lesson:verdict', {
        lessonId: 'lesson-1',
        verdict: {
          taskId: 'task-num-1',
          frameId: 'answer-1',
          status: 'wrong',
          summary: 'Try again.',
          checkedBy: 'code',
          expectedAnswer: SECRET_INPUT_DUMP,
        },
      } as unknown as IpcRequest<'lesson:verdict'>),
    ).toThrow(IpcError);

    expect(pushed).toHaveLength(1);
    expectNoLeak('lesson:verdict push', pushed);
    assertLogsAndStderrClean();
  });
});
