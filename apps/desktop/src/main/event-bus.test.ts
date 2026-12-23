import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigLoadFailedEvent } from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBridge, type IpcRendererLike } from '../preload/bridge.js';
import { BoardCommandBroker } from './board-command-broker.js';
import { ConfigStore, type ConfigLoadErrorCode } from './config-store.js';
import { emitConfigLoadFailed, EventBus } from './event-bus.js';
import { createAppHandlers } from './handlers.js';
import { IpcError, registerIpcHandlers, type IpcMainLike } from './ipc.js';
import { unwiredChannels } from './test-support.js';

type RendererListener = (event: unknown, ...args: unknown[]) => void;
type MainListener = (event: unknown, ...args: unknown[]) => unknown;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakePair() {
  const rendererListeners = new Map<string, Set<RendererListener>>();
  const mainHandlers = new Map<string, MainListener>();
  const trustedEvent = { trusted: true };

  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => {
      mainHandlers.set(channel, listener);
    },
    removeHandler: (channel) => {
      mainHandlers.delete(channel);
    },
  };

  const ipcRenderer: IpcRendererLike = {
    invoke: (channel, ...args) => {
      const handler = mainHandlers.get(channel);
      if (!handler) return Promise.reject(new Error(`no handler registered for "${channel}"`));
      return Promise.resolve(handler(trustedEvent, args[0]));
    },
    on: (channel, listener) => {
      let set = rendererListeners.get(channel);
      if (!set) {
        set = new Set();
        rendererListeners.set(channel, set);
      }
      set.add(listener);
    },
    removeListener: (channel, listener) => {
      rendererListeners.get(channel)?.delete(listener);
    },
  };

  let destroyed = false;
  const webContents = {
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true;
    },
    send: (channel: string, payload: unknown) => {
      for (const listener of rendererListeners.get(channel) ?? []) {
        listener({ sender: 'electron-ipc-event' }, payload);
      }
    },
  };

  return { ipcMain, mainHandlers, ipcRenderer, webContents, trustedEvent };
}

const syncDone = {
  type: 'sync_done' as const,
  timestamp: '2026-12-22T10:00:00.000Z',
  downloadedCount: 3,
  updatedCount: 1,
};

const taskCorrect = {
  type: 'task_correct' as const,
  timestamp: '2026-12-22T10:01:00.000Z',
  courseId: 'macro-1',
  lessonId: 'lesson-1',
  taskId: 'task-1',
  conceptId: 'concept-1',
  checkedBy: 'code' as const,
  confidence: 'confident' as const,
  attempt: 1,
  hintLevel: 'none' as const,
};

describe('EventBus', () => {
  it('validates events, fills schema defaults, supports typed subscriptions, and isolates listener errors', () => {
    const logError = vi.fn();
    const bus = new EventBus({ logError });
    const all: unknown[] = [];
    const onlySync: unknown[] = [];

    const offAll = bus.on(() => {
      throw new Error('listener boom');
    });
    bus.on((event) => all.push(event));
    const offSync = bus.onType('sync_done', (event) => onlySync.push(event));

    const emitted = bus.emit(syncDone);
    expect(emitted).toEqual({
      ...syncDone,
      missingTranscriptsCount: 0,
      deadlinesCount: 0,
      errorCount: 0,
    });
    expect(all).toEqual([emitted]);
    expect(onlySync).toEqual([emitted]);
    expect(logError).toHaveBeenCalledOnce();

    offSync();
    offAll();
    bus.emit(taskCorrect);
    expect(onlySync).toHaveLength(1);
    expect(all).toHaveLength(2);
    expect(logError).toHaveBeenCalledOnce();
  });

  it('rejects invalid AppEvent payloads before dispatching', () => {
    const bus = new EventBus({ logError: vi.fn() });
    const listener = vi.fn();
    bus.on(listener);
    expect(() => bus.emit({ type: 'unknown_event' } as never)).toThrow(IpcError);
    expect(listener).not.toHaveBeenCalled();
  });

  it('relays main -> renderer over app:event to the preload bridge and stops after detach or destroy', () => {
    const { ipcRenderer, webContents } = createFakePair();
    const bus = new EventBus({ logError: vi.fn() });
    const bridge = createBridge(ipcRenderer, 'linux');
    const received = vi.fn();

    const detach = bus.attachPushTarget(webContents);
    const offBridge = bridge.on('app:event', received);

    bus.emit(syncDone);
    expect(received).toHaveBeenCalledTimes(1);
    expect(received.mock.calls[0]).toEqual([
      {
        ...syncDone,
        missingTranscriptsCount: 0,
        deadlinesCount: 0,
        errorCount: 0,
      },
    ]);

    webContents.destroy();
    bus.emit(taskCorrect);
    expect(received).toHaveBeenCalledTimes(1);

    detach();
    offBridge();
  });

  it('renderer -> main works via allowed invoke commands while forged app:event emissions are rejected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tutor-bus-roundtrip-'));
    tempDirs.push(dir);

    const { ipcMain, mainHandlers, ipcRenderer, trustedEvent } = createFakePair();
    const configStore = new ConfigStore(join(dir, 'config.json'), { logError: vi.fn() });
    configStore.load();
    const onConfigChange = vi.fn();
    configStore.onChange(onConfigChange);

    const boardCommands = new BoardCommandBroker({ logError: vi.fn() });
    registerIpcHandlers(
      ipcMain,
      createAppHandlers({
        configStore,
        boardCommands,
        ...unwiredChannels,
      }),
      (event) => event === trustedEvent,
    );

    const bridge = createBridge(ipcRenderer, 'linux');

    // Allowed renderer -> main command reaches main's ConfigStore listener.
    const updated = await bridge.invoke('config:update', { patch: { theme: 'dark' } });
    expect(updated.theme).toBe('dark');
    expect(onConfigChange).toHaveBeenCalledOnce();

    // Renderer cannot forge domain events on app:event (main-only per ADR 0010).
    expect(mainHandlers.has('app:event')).toBe(false);
    await expect(bridge.invoke('app:event' as never, taskCorrect as never)).rejects.toThrow(
      /not_invoke_channel/,
    );
  });
});

describe('emitConfigLoadFailed (SHELL-05)', () => {
  const fixedNow = () => new Date('2026-12-22T12:00:00.000Z');

  it('does nothing when there is no load error code', () => {
    const bus = new EventBus({ logError: vi.fn() });
    const listener = vi.fn();
    bus.on(listener);

    expect(emitConfigLoadFailed(bus, null, fixedNow)).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });

  it('emits config_load_failed once with reason only for each error code', () => {
    const codes: readonly ConfigLoadErrorCode[] = [
      'config_unreadable',
      'config_invalid_json',
      'config_invalid_schema',
    ];
    for (const code of codes) {
      const bus = new EventBus({ logError: vi.fn() });
      const listener = vi.fn();
      bus.on(listener);

      const emitted = emitConfigLoadFailed(bus, code, fixedNow);
      expect(listener).toHaveBeenCalledOnce();
      expect(emitted).toEqual({
        type: 'config_load_failed',
        timestamp: '2026-12-22T12:00:00.000Z',
        reason: code,
      });
      expect(Object.keys(emitted ?? {}).sort()).toEqual(['reason', 'timestamp', 'type']);
      expect(ConfigLoadFailedEvent.safeParse(emitted).success).toBe(true);
    }
  });
});
