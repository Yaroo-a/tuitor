import { DEFAULT_APP_CONFIG, redactConfigSecrets } from '@tutor/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createBridge, type IpcRendererLike } from './bridge.js';

type Listener = (event: unknown, ...args: unknown[]) => void;

function fakeIpcRenderer(response: unknown = redactConfigSecrets(DEFAULT_APP_CONFIG)) {
  const listeners = new Map<string, Set<Listener>>();
  const ipc = {
    invoke: vi.fn((_channel: string, ..._args: unknown[]) => Promise.resolve(response)),
    on: vi.fn((channel: string, listener: Listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)?.add(listener);
    }),
    removeListener: vi.fn((channel: string, listener: Listener) => {
      listeners.get(channel)?.delete(listener);
    }),
  } satisfies IpcRendererLike;
  const emit = (channel: string, payload: unknown) => {
    for (const l of listeners.get(channel) ?? []) l({ sender: 'ipc-event' }, payload);
  };
  return { ipc, emit, listeners };
}

describe('createBridge', () => {
  it('exposes only platform, invoke and on', () => {
    const { ipc } = fakeIpcRenderer();
    expect(Object.keys(createBridge(ipc, 'linux')).sort()).toEqual(['invoke', 'on', 'platform']);
  });

  it('invoke: validated request goes out, validated response comes back', async () => {
    const { ipc } = fakeIpcRenderer();
    const config = await createBridge(ipc, 'linux').invoke('config:get', {});
    expect(ipc.invoke).toHaveBeenCalledWith('config:get', {});
    expect(config.theme).toBe('system');
  });

  it('invoke: rejects unknown and push channels without touching IPC', async () => {
    const { ipc } = fakeIpcRenderer();
    const bridge = createBridge(ipc, 'linux');
    await expect(bridge.invoke('fs:read' as never, {} as never)).rejects.toThrow(/unknown_channel/);
    await expect(bridge.invoke('__proto__' as never, {} as never)).rejects.toThrow(
      /unknown_channel/,
    );
    await expect(bridge.invoke('app:event' as never, {} as never)).rejects.toThrow(
      /not_invoke_channel/,
    );
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it('invoke: an invalid request never reaches main (no images from the renderer)', async () => {
    const { ipc } = fakeIpcRenderer();
    const bridge = createBridge(ipc, 'linux');
    const image = { type: 'image', mimeType: 'image/png', data: 'AAAA' };
    await expect(
      bridge.invoke('agent:prompt', { sessionId: 's1', blocks: [image] } as never),
    ).rejects.toThrow(/invalid_request/);
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it('invoke: a malformed response from main is rejected', async () => {
    const { ipc } = fakeIpcRenderer({ nope: true });
    await expect(createBridge(ipc, 'linux').invoke('config:get', {})).rejects.toThrow(
      /invalid_response/,
    );
  });

  it('on: delivers validated payloads without the Electron event; unsubscribe works', () => {
    const { ipc, emit, listeners } = fakeIpcRenderer();
    const bridge = createBridge(ipc, 'linux');
    const listener = vi.fn();
    const off = bridge.on('board:command', listener);
    const payload = {
      requestId: 'r1',
      command: { method: 'snapshotFrame', input: { frameId: 'f1' } },
    };
    emit('board:command', payload);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]).toEqual([payload]);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    emit('board:command', { requestId: 'r2' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();

    off();
    expect(listeners.get('board:command')?.size).toBe(0);
  });

  it('on: only push channels', () => {
    const { ipc } = fakeIpcRenderer();
    const bridge = createBridge(ipc, 'linux');
    expect(() => bridge.on('config:get' as never, () => undefined)).toThrow(/not a push channel/);
    expect(ipc.on).not.toHaveBeenCalled();
  });
});
