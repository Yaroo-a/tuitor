import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigLoadFailedEvent,
  DEFAULT_APP_CONFIG,
  RedactedAppConfig,
  type AppEvent,
} from '@tutor/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardCommandBroker } from './board-command-broker.js';
import { unimplementedBoardSaveHandlers } from './board-save-handlers.js';
import { ConfigStore } from './config-store.js';
import { emitConfigLoadFailed, EventBus } from './event-bus.js';
import { createAppHandlers, lessonHostDeps, serviceHostAgentDeps } from './handlers.js';
import { IpcError } from './ipc.js';
import { unimplementedLessonControlHandlers } from './lesson-control-handlers.js';
import { unimplementedLessonHistoryHandlers } from './lesson-history-handlers.js';
import { LessonHostError } from './lesson-errors.js';
import { ServiceHostError } from './service-host.js';
import { TurnNotStartedError } from './session-turns.js';
import { unimplementedDataHandlers } from './data-handlers.js';
import { unimplementedMoodleHandlers } from './moodle-handlers.js';
import { unwiredChannels } from './test-support.js';

const tempDirs: string[] = [];
const fixedNow = () => new Date('2026-12-22T12:00:00.000Z');

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tutor-handlers-'));
  tempDirs.push(dir);
  return dir;
}

function setupConfigWiring(filePath: string) {
  const logError = vi.fn<(line: string) => void>();
  const configStore = new ConfigStore(filePath, { logError });
  const eventBus = new EventBus({ logError: () => undefined });
  const events: AppEvent[] = [];
  eventBus.on((event) => {
    events.push(event);
  });

  configStore.load();
  emitConfigLoadFailed(eventBus, configStore.getLoadError()?.code ?? null, fixedNow);

  const handlers = createAppHandlers({
    configStore,
    boardCommands: new BoardCommandBroker({ logError: () => undefined }),
    ...unwiredChannels,
  });

  return { configStore, events, handlers, logError };
}

function handlersWith(host: Parameters<typeof serviceHostAgentDeps>[0]) {
  const dir = mkdtempSync(join(tmpdir(), 'tutor-handlers-'));
  const configStore = new ConfigStore(join(dir, 'config.json'), { logError: () => undefined });
  configStore.load();
  const handlers = createAppHandlers({
    configStore,
    boardCommands: new BoardCommandBroker({ logError: () => undefined }),
    ...unwiredChannels,
    ...serviceHostAgentDeps(host, { cancelCheck: () => undefined }),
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

  it('rejects a foreign session id, maps host errors and a turn that never started to IpcError', async () => {
    let active: string | null = 's1';
    const host = {
      activeSessionId: () => active,
      prompt: vi.fn(() =>
        Promise.reject(new TurnNotStartedError('session_ended', 'the agent session has ended')),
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
    ).rejects.toThrow(/\[invalid_session\] the agent session has ended/);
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

describe('lesson history (CONTRACT-17)', () => {
  it('is refused as not implemented instead of looking empty', () => {
    const history = unimplementedLessonHistoryHandlers();
    expect(() => history['lesson:list']({ courseId: 'macro-1', limit: 20 })).toThrow(
      '[not_implemented]',
    );
    expect(() => history['lesson:open']({ lessonId: 'lesson-1' })).toThrow('[not_implemented]');
  });
});

describe('board save (CONTRACT-21)', () => {
  it('is refused as not implemented instead of looking saved or empty', () => {
    const board = unimplementedBoardSaveHandlers();
    const lessonId = 'lesson-1';
    expect(() => board['lesson:board-save']({ lessonId, json: '{}', skippedCount: 0 })).toThrow(
      '[not_implemented]',
    );
    expect(() => board['lesson:board-load']({ lessonId })).toThrow('[not_implemented]');
    expect(() => board['lesson:board-flushed']({ requestId: 'f-1', unsaved: false })).toThrow(
      '[not_implemented]',
    );
  });
});

describe('Moodle and external data (CONTRACT-14)', () => {
  it('are refused as not implemented instead of looking signed out or empty', () => {
    const moodle = unimplementedMoodleHandlers();
    const data = unimplementedDataHandlers();
    const calls = [
      () => moodle['moodle:status']({}),
      () => moodle['moodle:sign-in']({ registerLink: true }),
      () => moodle['moodle:paste-link']({}),
      () => moodle['moodle:cancel']({}),
      () => moodle['moodle:sign-out']({}),
      () => moodle['moodle:courses']({}),
      () => data['data:series']({ series: 'inflation', country: 'UA', years: [2022, 2024] }),
      () => data['data:image-search']({ query: 'market' }),
      () => data['data:image']({ imageId: 'img-1' }),
    ];
    for (const call of calls) expect(call).toThrow('[not_implemented]');
  });
});

describe('control of the lesson (CONTRACT-25)', () => {
  it('is refused as not implemented instead of looking done', () => {
    const control = unimplementedLessonControlHandlers();
    const lessonId = 'lesson-1';
    const calls = [
      () => control['lesson:leave-task']({ lessonId, taskId: 'task-1', frameId: 't3' }),
      () => control['lesson:next']({ lessonId, stageId: 'case', step: 2 }),
      () => control['lesson:skip-known']({ lessonId, stageId: 'case', step: null }),
      () => control['lesson:finish']({ lessonId }),
      () => control['lesson:resume']({ lessonId }),
      () => control['lesson:continue']({ lessonId }),
    ];
    for (const call of calls) expect(call).toThrow('[not_implemented]');
  });
});

describe('lesson:* handlers on the lesson host (SHELL-08)', () => {
  it('passes the request on and maps lesson errors to IPC codes', async () => {
    const response = { saved: false };
    const lessons = {
      start: vi.fn(() => Promise.reject(new LessonHostError('unknown_course', 'no such course'))),
      stopLesson: vi.fn(() => Promise.resolve(response)),
      check: vi.fn(() => Promise.reject(new LessonHostError('no_verdict', 'no verdict'))),
    };
    const deps = lessonHostDeps(lessons);
    await expect(deps.lessonStart({ courseId: 'macro-1' })).rejects.toMatchObject({
      name: 'IpcError',
      code: 'unknown_course',
      message: '[unknown_course] no such course',
    });
    await expect(deps.lessonStop({ lessonId: 'lesson-1' })).resolves.toEqual(response);
    expect(lessons.stopLesson).toHaveBeenCalledWith('lesson-1');
    const request = {
      ...{ lessonId: 'lesson-1', taskId: 'task-1', frameId: 't2' },
      ...{ confidence: 'unsure' as const, answer: null },
    };
    await expect(deps.lessonCheck(request)).rejects.toMatchObject({
      name: 'IpcError',
      message: '[no_verdict] no verdict',
    });
    expect(lessons.check).toHaveBeenCalledWith(request);
  });
});

describe('config load error wiring (SHELL-05)', () => {
  it('emits no event and omits loadError for a missing config file', async () => {
    const dir = makeTempDir();
    const { events, handlers, logError } = setupConfigWiring(join(dir, 'missing.json'));

    expect(events).toEqual([]);
    expect(logError).not.toHaveBeenCalled();

    const response = await handlers['config:get']({});
    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect('loadError' in response).toBe(false);
  });

  it('emits no event and omits loadError for a valid config file', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ ...DEFAULT_APP_CONFIG, theme: 'dark' }));

    const { events, handlers, logError } = setupConfigWiring(file);

    expect(events).toEqual([]);
    expect(logError).not.toHaveBeenCalled();

    const response = await handlers['config:get']({});
    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect(response.theme).toBe('dark');
    expect('loadError' in response).toBe(false);
  });

  it('reports invalid JSON without leaking path or raw message', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    const rawMarker = 'raw-json-secret-marker';
    writeFileSync(file, `{ "${rawMarker}": broken`);

    const { events, handlers, logError } = setupConfigWiring(file);
    const response = await handlers['config:get']({});
    // Repeated config:get must not re-emit the startup event.
    await handlers['config:get']({});

    expect(logError).toHaveBeenCalledOnce();
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toEqual({
      type: 'config_load_failed',
      timestamp: '2026-12-22T12:00:00.000Z',
      reason: 'config_invalid_json',
    });
    expect(ConfigLoadFailedEvent.safeParse(event).success).toBe(true);

    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect(response.loadError).toEqual({ reason: 'config_invalid_json' });
    expect(Object.keys(response.loadError ?? {})).toEqual(['reason']);

    for (const serialized of [JSON.stringify(event), JSON.stringify(response)]) {
      expect(serialized).not.toContain(file);
      expect(serialized).not.toContain(dir);
      expect(serialized).not.toContain(rawMarker);
      expect(serialized).not.toContain('not valid JSON');
      expect(serialized).not.toContain('backupWritten');
    }
  });

  it('reports schema mismatch without leaking path, field paths, message, or secrets', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    const secret = 'super-secret-fred-key-xyz';
    writeFileSync(
      file,
      JSON.stringify({
        board: { x11Compat: 'yes' },
        dataSources: { fredApiKey: secret },
      }),
    );

    const { events, handlers, logError } = setupConfigWiring(file);
    const response = await handlers['config:get']({});

    expect(logError).toHaveBeenCalledOnce();
    expect(logError.mock.calls[0]?.[0] ?? '').not.toContain(secret);
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toEqual({
      type: 'config_load_failed',
      timestamp: '2026-12-22T12:00:00.000Z',
      reason: 'config_invalid_schema',
    });
    expect(ConfigLoadFailedEvent.safeParse(event).success).toBe(true);

    expect(RedactedAppConfig.safeParse(response).success).toBe(true);
    expect(response.loadError).toEqual({ reason: 'config_invalid_schema' });
    expect(Object.keys(response.loadError ?? {})).toEqual(['reason']);

    for (const serialized of [JSON.stringify(event), JSON.stringify(response)]) {
      expect(serialized).not.toContain(file);
      expect(serialized).not.toContain(dir);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain('board.x11Compat');
      expect(serialized).not.toContain('config file is invalid');
      expect(serialized).not.toContain('backupWritten');
    }
  });

  it('reports unreadable config and keeps loadError after a failed backup/update', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    // A directory makes readFileSync and copyFileSync fail with EISDIR on all platforms and UIDs.
    mkdirSync(file);

    const { events, handlers, logError } = setupConfigWiring(file);

    expect(logError).toHaveBeenCalledOnce();
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toEqual({
      type: 'config_load_failed',
      timestamp: '2026-12-22T12:00:00.000Z',
      reason: 'config_unreadable',
    });
    expect(ConfigLoadFailedEvent.safeParse(event).success).toBe(true);

    const before = await handlers['config:get']({});
    expect(RedactedAppConfig.safeParse(before).success).toBe(true);
    expect(before.loadError).toEqual({ reason: 'config_unreadable' });
    for (const serialized of [JSON.stringify(event), JSON.stringify(before)]) {
      expect(serialized).not.toContain(file);
      expect(serialized).not.toContain(dir);
      expect(serialized).not.toContain('not readable');
      expect(serialized).not.toContain('EISDIR');
      expect(serialized).not.toContain('backupWritten');
    }

    await expect(
      Promise.resolve().then(() => handlers['config:update']({ patch: { theme: 'dark' } })),
    ).rejects.toThrow(/\[config_error\]/);

    const after = await handlers['config:get']({});
    expect(after.loadError).toEqual({ reason: 'config_unreadable' });
    expect(events).toHaveLength(1);
  });

  it('clears loadError on successful config:update and omits it from both responses', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    writeFileSync(file, '{ invalid json');

    const { events, handlers } = setupConfigWiring(file);
    expect((await handlers['config:get']({})).loadError).toEqual({
      reason: 'config_invalid_json',
    });

    const updated = await handlers['config:update']({ patch: { theme: 'dark' } });
    expect(RedactedAppConfig.safeParse(updated).success).toBe(true);
    expect(updated.theme).toBe('dark');
    expect('loadError' in updated).toBe(false);

    const after = await handlers['config:get']({});
    expect(RedactedAppConfig.safeParse(after).success).toBe(true);
    expect(after.theme).toBe('dark');
    expect('loadError' in after).toBe(false);
    expect(events).toHaveLength(1);
  });

  it('keeps loadError after a rejected patch or read-only backup failure', async () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    writeFileSync(file, '{ invalid json');

    const { handlers } = setupConfigWiring(file);

    await expect(
      Promise.resolve().then(() =>
        handlers['config:update']({
          patch: { providers: { antigravity: { profileDir: join(dir, 'missing-profile') } } },
        }),
      ),
    ).rejects.toThrow(/\[invalid_path\]/);
    expect((await handlers['config:get']({})).loadError).toEqual({
      reason: 'config_invalid_json',
    });

    if (
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      process.getuid() !== 0
    ) {
      chmodSync(dir, 0o500);
      try {
        await expect(
          Promise.resolve().then(() => handlers['config:update']({ patch: { theme: 'dark' } })),
        ).rejects.toThrow(/\[config_error\]/);
        expect((await handlers['config:get']({})).loadError).toEqual({
          reason: 'config_invalid_json',
        });
      } finally {
        chmodSync(dir, 0o700);
      }
    }
  });
});
