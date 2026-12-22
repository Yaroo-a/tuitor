import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_APP_CONFIG,
  type AgentEventPayload,
  type AgentProvider,
  type AgentSession,
  type SessionEventListener,
  type SpawnSessionOptions,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOARD_IPC_ADDRESS_ENV, BOARD_IPC_TOKEN_ENV } from './board-ipc-protocol.js';
import { createMemoryLogger } from './logger.js';
import {
  AGENT_CWD_DIR,
  ServiceHost,
  ServiceHostError,
  TUTOR_MCP_SERVER_NAME,
  type BoardChannel,
  type ServiceHostDeps,
} from './service-host.js';

let userData: string;
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'tutor-host-'));
});
afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

class FakeSession implements AgentSession {
  readonly providerId = 'antigravity' as const;
  readonly capabilities = {} as AgentSession['capabilities'];
  readonly listeners = new Set<SessionEventListener>();
  readonly calls: string[] = [];
  cancelHangs = false;
  constructor(readonly sessionId: string) {}
  prompt = vi.fn(() => Promise.resolve({ stopReason: 'end_turn' as const }));
  cancel = vi.fn(async () => {
    this.calls.push('cancel');
    if (this.cancelHangs) await new Promise(() => undefined);
  });
  kill = vi.fn(() => {
    this.calls.push('kill');
    return Promise.resolve();
  });
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: Parameters<SessionEventListener>[0]): void {
    for (const l of [...this.listeners]) l(event);
  }
}

function fakeChannel(): BoardChannel & { calls: string[] } {
  const calls: string[] = [];
  let n = 0;
  return {
    calls,
    listen: () => {
      calls.push('listen');
      return Promise.resolve('/tmp/tutor-x/board.sock');
    },
    openSession: () => {
      calls.push('open');
      return String(++n).repeat(64).slice(0, 64);
    },
    revokeSession: () => calls.push('revoke'),
    close: () => {
      calls.push('close');
      return Promise.resolve();
    },
  };
}

function makeHost(overrides: Partial<ServiceHostDeps> = {}) {
  const logger = createMemoryLogger();
  const channel = fakeChannel();
  const order: string[] = [];
  const sessions: FakeSession[] = [];
  const spawns: SpawnSessionOptions[] = [];
  const pushed: AgentEventPayload[] = [];
  const provider: AgentProvider = {
    id: 'antigravity',
    capabilities: {} as AgentProvider['capabilities'],
    getAuthStatus: () => Promise.resolve({ status: 'ok' }),
    spawn: (options) => {
      spawns.push(options);
      const s = new FakeSession(`s${sessions.length + 1}`);
      sessions.push(s);
      return Promise.resolve(s);
    },
  };
  const storageClose = vi.fn(() => order.push('db-close'));
  const deps: ServiceHostDeps = {
    userDataDir: userData,
    getConfig: () => DEFAULT_APP_CONFIG,
    logger,
    openStorage: () => {
      order.push('db-open');
      return { close: storageClose };
    },
    boardChannel: {
      ...channel,
      listen: async () => {
        order.push('board-listen');
        return channel.listen();
      },
      close: async () => {
        order.push('board-close');
        return channel.close();
      },
    },
    mcpLaunch: {
      command: '/opt/app/electron',
      args: ['/opt/app/out/main/mcp-server.js'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
    createProvider: () => provider,
    createPermissionHandler: () => () => Promise.resolve('deny'),
    pushAgentEvent: (p) => pushed.push(p),
    cancelWaitMs: 20,
    ...overrides,
  };
  return {
    host: new ServiceHost(deps),
    logger,
    channel,
    order,
    sessions,
    spawns,
    pushed,
    storageClose,
  };
}

describe('ServiceHost', () => {
  it('starts storage before the board channel and does not start an agent on its own', async () => {
    const { host, order, spawns } = makeHost();
    await host.start();
    expect(order).toEqual(['db-open', 'board-listen']);
    expect(spawns).toEqual([]);
    expect(host.status()).toEqual({
      started: true,
      storage: 'open',
      boardChannel: true,
      sessionId: null,
    });
  });

  it('keeps running when storage fails to open (logged, status failed)', async () => {
    const { host, logger } = makeHost({
      openStorage: () => {
        throw new Error('disk on fire');
      },
    });
    await host.start();
    expect(host.status().storage).toBe('failed');
    expect(logger.lines.some((l) => l.includes('disk on fire'))).toBe(true);
  });

  it('spawns the session with our MCP server: launch command + board address/token in env', async () => {
    const { host, spawns } = makeHost();
    await host.start();
    const id = await host.startSession();
    expect(id).toBe('s1');
    expect(host.activeSessionId()).toBe('s1');
    const opts = spawns[0]!;
    expect(opts.cwd).toBe(join(userData, AGENT_CWD_DIR));
    expect(opts.mcpServers).toEqual([
      {
        name: TUTOR_MCP_SERVER_NAME,
        transport: 'stdio',
        command: {
          command: '/opt/app/electron',
          args: ['/opt/app/out/main/mcp-server.js'],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            [BOARD_IPC_ADDRESS_ENV]: '/tmp/tutor-x/board.sock',
            [BOARD_IPC_TOKEN_ENV]: '1'.repeat(64),
          },
        },
      },
    ]);
    // One session at a time: a second start returns the same one.
    await expect(host.startSession()).resolves.toBe('s1');
    expect(spawns).toHaveLength(1);
  });

  it('refuses to start a session before start() and maps spawn failures to a safe error', async () => {
    const { host: early } = makeHost();
    await expect(early.startSession()).rejects.toMatchObject({ code: 'not_started' });

    const { host, channel, logger } = makeHost({
      createProvider: () => {
        throw new Error('cli missing at /home/someone/bin/agy');
      },
    });
    await host.start();
    const error = await host.startSession().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceHostError);
    expect((error as Error).message).not.toContain('/home/someone');
    expect(channel.calls.at(-1)).toBe('revoke');
    expect(logger.lines.some((l) => l.includes('cli missing'))).toBe(true);
  });

  it('relays session events to the renderer; CLI crash -> process_exit pushed, session dropped, app alive', async () => {
    const { host, sessions, pushed, channel } = makeHost();
    await host.start();
    await host.startSession();
    const s = sessions[0]!;
    s.emit({ type: 'text_delta', text: 'hi' });
    s.emit({ type: 'process_exit', code: 3, signal: null });
    expect(pushed).toEqual([
      { sessionId: 's1', event: { type: 'text_delta', text: 'hi' } },
      { sessionId: 's1', event: { type: 'process_exit', code: 3, signal: null } },
    ]);
    expect(host.activeSessionId()).toBeNull();
    expect(channel.calls.at(-1)).toBe('revoke');
    await expect(host.prompt('s1', [{ type: 'text', text: 'x' }])).rejects.toMatchObject({
      code: 'no_session',
    });
    // A new session can be started after the crash.
    await expect(host.startSession()).resolves.toBe('s2');
  });

  it('prompt/cancel go to the active session only', async () => {
    const { host, sessions } = makeHost();
    await host.start();
    await host.startSession();
    await expect(host.prompt('s1', [{ type: 'text', text: 'Поясни' }])).resolves.toEqual({
      stopReason: 'end_turn',
    });
    expect(sessions[0]!.prompt).toHaveBeenCalledWith([{ type: 'text', text: 'Поясни' }]);
    await expect(host.cancel('s1')).resolves.toEqual({ cancelled: true });
    await expect(host.prompt('other', [{ type: 'text', text: 'x' }])).rejects.toBeInstanceOf(
      ServiceHostError,
    );
  });

  it('stopSession: cancel -> kill (even if cancel hangs) -> revoke the board channel', async () => {
    const { host, sessions, channel } = makeHost();
    await host.start();
    await host.startSession();
    const s = sessions[0]!;
    s.cancelHangs = true;
    await host.stopSession();
    expect(s.calls).toEqual(['cancel', 'kill']);
    expect(channel.calls.at(-1)).toBe('revoke');
    expect(host.activeSessionId()).toBeNull();
    await host.stopSession(); // idempotent
    expect(s.kill).toHaveBeenCalledTimes(1);
  });

  it('shutdown waits for a stop already in flight (window close, then quit)', async () => {
    let releaseKill!: () => void;
    const { host, sessions, order } = makeHost();
    await host.start();
    await host.startSession();
    const s = sessions[0]!;
    s.kill.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          releaseKill = () => {
            order.push('killed');
            r();
          };
        }),
    );
    const stop = host.stopSession(); // window closed
    const down = host.shutdown(); // quit right after
    await new Promise((r) => setTimeout(r, 50));
    expect(order).not.toContain('db-close');
    releaseKill();
    await Promise.all([stop, down]);
    expect(order).toEqual(['db-open', 'board-listen', 'killed', 'board-close', 'db-close']);
  });

  it('shutdown: kill the CLI, close the board channel, then the DB; idempotent; no new sessions', async () => {
    const { host, sessions, order, storageClose } = makeHost();
    await host.start();
    await host.startSession();
    await Promise.all([host.shutdown(), host.shutdown()]);
    expect(sessions[0]!.calls).toEqual(['cancel', 'kill']);
    expect(order).toEqual(['db-open', 'board-listen', 'board-close', 'db-close']);
    expect(storageClose).toHaveBeenCalledTimes(1);
    expect(host.status()).toMatchObject({ started: false, storage: 'closed', sessionId: null });
    await expect(host.startSession()).rejects.toMatchObject({ code: 'shutting_down' });
  });

  it('a session that finishes starting during shutdown is killed, not leaked', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const late = new FakeSession('late');
    const { host } = makeHost({
      createProvider: () => ({
        id: 'antigravity',
        capabilities: {} as AgentProvider['capabilities'],
        getAuthStatus: () => Promise.resolve({ status: 'ok' }),
        spawn: async () => {
          await gate;
          return late;
        },
      }),
    });
    await host.start();
    const starting = host.startSession();
    const down = host.shutdown();
    release();
    await expect(starting).rejects.toMatchObject({ code: 'shutting_down' });
    await down;
    expect(late.kill).toHaveBeenCalled();
  });
});
