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
  it('sends every dropped file, so that main can refuse too many', async () => {
    const { ipc } = fakeIpcRenderer({ grants: [] });
    const files = Array.from({ length: 501 }, (_, i) => new File([], `${String(i)}.pdf`));
    const bridge = createBridge(ipc, 'linux', (file) => `/home/s/${file.name}`);
    await bridge.grantDroppedFiles(files);
    const [, request] = ipc.invoke.mock.calls[0] as unknown as [string, { paths: string[] }];
    expect(request.paths).toHaveLength(501);
  });

  it('turns dropped files into grants; the page never gets a path', async () => {
    const grants = [{ grantId: 'g1', kind: 'files' as const, label: 'a.pdf' }];
    const { ipc } = fakeIpcRenderer({ grants });
    const files = [new File([], 'a.pdf'), new File([], 'made-by-script')];
    const paths = new Map([[files[0], '/home/s/a.pdf']]);
    const bridge = createBridge(ipc, 'linux', (file) => paths.get(file) ?? '');
    await expect(bridge.grantDroppedFiles(files)).resolves.toEqual(grants);
    expect(ipc.invoke).toHaveBeenCalledWith('source:grant-drop', { paths: ['/home/s/a.pdf'] });
    await expect(bridge.grantDroppedFiles([files[1]!])).resolves.toEqual([]);
    const strict = createBridge(ipc, 'linux', (file) => {
      if (!(file instanceof File)) throw new TypeError('not a File');
      return paths.get(file) ?? '';
    });
    for (const forged of ['/etc/passwd', ['/etc/passwd'], { path: '/etc/passwd' }, [{}]]) {
      await expect(strict.grantDroppedFiles(forged as File[])).resolves.toEqual([]);
    }
    expect(ipc.invoke).toHaveBeenCalledOnce();
    await expect(bridge.invoke('source:grant-drop' as 'config:get', {})).rejects.toThrow(
      '[unknown_channel]',
    );
  });

  it('exposes only platform, invoke, on and grantDroppedFiles', () => {
    const { ipc } = fakeIpcRenderer();
    expect(Object.keys(createBridge(ipc, 'linux')).sort()).toEqual([
      'grantDroppedFiles',
      'invoke',
      'on',
      'platform',
    ]);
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
