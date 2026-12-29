import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLifecycle } from './app-lifecycle.js';
import { BoardFlush } from './lessons/board-flush.js';
import { LastSave } from './lessons/last-save.js';
import { createMemoryLogger } from './logger.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** The real `LastSave` and `BoardFlush`; the app, the window and the page are stand-ins. */
function setup() {
  const steps: string[] = [];
  const step = (name: string) => vi.fn(() => void steps.push(name));
  const asyncStep = (name: string) => vi.fn(() => Promise.resolve(void steps.push(name)));
  const asked: string[] = [];
  const page = {
    send: (_channel: string, payload: unknown) => {
      asked.push((payload as { requestId: string }).requestId);
      steps.push('board-flush');
    },
    isDestroyed: () => false,
  };
  const logger = createMemoryLogger();
  const boards = { pageUsed: true, pageLoaded: vi.fn(), idle: () => Promise.resolve() };
  const flush = new BoardFlush(logger, 1000);
  const lastSave = new LastSave({ boards, flush, getPage: () => page });

  const state = { exited: false, closed: false };
  let beforeQuit: (event: { preventDefault(): void }) => void = () => undefined;
  const allowed = (listener: typeof beforeQuit) => {
    let prevented = false;
    listener({ preventDefault: () => (prevented = true) });
    return !prevented;
  };
  const app = {
    on: (_event: 'before-quit', listener: typeof beforeQuit) => (beforeQuit = listener),
    quit: () => {
      if (allowed(beforeQuit)) state.exited = true;
    },
  };
  const deps = {
    app,
    host: { start: asyncStep('host.start'), shutdown: asyncStep('host.shutdown') },
    courses: { start: step('courses.start'), stop: asyncStep('courses.stop') },
    lessons: { stop: asyncStep('lessons.stop') },
    boards: { appStarted: step('boards.appStarted') },
    lastSave,
    boardCommands: { dispose: step('boardCommands.dispose') },
    externalTools: { stop: step('externalTools.stop') },
    logger,
    timeoutMs: 1000,
  };
  const lifecycle = new AppLifecycle(deps);
  const listeners = new Map<string, (...args: never[]) => void>();
  const on = (event: string, listener: (...args: never[]) => void) =>
    void listeners.set(event, listener);
  const win = {
    on,
    webContents: { on },
    isDestroyed: () => state.closed,
    close: () => {
      if (allowed(listeners.get('close') as unknown as typeof beforeQuit)) {
        state.closed = true;
        fire('closed');
      }
    },
  };
  const fire = (event: string, ...args: unknown[]) =>
    (listeners.get(event) as unknown as (...args: unknown[]) => void)(...args);
  lifecycle.watchWindow(win);
  const answer = (unsaved: boolean) => flush.answer({ requestId: asked.at(-1)!, unsaved });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    ...{ lifecycle, deps, steps, asked, logger, boards, state },
    app,
    win,
    fire,
    answer,
    settle,
  };
}

const SHUTDOWN = [
  'boardCommands.dispose',
  'externalTools.stop',
  'courses.stop',
  'lessons.stop',
  'host.shutdown',
];

it('starts the database before what reads it', async () => {
  const t = setup();
  await t.lifecycle.start();
  expect(t.steps).toEqual(['host.start', 'boards.appStarted', 'courses.start']);
});

describe('quitting', () => {
  it('saves the board, stops what writes, closes the database, then exits', async () => {
    const t = setup();
    t.app.quit();
    await t.settle();
    expect(t.steps).toEqual(['board-flush']);
    t.answer(false);
    await t.settle();
    expect(t.steps).toEqual(['board-flush', ...SHUTDOWN]);
    expect(t.state.exited).toBe(true);
  });

  it.each(['courses', 'lessons'] as const)('closes the database when %s fail', async (name) => {
    const t = setup();
    t.deps[name].stop.mockRejectedValue(new Error('no'));
    t.app.quit();
    t.answer(false);
    await t.settle();
    expect(t.deps.host.shutdown).toHaveBeenCalledOnce();
    expect(t.state.exited).toBe(true);
    expect(t.logger.lines.join('\n')).toContain(`${name} did not stop cleanly`);
  });

  it('exits although a part hangs', async () => {
    const t = setup();
    t.deps.lessons.stop.mockReturnValue(new Promise(() => undefined));
    t.app.quit();
    t.answer(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(t.state.exited).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.state.exited).toBe(true);
  });

  it('is called off once by unsaved changes; everything keeps running', async () => {
    const t = setup();
    t.app.quit();
    t.answer(true);
    await t.settle();
    expect(t.state.exited).toBe(false);
    expect(t.steps).toEqual(['board-flush']);
    t.app.quit();
    t.answer(true);
    await t.settle();
    expect(t.state.exited).toBe(true);
  });

  it('by a signal is not held by unsaved changes, but still saves', async () => {
    const t = setup();
    t.lifecycle.signalled();
    expect(t.asked).toHaveLength(1);
    t.answer(true);
    await t.settle();
    expect(t.state.exited).toBe(true);
    expect(t.deps.host.shutdown).toHaveBeenCalledOnce();
  });

  it('keeps the page until it has answered, also when the window is closed meanwhile', async () => {
    const t = setup();
    t.app.quit();
    t.win.close();
    t.app.quit();
    expect(t.state.closed).toBe(false);
    expect(t.asked).toHaveLength(1);
    t.answer(false);
    await t.settle();
    expect(t.state).toEqual({ closed: true, exited: true });
    expect(t.deps.host.shutdown).toHaveBeenCalledOnce();
  });

  it('does not keep the window once the page has answered', async () => {
    const t = setup();
    t.deps.host.shutdown.mockReturnValue(new Promise(() => undefined));
    t.app.quit();
    t.answer(false);
    await t.settle();
    t.win.close();
    expect(t.state.closed).toBe(true);
  });
});

describe('the window', () => {
  it('closes after the last save and ends the lesson', async () => {
    const t = setup();
    t.win.close();
    expect(t.state.closed).toBe(false);
    t.answer(false);
    await t.settle();
    expect(t.state.closed).toBe(true);
    expect(t.steps).toEqual(['board-flush', 'lessons.stop', 'boardCommands.dispose']);
  });

  it.each([
    ['a reload', 'did-navigate', []],
    ['a crash', 'render-process-gone', [{}, { reason: 'crashed' }]],
  ])('%s forgets the page and ends its lesson', async (_name, event, args) => {
    const t = setup();
    t.deps.lessons.stop.mockRejectedValue(new Error('no'));
    t.fire(event, ...args);
    await t.settle();
    expect(t.boards.pageLoaded).toHaveBeenCalledOnce();
    expect(t.deps.lessons.stop).toHaveBeenCalledOnce();
    expect(t.deps.boardCommands.dispose).toHaveBeenCalledOnce();
  });
});
