import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_APP_CONFIG,
  RedactedAppConfig,
  ipcChannels,
  type AppConfig,
} from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardCommandBroker } from './board-command-broker.js';
import { ConfigStore } from './config-store.js';
import { createAppHandlers, type AppHandlerDeps } from './handlers.js';
import {
  INVOKE_CHANNELS,
  IpcError,
  registerDropGrantHandler,
  registerIpcHandlers,
  sendPush,
  type InvokeHandlers,
  type IpcMainLike,
} from './ipc.js';
import { unwiredChannels } from './test-support.js';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function fakeIpcMain(): IpcMainLike & { handlers: Map<string, Listener> } {
  const handlers = new Map<string, Listener>();
  return {
    handlers,
    handle: (channel, listener) => {
      if (handlers.has(channel)) throw new Error(`duplicate handler ${channel}`);
      handlers.set(channel, listener);
    },
    removeHandler: (channel) => {
      handlers.delete(channel);
    },
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const trusted = { trusted: true };
const isTrusted = (event: unknown): boolean => event === trusted;
const seedConfig: AppConfig = {
  ...DEFAULT_APP_CONFIG,
  dataSources: { fredApiKey: 'secret-value-123' },
};

function createTestDeps(overrides: Partial<AppHandlerDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tutor-ipc-test-'));
  tempDirs.push(dir);
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify(seedConfig));
  const configStore = new ConfigStore(file, { logError: vi.fn() });
  configStore.load();
  const boardCommands = new BoardCommandBroker({ logError: vi.fn() });
  const deps: AppHandlerDeps = {
    configStore,
    boardCommands,
    ...unwiredChannels,
    ...overrides,
  };
  return deps;
}

function setup(
  handlersOverride?: InvokeHandlers,
  options?: { deps?: Partial<AppHandlerDeps>; logError?: (line: string) => void },
) {
  const deps = createTestDeps(options?.deps);
  const handlers = handlersOverride ?? createAppHandlers(deps);
  const ipc = fakeIpcMain();
  const logError = options?.logError ?? vi.fn();
  const dispose = registerIpcHandlers(ipc, handlers, isTrusted, { logError });
  const call = (channel: string, raw: unknown, event: unknown = trusted) => {
    const listener = ipc.handlers.get(channel);
    if (!listener) throw new Error(`no handler for ${channel}`);
    return Promise.resolve(listener(event, raw));
  };
  return { ipc, dispose, call, deps, logError };
}

describe('registerIpcHandlers', () => {
  it('registers exactly the invoke channels of the contract registry', () => {
    const { ipc, dispose } = setup();
    const invoke = Object.entries(ipcChannels)
      .filter(([, def]) => def.kind === 'invoke')
      .map(([name]) => name)
      .sort();
    expect([...ipc.handlers.keys()].sort()).toEqual(invoke);
    expect([...INVOKE_CHANNELS].sort()).toEqual(invoke);
    expect(ipc.handlers.has('app:event')).toBe(false);
    dispose();
    expect(ipc.handlers.size).toBe(0);
  });

  it('config:get returns the redacted config: no secret leaves main', async () => {
    const { call } = setup();
    const response = await call('config:get', {});
    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect(JSON.stringify(response)).not.toContain('secret-value-123');
    expect(response).toMatchObject({ dataSources: { hasFredApiKey: true } });
  });

  it('config:update persists changes, notifies listeners, and never returns raw secrets', async () => {
    const { call, deps } = setup();
    const onChange = vi.fn();
    deps.configStore.onChange(onChange);

    const response = await call('config:update', {
      patch: { theme: 'dark', dataSources: { fredApiKey: 'new-secret-value-456' } },
    });
    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect(response).toMatchObject({ theme: 'dark', dataSources: { hasFredApiKey: true } });
    expect(JSON.stringify(response)).not.toContain('new-secret-value-456');
    expect(deps.configStore.getConfig().dataSources.fredApiKey).toBe('new-secret-value-456');
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('config:update rejects invalid provider paths with invalid_path', async () => {
    const { call } = setup();
    await expect(
      call('config:update', {
        patch: { providers: { antigravity: { profileDir: '/nonexistent-tutor-profile-xyz' } } },
      }),
    ).rejects.toThrow(/invalid_path/);
  });

  it('rejects senders that are not the app page', async () => {
    const { call } = setup();
    await expect(call('config:get', {}, { trusted: false })).rejects.toThrow(/untrusted_sender/);
  });

  it('validates requests with zod before the handler runs', async () => {
    const handler = vi.fn(() => ({ accepted: true }));
    const deps = createTestDeps();
    const { call } = setup({
      ...createAppHandlers(deps),
      'board:command-result': handler,
    });
    await expect(call('config:get', { extra: 1 })).rejects.toThrow(/invalid_request/);
    await expect(call('board:command-result', { requestId: '' })).rejects.toThrow(
      /invalid_request/,
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('agent:prompt refuses image blocks from the renderer', async () => {
    const { call } = setup();
    const image = { type: 'image', mimeType: 'image/png', data: 'AAAA' };
    await expect(call('agent:prompt', { sessionId: 's1', blocks: [image] })).rejects.toThrow(
      /invalid_request/,
    );
  });

  it('agent:prompt and agent:cancel require a matching active sessionId', async () => {
    const agentPrompt = vi.fn(() => ({ stopReason: 'end_turn' as const }));
    const agentCancel = vi.fn(() => ({ cancelled: true }));
    let activeSessionId: string | null = 'session-active';

    const { call } = setup(undefined, {
      deps: {
        getActiveSessionId: () => activeSessionId,
        agentPrompt,
        agentCancel,
      },
    });

    await expect(
      call('agent:prompt', {
        sessionId: 'session-stale',
        blocks: [{ type: 'text', text: 'hi' }],
      }),
    ).rejects.toThrow(/invalid_session/);
    await expect(call('agent:cancel', { sessionId: 'session-stale' })).rejects.toThrow(
      /invalid_session/,
    );
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(agentCancel).not.toHaveBeenCalled();

    await expect(
      call('agent:prompt', {
        sessionId: 'session-active',
        blocks: [{ type: 'text', text: 'hi' }],
      }),
    ).resolves.toEqual({ stopReason: 'end_turn' });
    await expect(call('agent:cancel', { sessionId: 'session-active' })).resolves.toEqual({
      cancelled: true,
    });

    activeSessionId = null;
    await expect(call('agent:cancel', { sessionId: 'session-active' })).rejects.toThrow(
      /invalid_session/,
    );
  });

  it('board:command-result accepts only a pending requestId once', async () => {
    const { call, deps } = setup();
    const target = { send: vi.fn(), isDestroyed: () => false };
    const result = { ok: false as const, error: { code: 'internal' as const, message: 'x' } };

    const pending = deps.boardCommands.send(
      target,
      { method: 'snapshotFrame', input: { frameId: 'f1' } },
      { requestId: 'req-1' },
    );
    await expect(call('board:command-result', { requestId: 'req-1', result })).resolves.toEqual({
      accepted: true,
    });
    await expect(pending).resolves.toEqual(result);

    // Duplicate and unknown ids are rejected.
    await expect(call('board:command-result', { requestId: 'req-1', result })).resolves.toEqual({
      accepted: false,
    });
    await expect(
      call('board:command-result', { requestId: 'req-unknown', result }),
    ).resolves.toEqual({ accepted: false });
  });

  it('validates the handler response before it leaves main', async () => {
    const deps = createTestDeps();
    const { call } = setup({
      ...createAppHandlers(deps),
      'board:command-result': () => ({ accepted: 'yes' }) as unknown as { accepted: boolean },
    });
    await expect(
      call('board:command-result', {
        requestId: 'r1',
        result: { ok: false, error: { code: 'internal', message: 'x' } },
      }),
    ).rejects.toThrow(/invalid_response/);
  });

  it('masks non-IpcError exceptions from handlers and logs where they came from, not the message', async () => {
    const deps = createTestDeps();
    const logError = vi.fn();
    const { call } = setup(
      {
        ...createAppHandlers(deps),
        'lesson:stop': () => {
          throw new Error('secret database password leaked');
        },
      },
      { logError },
    );

    let caught: unknown;
    try {
      await call('lesson:stop', { lessonId: 'lesson-1' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(IpcError);
    expect((caught as IpcError).code).toBe('internal');
    expect((caught as Error).message).not.toContain('secret database password leaked');
    expect(logError).toHaveBeenCalledOnce();
    const line = String(logError.mock.calls[0]?.[0] ?? '');
    expect(line).not.toContain('secret database password leaked');
    expect(line).toMatch(/unhandled error in "lesson:stop": Error < .*ipc\.test\.ts:\d+:\d+/);
  });
});

describe('registerDropGrantHandler', () => {
  function drop(trusted: boolean) {
    const listeners: ((event: unknown, raw: unknown) => unknown)[] = [];
    const grant = vi.fn(() => []);
    registerDropGrantHandler(
      {
        handle: (_channel, listener) => void listeners.push(listener),
        removeHandler: () => undefined,
      },
      grant,
      () => trusted,
    );
    const call = (paths: string[]) => listeners[0]!({}, { paths }) as Promise<unknown>;
    return { call, grant };
  }

  it('refuses a sender that is not the app page before it looks at the paths', async () => {
    const { call, grant } = drop(false);
    await expect(call(['/home/s/a.pdf'])).rejects.toThrow('[untrusted_sender]');
    expect(grant).not.toHaveBeenCalled();
  });

  it('refuses more than 500 dropped files as a whole', async () => {
    const { call, grant } = drop(true);
    const paths = Array.from({ length: 501 }, (_, i) => `/home/s/${String(i)}.pdf`);
    await expect(call(paths)).rejects.toThrow('[course_limit]');
    expect(grant).not.toHaveBeenCalled();
    await call(paths.slice(1));
    expect(grant).toHaveBeenCalledOnce();
  });
});

describe('sendPush', () => {
  const syncDone = {
    type: 'sync_done',
    timestamp: '2026-12-22T10:00:00.000Z',
    downloadedCount: 2,
    updatedCount: 1,
  } as const;

  it('sends a valid payload after parsing (defaults filled in)', () => {
    const t = { send: vi.fn(), isDestroyed: () => false };
    expect(sendPush(t, 'app:event', syncDone)).toBe(true);
    expect(t.send).toHaveBeenCalledWith('app:event', {
      ...syncDone,
      missingTranscriptsCount: 0,
      deadlinesCount: 0,
      errorCount: 0,
    });
  });

  it('refuses an invalid payload and never sends it', () => {
    const t = { send: vi.fn(), isDestroyed: () => false };
    expect(() => sendPush(t, 'lesson:verdict', { lessonId: 1 } as never)).toThrow(IpcError);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('does nothing for a destroyed target', () => {
    const t = { send: vi.fn(), isDestroyed: () => true };
    const payload = {
      requestId: 'r1',
      command: { method: 'snapshotFrame', input: { frameId: 'f1' } },
    } as const;
    expect(sendPush(t, 'board:command', payload)).toBe(false);
    expect(t.send).not.toHaveBeenCalled();
  });
});
