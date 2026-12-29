// Real files and the real database; only a failing disk is made up.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppConfig, parseIpcResponse } from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryLogger } from '../logger.js';
import { openStorage, type StorageHandle } from '../storage.js';
import { diskOps, type DiskOps } from './board-files.js';
import { BoardFlush } from './board-flush.js';
import { createLessonBoardHandlers } from './handlers.js';
import { LessonBoards } from './lesson-boards.js';
import { createLessonRows } from './lesson-rows.js';

const require_ = createRequire(import.meta.url);
const migrationsDir = join(dirname(require_.resolve('@tutor/contracts')), 'db', 'migrations');

let root: string;
let userData: string;
let library: string;
const storages: StorageHandle[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tutor-boards-'));
  userData = join(root, 'user');
  library = join(root, 'books');
  mkdirSync(library);
});
afterEach(() => {
  for (const storage of storages.splice(0)) storage.close();
  rmSync(root, { recursive: true, force: true });
});

const COURSES = [
  { id: 'macro', title: 'Macro' },
  { id: 'law', title: 'Law' },
];

/** The app after a (re)start. */
function app(
  options: {
    library?: string | null;
    ops?: Partial<DiskOps>;
    db?: boolean;
    maxChars?: number;
  } = {},
) {
  const at = options.library === undefined ? library : options.library;
  const config = AppConfig.parse({ courses: COURSES, ...(at === null ? {} : { libraryPath: at }) });
  const logger = createMemoryLogger();
  const storage = openStorage({ userDataDir: userData, migrationsDir, config, logger });
  storages.push(storage);
  const state = { db: options.db ?? true, config };
  const boards = new LessonBoards({
    userDataDir: userData,
    getConfig: () => state.config,
    rows: () => (state.db && storage.db.open ? createLessonRows(storage.db) : null),
    logger,
    ops: { ...diskOps, ...options.ops },
    ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
  });
  boards.appStarted();
  const start = (id = 'l1', startedAt = '2026-12-29T10:00:00.000Z', courseId = 'macro') =>
    boards.lessonStarted({
      ...{ id, courseId, startedAt, title: `Topic ${id}` },
      ...{ templateId: 'default', stageId: 'case', providerId: 'antigravity' },
    });
  const save = (json: string, lessonId = 'l1') => boards.save({ lessonId, json, skippedCount: 0 });
  const load = (copy?: 'current' | 'previous', lessonId = 'l1') =>
    boards.load({ lessonId, ...(copy ? { copy } : {}) });
  return { boards, logger, storage, state, start, save, load };
}

const libraryDir = () => join(library, 'macro', 'lessons');
const fallbackDir = () => join(userData, 'library', 'macro', 'lessons');
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const text = (dir: string, name: string) => readFileSync(join(dir, name), 'utf8');
const SAVED = { saved: true };
const failing = (code = 'ENOSPC') => Promise.reject(Object.assign(new Error('disk'), { code }));

/** One saved lesson with a current ("2") and a previous ("1") copy, then a restart. */
async function savedTwice() {
  const first = app();
  first.start();
  expect(await first.save('1')).toEqual(SAVED);
  expect(await first.save('2')).toEqual(SAVED);
  first.boards.lessonEnded('l1');
}

describe('saving and reopening', () => {
  it('keeps the board and the copy before it over a restart', async () => {
    await savedTwice();
    const { load, boards } = app();
    expect(await load()).toEqual({ state: 'loaded', json: '2', hasPrevious: true });
    expect(await load('previous')).toEqual({ state: 'loaded', json: '1', hasPrevious: false });
    expect(names(libraryDir())).toEqual(['l1.board.json', 'l1.board.previous.json']);
    const { lessons } = await boards.list({ courseId: 'macro', limit: 20 });
    expect(lessons).toHaveLength(1);
  });

  it('answers a lesson without a board and an unknown one', async () => {
    const { start, load, save } = app();
    start();
    expect(await load()).toEqual({ state: 'none' });
    expect(await load(undefined, 'other')).toEqual({ state: 'unknown_lesson' });
    expect(await save('1', 'other')).toEqual({ saved: false, reason: 'unknown_lesson' });
    expect(names(libraryDir())).toEqual([]);
  });

  it('saves after the lesson was stopped', async () => {
    const { start, save, boards } = app();
    start();
    boards.lessonEnded('l1');
    expect(await save('1')).toEqual(SAVED);
  });

  it('refuses a board over the limit and logs what the board left out', async () => {
    const { start, save, boards, logger } = app({ maxChars: 5 });
    start();
    expect(await save('123456')).toEqual({ saved: false, reason: 'too_large' });
    await boards.save({ lessonId: 'l1', json: '12345', skippedCount: 3 });
    expect(logger.lines.join('\n')).toContain('3 elements left out');
    writeFileSync(join(libraryDir(), 'l1.board.json'), 'щ'.repeat(6));
    expect(await app({ maxChars: 5 }).load()).toEqual({ state: 'too_large', hasPrevious: false });
  });

  it('writes saves in order and skips one that a newer one has overtaken', async () => {
    const written: string[] = [];
    const { start, save } = app({
      ops: {
        open: async (path, flags, mode) => {
          const handle = await diskOps.open(path, flags, mode);
          const write = handle.writeFile.bind(handle);
          handle.writeFile = (data, options) => {
            written.push(data as string);
            return write(data, options);
          };
          return handle;
        },
      },
    });
    start();
    const all = [save('1'), save('2'), save('3')];
    expect(await Promise.all(all)).toEqual([SAVED, SAVED, SAVED]);
    expect(written.at(-1)).toBe('3');
    expect(written).not.toContain('2');
    expect(text(libraryDir(), 'l1.board.json')).toBe('3');
  });
});

describe('a file the page has not opened', () => {
  it('checks both locations even before the first save of a running lesson', async () => {
    const { start, save, load } = app();
    start();
    expect(await load()).toEqual({ state: 'none' });
    mkdirSync(fallbackDir(), { recursive: true });
    writeFileSync(join(fallbackDir(), 'l1.board.json'), 'restored');
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(await load()).toMatchObject({ state: 'loaded', json: 'restored' });
    expect(await save('edited')).toEqual(SAVED);
    expect(names(libraryDir())).toEqual([]);
    expect(text(fallbackDir(), 'l1.board.json')).toBe('edited');
  });

  it('a failed reopen revokes the earlier permission to overwrite the file', async () => {
    await savedTwice();
    const { save, load } = app();
    expect(await load()).toMatchObject({ state: 'loaded' });
    writeFileSync(join(libraryDir(), 'l1.board.json'), '');
    expect(await load()).toEqual({ state: 'damaged', hasPrevious: true });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(text(libraryDir(), 'l1.board.previous.json')).toBe('1');
    expect(await load('previous')).toMatchObject({ state: 'loaded', json: '1' });
    expect(await save('recovered')).toEqual(SAVED);
  });

  it('is not overwritten until the page loads it, and again after a reload', async () => {
    await savedTwice();
    const { save, load, boards } = app();
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    await load();
    expect(await save('3')).toEqual(SAVED);
    boards.pageLoaded();
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(text(libraryDir(), 'l1.board.json')).toBe('3');
  });

  it('a save sent before a reload counts for the page that sent it', async () => {
    const { start, save, boards } = app();
    start();
    await save('1');
    const last = save('2');
    boards.pageLoaded();
    expect(boards.pageUsed).toBe(false);
    expect(await last).toEqual(SAVED);
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
  });

  it('is kept aside when the older copy was opened instead, and the older copy stays', async () => {
    await savedTwice();
    const { save, load } = app();
    await load();
    await load('previous');
    expect(await save('1+')).toEqual(SAVED);
    expect(text(libraryDir(), 'l1.board.json')).toBe('1+');
    expect(text(libraryDir(), 'l1.board.previous.json')).toBe('1');
    expect(text(libraryDir(), 'l1.board.refused-1.json')).toBe('2');
    // From here on it is an ordinary board again.
    await save('1++');
    expect(text(libraryDir(), 'l1.board.previous.json')).toBe('1+');
    // A second refused file does not replace the first.
    await load('previous');
    await save('x');
    expect(text(libraryDir(), 'l1.board.refused-1.json')).toBe('2');
    expect(text(libraryDir(), 'l1.board.refused-2.json')).toBe('1++');
  });

  it.each([
    ['empty', ''],
    ['not text', Buffer.from([0xff, 0xfe, 0x00])],
  ])('is damaged when it is %s, and nothing is written over it', async (_name, content) => {
    await savedTwice();
    const file = join(libraryDir(), 'l1.board.json');
    writeFileSync(file, content);
    const { save, load } = app();
    expect(await load()).toEqual({ state: 'damaged', hasPrevious: true });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(readFileSync(file)).toEqual(Buffer.from(content));
  });

  it('is damaged, not absent, when only the older copy is left', async () => {
    await savedTwice();
    rmSync(join(libraryDir(), 'l1.board.json'));
    const { save, load } = app();
    expect(await load()).toEqual({ state: 'damaged', hasPrevious: true });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(await load('previous')).toEqual({ state: 'loaded', json: '1', hasPrevious: false });
    expect(await save('1+')).toEqual(SAVED);
    expect(text(libraryDir(), 'l1.board.previous.json')).toBe('1');
  });
});

describe('a disk that fails', () => {
  const steps: [string, Partial<DiskOps>][] = [
    ['open', { open: () => failing() }],
    [
      'write',
      {
        open: async (path, flags, mode) => {
          const handle = await diskOps.open(path, flags, mode);
          handle.writeFile = async () => {
            await handle.write('half');
            return failing();
          };
          return handle;
        },
      },
    ],
    ['copy', { copyFile: () => failing() }],
    ['rename', { rename: () => failing('EPERM') }],
    [
      'last rename',
      {
        rename: (from, to) =>
          String(from).endsWith('board.json.tmp') ? failing('EPERM') : diskOps.rename(from, to),
      },
    ],
  ];

  it.each(steps)('at "%s" leaves the board as it was', async (_step, broken) => {
    await savedTwice();
    const ops: Partial<DiskOps> = {};
    const { save, load } = app({ ops: proxied(ops) });
    await load();
    Object.assign(ops, broken);
    expect(await save('3')).toEqual({ saved: false, reason: 'write_failed' });
    expect(text(libraryDir(), 'l1.board.json')).toBe('2');
    expect(['1', '2']).toContain(text(libraryDir(), 'l1.board.previous.json'));
    expect(names(libraryDir())).toEqual(['l1.board.json', 'l1.board.previous.json']);
    for (const key of Object.keys(ops)) delete ops[key as keyof DiskOps];
    expect(await save('3')).toEqual(SAVED);
    expect(text(libraryDir(), 'l1.board.json')).toBe('3');
  });

  it('puts a refused file back when the new one cannot take its place', async () => {
    await savedTwice();
    const { save, load } = app({ ops: steps[4]![1] });
    await load('previous');
    expect(await save('1+')).toEqual({ saved: false, reason: 'write_failed' });
    expect(text(libraryDir(), 'l1.board.json')).toBe('2');
    expect(names(libraryDir())).toEqual(['l1.board.json', 'l1.board.previous.json']);
  });

  it('leaves no file of a first save, so the next one is not refused', async () => {
    const ops: Partial<DiskOps> = {};
    const { start, save, load } = app({ library: null, ops: proxied(ops) });
    start();
    for (const [, broken] of [steps[0]!, steps[1]!, steps[3]!]) {
      Object.assign(ops, broken);
      expect(await save('1')).toEqual({ saved: false, reason: 'write_failed' });
      expect(names(fallbackDir())).toEqual([]);
      for (const key of Object.keys(ops)) delete ops[key as keyof DiskOps];
    }
    expect(await load()).toEqual({ state: 'none' });
    expect(await save('1')).toEqual(SAVED);
  });

  it('a file that cannot be read is not "no board"', async () => {
    await savedTwice();
    const { save, load } = app({ ops: { readFile: () => failing('EIO') } });
    expect(await load()).toEqual({ state: 'read_failed', hasPrevious: true });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    const blind = app({ ops: { stat: () => failing('EACCES') } });
    expect(await blind.load()).toEqual({ state: 'read_failed', hasPrevious: false });
    expect(await blind.save('blank')).toEqual({ saved: false, reason: 'write_failed' });
    expect(text(libraryDir(), 'l1.board.json')).toBe('2');
  });

  it('logs no paths and no board', async () => {
    const { start, save, logger } = app({ ops: { open: () => failing() } });
    start();
    await save('secret answer');
    expect(logger.lines.join('\n')).not.toContain('secret');
    expect(logger.lines.filter((line) => line.includes('board')).join('\n')).not.toContain(root);
  });
});

/** `ops` that can change during a test. */
function proxied(ops: Partial<DiskOps>): DiskOps {
  return new Proxy(diskOps, {
    ownKeys: () => Reflect.ownKeys(diskOps),
    get: (_t, key: keyof DiskOps) =>
      ((...args: unknown[]) =>
        ((ops[key] ?? diskOps[key]) as (...a: unknown[]) => unknown)(...args)) as never,
  });
}

describe('two places', () => {
  it('without a library boards are saved under userData and stay there', async () => {
    const before = app({ library: null });
    before.start();
    await before.save('1');
    expect(names(fallbackDir())).toEqual(['l1.board.json']);

    const { load, save, start } = app();
    expect(await load()).toEqual({ state: 'loaded', json: '1', hasPrevious: false });
    await save('2');
    expect(text(fallbackDir(), 'l1.board.json')).toBe('2');
    start('l2');
    await save('new', 'l2');
    expect(names(libraryDir())).toEqual(['l2.board.json']);
  });

  it('with files in both the library decides and the other one is not touched', async () => {
    await savedTwice();
    mkdirSync(fallbackDir(), { recursive: true });
    writeFileSync(join(fallbackDir(), 'l1.board.json'), 'other');
    const { load, save } = app();
    expect(await load()).toMatchObject({ json: '2' });
    await save('3');
    expect(text(libraryDir(), 'l1.board.json')).toBe('3');
    expect(text(fallbackDir(), 'l1.board.json')).toBe('other');
  });

  it('a library that is away is not taken for a lesson without a board', async () => {
    await savedTwice();
    const away = join(root, 'away');
    const { load, save, boards } = app({ library: null });
    renameSync(library, away);
    expect(await load()).toEqual({ state: 'read_failed', hasPrevious: false });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    const { lessons } = await boards.list({ courseId: 'macro', limit: 5 });
    expect(lessons[0]).toMatchObject({ hasSavedBoard: true });
  });

  it('a library lost during the lesson does not split the board in two', async () => {
    const { start, save } = app();
    start();
    await save('1');
    renameSync(library, join(root, 'away'));
    expect(await save('2')).toEqual({ saved: false, reason: 'write_failed' });
    expect(existsSync(library)).toBe(false);
    expect(names(fallbackDir())).toEqual([]);
    renameSync(join(root, 'away'), library);
    expect(await save('2')).toEqual(SAVED);
    expect(text(libraryDir(), 'l1.board.json')).toBe('2');
  });

  it('a new board goes under userData when the library is away', async () => {
    const { start, save, load } = app();
    renameSync(library, join(root, 'away'));
    start();
    expect(await save('1')).toEqual(SAVED);
    expect(existsSync(library)).toBe(false);
    expect(await load()).toMatchObject({ json: '1' });
    expect(names(fallbackDir())).toEqual(['l1.board.json']);
  });
});

describe('a library folder that has disappeared', () => {
  it('is not created again at start, so a new board goes under userData', async () => {
    await savedTwice();
    renameSync(library, `${library}-away`);
    const { start, save, load, logger } = app();
    expect(existsSync(library)).toBe(false);
    const line = logger.lines.find((l) => l.includes('the library folder is not there'));
    expect(line).toContain('boards of new lessons go to the app data folder');
    expect(line).not.toContain(root);
    expect(await load()).toEqual({ state: 'read_failed', hasPrevious: false });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    start('l2');
    expect(await save('new', 'l2')).toEqual(SAVED);
    expect(existsSync(library)).toBe(false);
    expect(names(fallbackDir())).toEqual(['l2.board.json']);

    // Connected again: the old board is as it was, the new one stays where it is.
    renameSync(`${library}-away`, library);
    const back = app();
    expect(await back.load()).toMatchObject({ state: 'loaded', json: '2' });
    expect(await back.load(undefined, 'l2')).toMatchObject({ state: 'loaded', json: 'new' });
  });

  it('an empty folder in its place gets no blank board instead of a saved one', async () => {
    await savedTwice();
    renameSync(library, `${library}-away`);
    mkdirSync(library);
    const { save, load } = app();
    expect(await load()).toEqual({ state: 'read_failed', hasPrevious: false });
    expect(await save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(names(libraryDir())).toEqual([]);
  });
});

it.each(['l1.board.json.tmp', 'l1.board.previous.json.tmp'])(
  'a leftover link in place of %s is replaced, not followed',
  async (name) => {
    await savedTwice();
    const other = join(root, 'other.txt');
    writeFileSync(other, 'mine');
    try {
      symlinkSync(other, join(libraryDir(), name));
    } catch {
      return; // Windows without the right to make links.
    }
    const { save, load } = app();
    await load();
    expect(await save('3')).toEqual(SAVED);
    expect(readFileSync(other, 'utf8')).toBe('mine');
    expect(text(libraryDir(), 'l1.board.json')).toBe('3');
    expect(text(libraryDir(), 'l1.board.previous.json')).toBe('2');
    expect(names(libraryDir())).toEqual(['l1.board.json', 'l1.board.previous.json']);
  },
);

it('the new text is on disk before it takes the place of the old one', async () => {
  await savedTwice();
  const steps: string[] = [];
  const { save, load } = app({
    ops: {
      open: async (path, flags, mode) => {
        const handle = await diskOps.open(path, flags, mode);
        const sync = handle.sync.bind(handle);
        handle.sync = () => {
          if (String(path).endsWith('board.json.tmp')) steps.push('sync');
          return sync();
        };
        return handle;
      },
      rename: (from, to) => {
        if (String(from).endsWith('board.json.tmp')) steps.push('rename');
        return diskOps.rename(from, to);
      },
    },
  });
  await load();
  expect(await save('3')).toEqual(SAVED);
  expect(steps).toEqual(['sync', 'rename']);
});

describe('the lesson table', () => {
  it('lists the lessons of a course, newest first', async () => {
    const { start, save, boards } = app();
    start('l1', '2026-12-28T10:00:00.000Z');
    start('l2', '2026-12-29T10:00:00.000Z');
    start('l3', '2026-12-29T11:00:00.000Z', 'law');
    await save('1', 'l1');
    boards.lessonEnded('l1');
    const listed = await boards.list({ courseId: 'macro', limit: 20 });
    expect(parseIpcResponse('lesson:list', listed).ok).toBe(true);
    expect(listed.lessons).toEqual([
      expect.objectContaining({ lessonId: 'l2', hasSavedBoard: false, state: 'unfinished' }),
      {
        ...{ lessonId: 'l1', courseId: 'macro', title: 'Topic l1' },
        ...{ startedAt: '2026-12-28T10:00:00.000Z', endedAt: null },
        ...{ state: 'unfinished', currentStage: { id: 'case' }, hasSavedBoard: true },
      },
    ]);
    expect((await boards.list({ courseId: 'macro', limit: 1 })).lessons).toHaveLength(1);
    const opened = await boards.open('l1');
    expect(parseIpcResponse('lesson:open', opened).ok).toBe(true);
    const handlers = createLessonBoardHandlers(boards, new BoardFlush(createMemoryLogger()), {
      boardSaved: () => undefined,
    });
    await expect(handlers['lesson:open']({ lessonId: 'nope' })).rejects.toThrow('[no_lesson]');
  });

  it('writes `paused` on stop and for a lesson that a crash cut off', () => {
    const { start, boards, storage } = app();
    const status = (id: string) =>
      storage.db.prepare('SELECT status FROM lessons WHERE id = ?').pluck().get(id);
    start('l1');
    start('l2');
    boards.lessonEnded('l1');
    expect([status('l1'), status('l2')]).toEqual(['paused', 'active']);
    boards.appStarted();
    expect(status('l2')).toBe('paused');
  });

  it('records the saved file when the database returns at stop, before a restart', async () => {
    const { start, save, boards, state } = app({ db: false });
    start();
    expect(await save('1')).toEqual(SAVED);
    state.db = true;
    boards.lessonEnded('l1');
    renameSync(library, join(root, 'away'));
    const restarted = app();
    expect(await restarted.load()).toEqual({ state: 'read_failed', hasPrevious: false });
    expect(await restarted.save('blank')).toEqual({ saved: false, reason: 'not_opened' });
    expect(names(fallbackDir())).toEqual([]);
  });

  it('a database that is away does not stop a save; the row comes later', async () => {
    const { start, save, boards, state } = app({ db: false });
    start();
    expect(await save('1')).toEqual(SAVED);
    await expect(boards.list({ courseId: 'macro', limit: 5 })).rejects.toThrow();
    state.db = true;
    await save('2');
    const { lessons } = await boards.list({ courseId: 'macro', limit: 5 });
    expect(lessons[0]).toMatchObject({ lessonId: 'l1', hasSavedBoard: true });
  });
});
