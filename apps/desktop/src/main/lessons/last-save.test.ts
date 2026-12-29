import type { IpcRequest } from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryLogger } from '../logger.js';
import { BoardFlush } from './board-flush.js';
import { createLessonBoardHandlers } from './handlers.js';
import { LastSave } from './last-save.js';
import type { LessonBoards } from './lesson-boards.js';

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
  const hasLeft = { now: false };
  lastSave.guardClose(win, () => hasLeft.now);
  const answer = (unsaved: boolean) => flush.answer({ requestId: asked.at(-1)!, unsaved });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { asked, boards, flush, lastSave, win, hasLeft, answer, settle, isClosed: () => closed };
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

  it('stays open again for changes that failed after a save', async () => {
    const t = setup();
    const save = vi.fn().mockResolvedValue({ saved: true });
    const handlers = createLessonBoardHandlers(
      { save } as unknown as LessonBoards,
      t.flush,
      t.lastSave,
    );
    const closeUnsaved = async () => {
      t.win.close();
      t.answer(true);
      await t.settle();
      return t.isClosed();
    };
    const request = { lessonId: 'l1', json: '{}', skippedCount: 0 };
    expect(await closeUnsaved()).toBe(false);
    await handlers['lesson:board-save'](request);
    expect(await closeUnsaved()).toBe(false);
    // A refused save is not one: the same changes are still not on disk.
    save.mockResolvedValue({ saved: false, reason: 'write_failed' });
    await handlers['lesson:board-save'](request);
    expect(await closeUnsaved()).toBe(true);
  });

  it('lets go the second time although the page saves something during every flush', async () => {
    const t = setup();
    for (const closed of [false, true]) {
      t.win.close();
      t.lastSave.boardSaved();
      t.answer(true);
      await t.settle();
      expect(t.isClosed()).toBe(closed);
    }
  });

  // Whatever happens while main waits, closing twice in a row closes. All sequences of up to three
  // events during each of the two flushes.
  it('never holds twice in a row', async () => {
    const events = {
      saved: (t: ReturnType<typeof setup>) => t.lastSave.boardSaved(),
      unsaved: (t: ReturnType<typeof setup>) => t.answer(true),
      done: (t: ReturnType<typeof setup>) => t.answer(false),
      reload: (t: ReturnType<typeof setup>) => t.lastSave.pageChanged(),
      close: (t: ReturnType<typeof setup>) => t.win.close(),
      time: (t: ReturnType<typeof setup>) => t.settle(),
    };
    const names = Object.keys(events) as (keyof typeof events)[];
    let sequences: (keyof typeof events)[][] = [[]];
    const all = [...sequences];
    for (let length = 1; length <= 3; length++) {
      sequences = sequences.flatMap((s) => names.map((name) => [...s, name]));
      all.push(...sequences);
    }
    const ends = [
      ['saved', 'unsaved'],
      ['unsaved', 'saved'],
      ['unsaved', 'reload'],
    ] as const;
    for (const first of all) {
      for (const second of ends) {
        const t = setup();
        for (const during of [first, second]) {
          if (t.isClosed()) break;
          // The disk is slow, so events also come between the answer and the end of the flush.
          let written = () => {};
          t.boards.idle.mockReturnValue(new Promise((resolve) => (written = resolve)));
          t.win.close();
          for (const name of during) await events[name](t);
          written();
          await vi.advanceTimersByTimeAsync(2000);
        }
        expect(t.isClosed(), `${first.join()} / ${second.join()}`).toBe(true);
      }
    }
  });

  it('stays open again on a new page', async () => {
    const t = setup();
    t.win.close();
    t.answer(true);
    await t.settle();
    t.lastSave.pageChanged();
    t.win.close();
    t.answer(true);
    await t.settle();
    expect(t.isClosed()).toBe(false);
  });

  it.each([true, false])('waits with a quit that is asking, unsaved: %s', async (unsaved) => {
    const t = setup();
    const quit = t.lastSave.mayLeave();
    t.win.close();
    expect(t.isClosed()).toBe(false);
    expect(t.asked).toHaveLength(1);
    t.answer(unsaved);
    expect(await quit).toBe(!unsaved);
    await t.settle();
    expect(t.isClosed()).toBe(!unsaved);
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
    quit.hasLeft.now = true;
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
  void t.lastSave.mayLeave().then(done);
  await t.settle();
  expect(done).not.toHaveBeenCalled();
  end();
  await t.settle();
  expect(done).toHaveBeenCalledWith(true);
});
