import {
  DEFAULT_APP_CONFIG,
  RedactedAppConfig,
  ipcChannels,
  type AppConfig,
} from '@tutor/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createSkeletonHandlers } from './handlers.js';
import {
  INVOKE_CHANNELS,
  IpcError,
  registerIpcHandlers,
  sendPush,
  type InvokeHandlers,
  type IpcMainLike,
} from './ipc.js';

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

const trusted = { trusted: true };
const isTrusted = (event: unknown): boolean => event === trusted;
const config: AppConfig = {
  ...DEFAULT_APP_CONFIG,
  dataSources: { fredApiKey: 'secret-value-123' },
};

function setup(handlers: InvokeHandlers = createSkeletonHandlers(() => config)) {
  const ipc = fakeIpcMain();
  const dispose = registerIpcHandlers(ipc, handlers, isTrusted);
  const call = (channel: string, raw: unknown, event: unknown = trusted) => {
    const listener = ipc.handlers.get(channel);
    if (!listener) throw new Error(`no handler for ${channel}`);
    return Promise.resolve(listener(event, raw));
  };
  return { ipc, dispose, call };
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

  it('rejects senders that are not the app page', async () => {
    const { call } = setup();
    await expect(call('config:get', {}, { trusted: false })).rejects.toThrow(/untrusted_sender/);
  });

  it('validates requests with zod before the handler runs', async () => {
    const handler = vi.fn(() => ({ accepted: true }));
    const { call } = setup({
      ...createSkeletonHandlers(() => config),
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

  it('validates the handler response before it leaves main', async () => {
    const { call } = setup({
      ...createSkeletonHandlers(() => config),
      'board:command-result': () => ({ accepted: 'yes' }) as unknown as { accepted: boolean },
    });
    await expect(
      call('board:command-result', {
        requestId: 'r1',
        result: { ok: false, error: { code: 'internal', message: 'x' } },
      }),
    ).rejects.toThrow(/invalid_response/);
  });

  it('skeleton stubs: board:command-result rejects unknown ids, the rest are not implemented', async () => {
    const { call } = setup();
    await expect(
      call('board:command-result', {
        requestId: 'r1',
        result: { ok: false, error: { code: 'internal', message: 'x' } },
      }),
    ).resolves.toEqual({ accepted: false });
    await expect(call('agent:cancel', { sessionId: 's1' })).rejects.toThrow(/not_implemented/);
    await expect(call('config:update', { patch: {} })).rejects.toThrow(/SHELL-02/);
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
