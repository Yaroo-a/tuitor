import type { IpcRequest } from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryLogger } from '../logger.js';
import { BoardFlush } from './board-flush.js';
import { LastSave } from './last-save.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const asked: string[] = [];
  const page = {
    send: (_channel: string, payload: unknown) =>
      asked.push((payload as IpcRequest<'lesson:board-flush'>).requestId),
    isDestroyed: () => false,
  };
  const boards = {
    pageUsed: true,
    pageLoaded: vi.fn(),
    idle: vi.fn(() => Promise.resolve()),
  };
  const flush = new BoardFlush(createMemoryLogger(), 1000);
  const lastSave = new LastSave({ boards, flush, getPage: () => page, timeoutMs: 1000 });
  let onClose: (event: { preventDefault(): void }) => void = () => undefined;
  let closed = false;
  const win = {
    on: (_event: 'close', listener: typeof onClose) => (onClose = listener),
    isDestroyed: () => closed,
    close: () => {
      let prevented = false;
      onClose({ preventDefault: () => (prevented = true) });
      if (!prevented) closed = true;
    },
  };
  const quitting = { now: false };
  lastSave.guardClose(win, () => quitting.now);
  const answer = (unsaved: boolean) => flush.answer({ requestId: asked.at(-1)!, unsaved });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { asked, boards, flush, lastSave, win, quitting, answer, settle, isClosed: () => closed };
}

describe('closing the window', () => {
  it('waits for the last save, asked for once', async () => {
    const t = setup();
    t.win.close();
    t.win.close();
    expect(t.asked).toHaveLength(1);
    expect(t.isClosed()).toBe(false);
    expect(t.answer(false)).toEqual({ accepted: true });
    await t.settle();
    expect(t.isClosed()).toBe(true);
    expect(t.boards.idle).toHaveBeenCalled();
    expect(t.answer(false)).toEqual({ accepted: false });
  });

  it('stays open once when changes are not saved, then closes', async () => {
    const t = setup();
    t.win.close();
    t.answer(true);
    await t.settle();
    expect(t.isClosed()).toBe(false);
    t.win.close();
    t.answer(true);
    await t.settle();
    expect(t.isClosed()).toBe(true);
  });

  it('a silent page or a hung disk does not hold it for ever', async () => {
    const t = setup();
    t.boards.idle.mockReturnValue(new Promise(() => undefined));
    t.win.close();
    await vi.advanceTimersByTimeAsync(1999);
    expect(t.isClosed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.isClosed()).toBe(true);
  });

  it('does not wait for a page without a board, for a dead one, or after the quit has asked', async () => {
    const unused = setup();
    unused.boards.pageUsed = false;
    unused.win.close();
    expect(unused.isClosed()).toBe(true);

    const dead = setup();
    dead.win.close();
    dead.lastSave.pageChanged();
    await dead.settle();
    expect(dead.isClosed()).toBe(true);

    const quit = setup();
    quit.quitting.now = true;
    quit.win.close();
    expect(quit.isClosed()).toBe(true);
    expect([...unused.asked, ...quit.asked]).toEqual([]);
  });
});

it('the quit waits for saves of a page that is gone', async () => {
  const t = setup();
  t.boards.pageUsed = false;
  let end = () => {};
  t.boards.idle.mockReturnValue(new Promise((resolve) => (end = resolve)));
  const done = vi.fn();
  void t.lastSave.run().then(done);
  await t.settle();
  expect(done).not.toHaveBeenCalled();
  end();
  await t.settle();
  expect(done).toHaveBeenCalledWith('saved');
});
