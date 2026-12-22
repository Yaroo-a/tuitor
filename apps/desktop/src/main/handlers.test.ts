import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BoardCommandBroker } from './board-command-broker.js';
import { ConfigStore } from './config-store.js';
import { createAppHandlers, serviceHostAgentDeps } from './handlers.js';
import { IpcError } from './ipc.js';
import { ServiceHostError } from './service-host.js';

function handlersWith(host: Parameters<typeof serviceHostAgentDeps>[0]) {
  const dir = mkdtempSync(join(tmpdir(), 'tutor-handlers-'));
  const configStore = new ConfigStore(join(dir, 'config.json'), { logError: () => undefined });
  configStore.load();
  const handlers = createAppHandlers({
    configStore,
    boardCommands: new BoardCommandBroker({ logError: () => undefined }),
    ...serviceHostAgentDeps(host),
  });
  return { handlers, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe('agent:* handlers on the service host (SHELL-03)', () => {
  it('runs prompt/cancel on the active session', async () => {
    const host = {
      activeSessionId: () => 's1',
      prompt: vi.fn(() => Promise.resolve({ stopReason: 'end_turn' as const })),
      cancel: vi.fn(() => Promise.resolve({ cancelled: true })),
    };
    const { handlers, cleanup } = handlersWith(host);
    const blocks = [{ type: 'text' as const, text: 'Поясни' }];
    await expect(handlers['agent:prompt']({ sessionId: 's1', blocks })).resolves.toEqual({
      stopReason: 'end_turn',
    });
    expect(host.prompt).toHaveBeenCalledWith('s1', blocks);
    await expect(handlers['agent:cancel']({ sessionId: 's1' })).resolves.toEqual({
      cancelled: true,
    });
    cleanup();
  });

  it('rejects a foreign session id, maps host errors and a busy turn to IpcError', async () => {
    let active: string | null = 's1';
    const host = {
      activeSessionId: () => active,
      prompt: vi.fn(() =>
        Promise.reject(new Error('a turn is already in progress in this session')),
      ),
      cancel: vi.fn(() =>
        Promise.reject(new ServiceHostError('no_session', 'no such agent session')),
      ),
    };
    const { handlers, cleanup } = handlersWith(host);
    const blocks = [{ type: 'text' as const, text: 'x' }];
    await expect(
      Promise.resolve().then(() => handlers['agent:prompt']({ sessionId: 'other', blocks })),
    ).rejects.toThrow(/\[invalid_session\]/);
    await expect(
      Promise.resolve().then(() => handlers['agent:prompt']({ sessionId: 's1', blocks })),
    ).rejects.toThrow(/\[invalid_request\] a turn is already in progress/);
    const cancelError = await Promise.resolve()
      .then(() => handlers['agent:cancel']({ sessionId: 's1' }))
      .catch((e: unknown) => e);
    expect(cancelError).toBeInstanceOf(IpcError);
    expect((cancelError as IpcError).code).toBe('invalid_session');
    active = null;
    await expect(
      Promise.resolve().then(() => handlers['agent:cancel']({ sessionId: 's1' })),
    ).rejects.toThrow(/\[invalid_session\]/);
    cleanup();
  });
});
