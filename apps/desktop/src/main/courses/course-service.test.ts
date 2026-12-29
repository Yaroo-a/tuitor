// The course service behind the real IPC host, config store, database and migrations; only the
// system dialog and the source adapters are fake. Everything lives in a temporary directory.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AppConfig,
  DROP_GRANT_CHANNEL,
  type CourseView,
  type IpcInvokeChannelName,
  type IpcRequest,
  type IpcResponse,
  type SourceStatePayload,
} from '@tutor/contracts';
import { MaterialRepository } from '@tutor/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../config-store.js';
import { createCourseHandlers } from '../course-handlers.js';
import { EventBus } from '../event-bus.js';
import { registerDropGrantHandler, registerIpcHandlers, type InvokeHandlers } from '../ipc.js';
import { createMemoryLogger } from '../logger.js';
import { openStorage, type StorageHandle } from '../storage.js';
import { CourseService, type CourseServiceDeps } from './course-service.js';
import { SourceSyncError, type SourceAdapter, type SourceAdapters } from './source-adapter.js';

const require_ = createRequire(import.meta.url);
const migrationsDir = join(dirname(require_.resolve('@tutor/contracts')), 'db', 'migrations');

let dir: string;
let libraryPath: string;
let folder: string;
const open: (() => void | Promise<void>)[] = [];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tutor-courses-')));
  libraryPath = join(dir, 'library');
  folder = join(dir, 'student-folder');
  mkdirSync(libraryPath);
  mkdirSync(folder);
});

afterEach(async () => {
  while (open.length > 0) await open.pop()!();
  rmSync(dir, { recursive: true, force: true });
});

const nothing = { added: [], updated: [], removed: [], skipped: [] };

interface SetupOptions {
  readonly adapters?: SourceAdapters;
  readonly config?: unknown;
  /** Written to the config file as is. */
  readonly file?: string;
  readonly abortTimeoutMs?: number;
}

function setup(options: SetupOptions = {}) {
  const file = join(dir, 'config.json');
  if (options.file !== undefined) writeFileSync(file, options.file);
  else if (!existsSync(file)) {
    writeFileSync(file, JSON.stringify(options.config ?? { libraryPath }));
  }
  const logger = createMemoryLogger();
  const config = new ConfigStore(file, { logError: (line) => logger.error('config', line) });
  config.load();
  const storage: StorageHandle = openStorage({
    userDataDir: dir,
    migrationsDir,
    config: config.getConfig(),
    logger,
  });
  const states: SourceStatePayload[] = [];
  const bus = new EventBus();
  const events: unknown[] = [];
  bus.on((event) => events.push(event));
  const pickPaths = vi.fn<CourseServiceDeps['pickPaths']>(() => Promise.resolve([folder]));
  const service = new CourseService({
    config,
    db: () => (storage.db.open ? storage.db : null),
    pickPaths,
    adapters: options.adapters ?? {},
    pushState: (state) => states.push(state),
    emitEvent: (event) => void bus.emit(event),
    logger,
    ...(options.abortTimeoutMs === undefined ? {} : { abortTimeoutMs: options.abortTimeoutMs }),
  });
  open.push(async () => {
    await service.stop();
    storage.close();
  });

  const listeners = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      listeners.set(channel, listener);
    },
    removeHandler: () => undefined,
  };
  const lessonCourses = new Set<string>();
  const handlers = createCourseHandlers(service, (id) => lessonCourses.has(id));
  registerIpcHandlers(ipcMain, handlers as InvokeHandlers, () => true, {
    logError: (line) => logger.error('ipc', line),
  });
  registerDropGrantHandler(
    ipcMain,
    (paths) => service.grantDropped(paths),
    () => true,
  );
  const call = <C extends IpcInvokeChannelName>(channel: C, request: IpcRequest<C>) =>
    listeners.get(channel)!({}, request) as Promise<IpcResponse<C>>;
  const drop = (...paths: string[]) =>
    listeners.get(DROP_GRANT_CHANNEL)!({}, { paths }) as Promise<{
      grants: { grantId: string }[];
    }>;

  const createCourse = async (title = 'Macro'): Promise<CourseView> =>
    (await call('course:create', { title })).course;
  const addLink = async (courseId: string, name: string): Promise<string> => {
    const source = { kind: 'link' as const, url: `https://example.org/${name}` };
    const { course } = await call('source:add', { courseId, source });
    return course.sources.at(-1)!.id;
  };
  const addFolder = async (courseId: string): Promise<string> => {
    const [grant] = (await drop(folder)).grants;
    const source = { kind: 'folder' as const, grantId: grant!.grantId };
    return (await call('source:add', { courseId, source })).course.sources.at(-1)!.id;
  };
  const written = () => AppConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
  const idle = () => vi.waitFor(() => expect(events.length).toBeGreaterThan(0));

  return {
    ...{ file, config, storage, service, logger, states, events, pickPaths },
    ...{ call, drop, createCourse, addLink, addFolder, written, idle, lessonCourses },
  };
}

describe('courses', () => {
  it('a new course is there at once: config, row, folders, list', async () => {
    const t = setup();
    const course = await t.createCourse('Macroeconomics');
    expect(t.written().courses.map((c) => c.id)).toEqual([course.id]);
    expect(t.config.getConfig().courses[0]!.title).toBe('Macroeconomics');
    expect(t.storage.db.prepare('SELECT title FROM courses').pluck().all()).toEqual([
      'Macroeconomics',
    ]);
    expect(existsSync(join(libraryPath, course.id, 'slides'))).toBe(true);
    expect((await t.call('course:list', {})).courses).toEqual([course]);
  });

  it('has its row without a library', async () => {
    const t = setup({ config: {} });
    await t.createCourse();
    expect(t.storage.db.prepare('SELECT count(*) FROM courses').pluck().get()).toBe(1);
  });

  it('names a Moodle source; an old one gets its name when it is added again', async () => {
    const courses = [{ id: 'old', title: 'Old', moodleCourseId: '7' }];
    const t = setup({ config: { libraryPath, courses } });
    const add = async (title?: string) => {
      const source = { kind: 'moodle' as const, moodleCourseId: '7', ...(title && { title }) };
      return (await t.call('source:add', { courseId: 'old', source })).course.sources;
    };
    expect((await add())[0]).not.toHaveProperty('title');
    expect(await add('Macro')).toMatchObject([{ id: 'moodle', label: '7', title: 'Macro' }]);
    expect(await add()).toMatchObject([{ title: 'Macro' }]);
    expect(t.written().courses[0]!.sources).toMatchObject([
      { moodleCourseId: '7', title: 'Macro' },
    ]);
  });

  it('keeps the plant the student chose until it is given back', async () => {
    const t = setup();
    const { course } = await t.call('course:create', { title: 'Macro', plant: 'fern' });
    expect(course.plant).toBe('fern');
    await t.call('course:update', { courseId: course.id, title: 'Micro' });
    expect(t.written().courses[0]).toMatchObject({ title: 'Micro', plant: 'fern' });
    const back = await t.call('course:update', { courseId: course.id, plant: null });
    expect(back.course).not.toHaveProperty('plant');
    expect(t.written().courses[0]).not.toHaveProperty('plant');
  });

  it('keeps changes made at the same time', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    await Promise.all([
      t.call('course:update', { courseId: id, title: 'Micro' }),
      t.call('course:update', { courseId: id, color: '#112233' }),
      t.addLink(id, 'a'),
      t.call('course:create', { title: 'Second' }),
      t.addLink(id, 'b'),
      t.call('course:archive', { courseId: id, archived: true }),
    ]);
    const [first, second] = t.written().courses;
    expect(first).toMatchObject({ title: 'Micro', color: '#112233', archived: true });
    expect(first!.sources).toHaveLength(2);
    expect(second!.title).toBe('Second');
    expect(t.storage.db.prepare('SELECT title FROM courses ORDER BY title').pluck().all()).toEqual([
      'Micro',
      'Second',
    ]);
  });

  it('updates the syllabus and deadlines and clears the syllabus', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    const manualDeadlines = [
      { id: 'exam', title: 'Exam', kind: 'final' as const, dueDate: '2027-01-20' },
    ];
    const set = await t.call('course:update', {
      courseId: id,
      syllabusPath: 'syllabus.pdf',
      manualDeadlines,
    });
    expect(set.course.syllabusPath).toBe('syllabus.pdf');
    expect(set.course.deadlines).toEqual([{ ...manualDeadlines[0], source: 'manual' }]);
    const cleared = await t.call('course:update', { courseId: id, syllabusPath: null });
    expect(cleared.course.syllabusPath).toBeUndefined();
  });

  it('refuses to delete a course: during its lesson, and always until SHELL-16', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    const other = await t.createCourse('Other');
    const before = readFileSync(t.file, 'utf8');
    t.lessonCourses.add(id);
    const remove = (courseId: string) => t.call('course:delete', { courseId, keepFiles: false });
    await expect(remove(id)).rejects.toThrow('[lesson_active]');
    await expect(remove(other.id)).rejects.toThrow('[not_implemented]');
    expect(readFileSync(t.file, 'utf8')).toBe(before);
    expect(existsSync(join(libraryPath, id, 'slides'))).toBe(true);
  });

  it('refuses with course error codes', async () => {
    // One short of the limit, from the file: fifty creations are slow on Windows.
    const courses = Array.from({ length: 48 }, (_, n) => ({ id: `c${String(n)}`, title: 'C' }));
    const t = setup({ config: { libraryPath, courses } });
    await expect(t.call('course:update', { courseId: 'none' })).rejects.toThrow('[unknown_course]');
    await expect(t.call('material:list', { courseId: 'none' })).rejects.toThrow('[unknown_course]');
    const { id } = await t.createCourse();
    await expect(
      t.call('source:update', { courseId: id, sourceId: 'none', autosync: true }),
    ).rejects.toThrow('[unknown_source]');
    await expect(
      t.call('material:update', { courseId: id, path: 'a.pdf', hidden: true }),
    ).rejects.toThrow('[unknown_material]');
    await t.createCourse();
    await expect(t.createCourse()).rejects.toThrow('[course_limit]');
  });

  it('writes the old Moodle field as a source, and removing it does not bring it back', async () => {
    const courses = [{ id: 'old', title: 'Old', moodleCourseId: '7' }];
    const t = setup({ config: { libraryPath, courses } });
    t.service.start();
    const [course] = (await t.call('course:list', {})).courses;
    expect(course!.sources.map((s) => [s.id, s.kind])).toEqual([['moodle', 'moodle']]);
    await t.call('source:remove', { courseId: 'old', sourceId: 'moodle', files: 'keep' });
    expect(t.written().courses[0]!.moodleCourseId).toBeUndefined();
    expect((await t.call('course:list', {})).courses[0]!.sources).toEqual([]);
  });

  it('backs up an invalid config file before the first write', async () => {
    const broken = '{ "courses": 5 }';
    const t = setup({ file: broken });
    await t.createCourse();
    expect(readFileSync(`${t.file}.bak`, 'utf8')).toBe(broken);
    expect(t.written().courses).toHaveLength(1);
  });
});

describe('grants and paths', () => {
  it('adds a picked folder once, and the renderer sees only its name', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    const { grants } = await t.call('source:pick', { kind: 'folder' });
    expect(t.pickPaths).toHaveBeenCalledWith('folder');
    expect(grants).toEqual([
      { grantId: expect.any(String) as string, kind: 'folder', label: 'student-folder' },
    ]);
    const source = { kind: 'folder' as const, grantId: grants[0]!.grantId };
    const { course } = await t.call('source:add', { courseId: id, source });
    expect(course.sources[0]).toMatchObject({ label: 'student-folder', status: 'never' });
    expect(t.written().courses[0]!.sources![0]).toMatchObject({ path: folder });
    expect(JSON.stringify([grants, course, t.states])).not.toContain(dir);
    await expect(t.call('source:add', { courseId: id, source })).rejects.toThrow('[invalid_grant]');
  });

  it('takes dropped files; the same files twice are one source', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    const files = [join(folder, 'a.pdf'), join(folder, 'b.pdf')];
    for (const file of files) writeFileSync(file, 'x');
    for (let n = 0; n < 2; n++) {
      const { grants } = await t.drop(...files);
      const source = { kind: 'files' as const, grantIds: grants.map((g) => g.grantId) };
      await t.call('source:add', { courseId: id, source });
    }
    const [{ sources }] = (await t.call('course:list', {})).courses as [CourseView];
    expect(sources.map((s) => s.label)).toEqual(['a.pdf (+1)']);
  });

  it('refuses a folder that overlaps the library', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    for (const path of [libraryPath, join(libraryPath, id), dir]) {
      const { grants } = await t.drop(path);
      const source = { kind: 'folder' as const, grantId: grants[0]!.grantId };
      await expect(t.call('source:add', { courseId: id, source })).rejects.toThrow(
        '[invalid_grant]',
      );
    }
  });

  it('a drop with a bad payload says nothing about the paths', async () => {
    const t = setup();
    await expect(t.drop('relative/secret')).rejects.toThrow(/^\[invalid_request\] invalid/);
  });
});

describe('sync', () => {
  const changes = {
    ...nothing,
    added: [{ path: 'slides/a.pdf', kind: 'slide' as const }],
  };

  it('runs sources one by one; a failed one does not stop the rest', async () => {
    let running = 0;
    let most = 0;
    const link: SourceAdapter<'link'> = async ({ source }) => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running -= 1;
      if (source.url.endsWith('/gone')) throw new SourceSyncError('not_found');
      if (source.url.endsWith('/broken')) throw new Error(`cannot read ${folder}/x`);
      return changes;
    };
    const t = setup({ adapters: { link } });
    const { id } = await t.createCourse();
    for (const name of ['gone', 'broken', 'fine']) await t.addLink(id, name);
    expect(await t.call('source:sync', { courseId: id })).toEqual({ accepted: true });
    await t.idle();
    expect(most).toBe(1);
    const [course] = (await t.call('course:list', {})).courses;
    expect(course!.sources.map((s) => [s.status, s.errorCode])).toEqual([
      ['error', 'not_found'],
      ['error', 'failed'],
      ['ok', undefined],
    ]);
    expect(course!.sources[2]!.report!.added).toEqual(changes.added);
    expect(t.events).toEqual([
      expect.objectContaining({ type: 'sync_done', downloadedCount: 1, errorCount: 2 }),
    ]);
    expect(t.states.map((s) => s.status)).toEqual([
      ...['syncing', 'syncing', 'syncing'],
      ...['error', 'error', 'ok'],
    ]);
    expect(t.logger.lines.join('\n')).not.toContain(dir);
  });

  it('keeps the last result after a restart', async () => {
    const link = () => Promise.resolve(changes);
    const t = setup({ adapters: { link } });
    const { id } = await t.createCourse();
    await t.addLink(id, 'a');
    await t.call('source:sync', { courseId: id });
    await t.idle();
    const again = setup({ adapters: { link } });
    const [course] = (await again.call('course:list', {})).courses;
    expect(course!.sources[0]).toMatchObject({ status: 'ok', report: { added: changes.added } });
  });

  it('asks to log in again when Moodle refuses', async () => {
    const moodle = () => Promise.reject(new SourceSyncError('needs_login'));
    const t = setup({ adapters: { moodle } });
    const { id } = await t.createCourse();
    const source = { kind: 'moodle' as const, moodleCourseId: '7' };
    await t.call('source:add', { courseId: id, source });
    await t.call('source:sync', { courseId: id });
    await t.idle();
    expect(t.events).toContainEqual(
      expect.objectContaining({ type: 'moodle_relogin_required', courseId: id }),
    );
  });

  it('does not invent success for a kind without an adapter', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    await t.addLink(id, 'a');
    await expect(t.call('source:sync', { courseId: id })).rejects.toThrow('[sync_not_supported]');
    expect((await t.call('course:list', {})).courses[0]!.sources[0]!.status).toBe('never');
    expect(t.states).toEqual([]);
    expect(t.events).toEqual([]);
  });

  it('accepts nothing from a course without sources', async () => {
    const t = setup();
    const { id } = await t.createCourse();
    expect(await t.call('source:sync', { courseId: id })).toEqual({ accepted: false });
  });

  it('refuses a named source without an adapter, and syncs the rest when all are asked', async () => {
    const link = vi.fn(() => Promise.resolve(nothing));
    const t = setup({ adapters: { link } });
    const { id } = await t.createCourse();
    const linkId = await t.addLink(id, 'a');
    const folderId = await t.addFolder(id);
    await expect(
      t.call('source:sync', { courseId: id, sourceIds: [linkId, folderId] }),
    ).rejects.toThrow('[sync_not_supported]');
    expect(link).not.toHaveBeenCalled();
    expect(await t.call('source:sync', { courseId: id })).toEqual({ accepted: true });
    await t.idle();
    expect(link).toHaveBeenCalledOnce();
  });

  /** Adapters: a link that finishes at once when its URL ends with `/done`, else runs on. */
  function halfDone() {
    const signals: AbortSignal[] = [];
    const link: SourceAdapter<'link'> = ({ source, signal }) => {
      if (source.url.endsWith('/done')) return Promise.resolve(changes);
      signals.push(signal);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    };
    return { signals, adapters: { link } };
  }

  const syncDone = (events: unknown[]) =>
    events.filter((e) => (e as { type: string }).type === 'sync_done');

  it('reports a sync once when another source is removed while it runs', async () => {
    let release = (): void => undefined;
    const link = vi.fn(
      () => new Promise<typeof changes>((resolve) => (release = () => resolve(changes))),
    );
    const t = setup({ adapters: { link } });
    const { id } = await t.createCourse();
    await t.addLink(id, 'a');
    await t.addLink(id, 'b');
    const other = await t.addFolder(id);
    const sources = (await t.call('course:list', {})).courses[0]!.sources;
    await t.call('source:sync', { courseId: id, sourceIds: [sources[0]!.id, sources[1]!.id] });
    await vi.waitFor(() => expect(link).toHaveBeenCalledOnce());
    release();
    await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
    await t.call('source:remove', { courseId: id, sourceId: other, files: 'keep' });
    expect(syncDone(t.events)).toEqual([]);
    release();
    await t.idle();
    expect(syncDone(t.events)).toEqual([expect.objectContaining({ downloadedCount: 2 })]);
  });

  it('archiving cancels the sync of the course and reports it once', async () => {
    const h = halfDone();
    const t = setup({ adapters: h.adapters });
    const { id } = await t.createCourse();
    await t.addLink(id, 'done');
    await t.addLink(id, 'slow');
    await t.addLink(id, 'waiting');
    await t.call('source:sync', { courseId: id });
    await vi.waitFor(() => expect(h.signals).toHaveLength(1));
    const { course } = await t.call('course:archive', { courseId: id, archived: true });
    expect(h.signals[0]!.aborted).toBe(true);
    expect(course.sources.map((s) => s.status)).toEqual(['ok', 'never', 'never']);
    expect(t.states.slice(-2).map((s) => s.status)).toEqual(['never', 'never']);
    expect(await t.call('source:sync', { courseId: id })).toEqual({ accepted: false });
    await t.service.stop();
    expect(h.signals).toHaveLength(1);
    expect(syncDone(t.events)).toEqual([expect.objectContaining({ downloadedCount: 1 })]);
  });

  it('removes a source whose adapter ignores the abort', async () => {
    const link = vi.fn(() => new Promise<never>(() => undefined));
    const t = setup({ adapters: { link }, abortTimeoutMs: 20 });
    const { id } = await t.createCourse();
    const sourceId = await t.addLink(id, 'a');
    await t.call('source:sync', { courseId: id });
    await vi.waitFor(() => expect(link).toHaveBeenCalled());
    const { course } = await t.call('source:remove', { courseId: id, sourceId, files: 'keep' });
    expect(course.sources).toEqual([]);
    expect(t.logger.lines.join('\n')).toContain('was given up');
  });

  it('never shows an absolute path of a skipped file', async () => {
    const names = [
      '/home/s/private/a.pdf',
      'C:\\Users\\s\\b.pdf',
      '\\\\server\\share\\c.pdf',
      'file:///home/s/d.pdf',
      '~/e.pdf',
      '../../home/s/f.pdf',
      'week 1/g.exe',
    ];
    const skipped = names.map((name) => ({ name, reason: 'unreadable' as const }));
    const t = setup({ adapters: { link: () => Promise.resolve({ ...nothing, skipped }) } });
    const { id } = await t.createCourse();
    await t.addLink(id, 'a');
    await t.call('source:sync', { courseId: id });
    await t.idle();
    const [source] = (await t.call('course:list', {})).courses[0]!.sources;
    expect(source!.report!.skipped.map((s) => s.name)).toEqual([
      ...['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf', 'f.pdf'],
      'week 1/g.exe',
    ]);
  });

  /** An adapter that runs until it is aborted. */
  function endless() {
    const signals: AbortSignal[] = [];
    const link: SourceAdapter<'link'> = ({ signal }) => {
      signals.push(signal);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    };
    return { signals, adapters: { link } };
  }

  it('does not queue a source that is already syncing', async () => {
    const e = endless();
    const t = setup({ adapters: e.adapters });
    const { id } = await t.createCourse();
    await t.addLink(id, 'a');
    await t.call('source:sync', { courseId: id });
    expect(await t.call('source:sync', { courseId: id })).toEqual({ accepted: true });
    await vi.waitFor(() => expect(e.signals).toHaveLength(1));
    expect((await t.call('course:list', {})).courses[0]!.sources[0]!.status).toBe('syncing');
    expect(t.states).toHaveLength(1);
  });

  it('removing a source or quitting aborts the sync and records nothing', async () => {
    const e = endless();
    const t = setup({ adapters: e.adapters });
    const { id } = await t.createCourse();
    const sourceId = await t.addLink(id, 'a');
    await t.addLink(id, 'b');
    await t.call('source:sync', { courseId: id });
    await vi.waitFor(() => expect(e.signals).toHaveLength(1));
    await t.call('source:remove', { courseId: id, sourceId, files: 'keep' });
    expect(e.signals[0]!.aborted).toBe(true);
    await vi.waitFor(() => expect(e.signals).toHaveLength(2));
    await t.service.stop();
    expect(e.signals[1]!.aborted).toBe(true);
    expect(t.storage.db.prepare('SELECT count(*) FROM source_state').pluck().get()).toBe(0);
    expect(t.states.every((s) => s.status === 'syncing')).toBe(true);
  });

  it('autosyncs at start only the sources that have it on, never of an archived course', async () => {
    const link = vi.fn(() => Promise.resolve(nothing));
    const source = (sourceId: string, autosync: boolean) => ({
      id: sourceId,
      kind: 'link',
      url: `https://example.org/${sourceId}`,
      autosync,
    });
    const courses = [
      { id: 'c1', title: 'One', sources: [source('on', true), source('off', false)] },
      { id: 'c2', title: 'Two', archived: true, sources: [source('old', true)] },
    ];
    const t = setup({ adapters: { link }, config: { libraryPath, courses } });
    expect(link).not.toHaveBeenCalled();
    t.service.start();
    await t.idle();
    await t.call('source:update', { courseId: 'c1', sourceId: 'off', autosync: true });
    expect(link.mock.calls).toHaveLength(1);
  });
});

it('a sync does not create a library folder that has disappeared', async () => {
  const link = vi.fn(() => Promise.resolve({ added: [], updated: [], removed: [], skipped: [] }));
  const url = 'https://example.org/a';
  const sources = [{ id: 'on', kind: 'link', url, autosync: true }];
  const courses = [{ id: 'c1', title: 'One', sources }];
  const t = setup({ adapters: { link }, config: { libraryPath, courses } });
  rmSync(libraryPath, { recursive: true });
  t.service.start();
  await t.idle();
  expect(link).not.toHaveBeenCalled();
  expect(existsSync(libraryPath)).toBe(false);
  expect(t.service.list()[0]!.sources[0]).toMatchObject({ status: 'error', errorCode: 'failed' });
});

describe('too many files', () => {
  it('refuses a choice of more than 500 files instead of cutting it', async () => {
    const t = setup();
    const paths = Array.from({ length: 501 }, (_, i) => join(folder, `${String(i)}.pdf`));
    for (const path of paths) writeFileSync(path, '');
    t.pickPaths.mockResolvedValue(paths);
    await expect(t.call('source:pick', { kind: 'files' })).rejects.toThrow('[course_limit]');
    t.pickPaths.mockResolvedValue(paths.slice(1));
    expect((await t.call('source:pick', { kind: 'files' })).grants).toHaveLength(500);
  });
});

describe('materials and removing a source', () => {
  /** A course with two folder-like sources that brought `own.pdf` and a shared `both.pdf`. */
  async function withMaterials() {
    const t = setup();
    const { id } = await t.createCourse();
    const first = await t.addFolder(id);
    const second = await t.addLink(id, 'b');
    const db = t.storage.db;
    for (const name of ['own.pdf', 'both.pdf']) {
      const path = `slides/${name}`;
      writeFileSync(join(libraryPath, id, path), 'copy');
      writeFileSync(join(folder, name), 'original');
      db.prepare(
        "INSERT INTO material_files (course_id, rel_path, sha256, kind) VALUES (?, ?, ?, 'slide')",
      ).run(id, path, name);
      new MaterialRepository(db).upsert({
        ...{ courseId: id, kind: 'slide', relPath: path },
        title: name,
      });
    }
    const link = db.prepare(
      'INSERT INTO material_sources (course_id, source_id, external_key, rel_path) VALUES (?, ?, ?, ?)',
    );
    link.run(id, first, 'own.pdf', 'slides/own.pdf');
    link.run(id, first, 'both.pdf', 'slides/both.pdf');
    link.run(id, second, 'both', 'slides/both.pdf');
    return { t, id, first, second };
  }

  it('lists materials and changes their kind and visibility', async () => {
    const { t, id, first, second } = await withMaterials();
    const { materials } = await t.call('material:list', { courseId: id });
    expect(materials.map((m) => [m.path, m.sourceIds])).toEqual([
      ['slides/both.pdf', [first, second].sort()],
      ['slides/own.pdf', [first]],
    ]);
    const path = 'slides/own.pdf';
    const changed = await t.call('material:update', {
      ...{ courseId: id, path },
      kind: 'note',
      hidden: true,
    });
    expect(changed.material).toMatchObject({ kind: 'note', kindChanged: true, hidden: true });
    const back = await t.call('material:update', { courseId: id, path, kind: null });
    expect(back.material).toMatchObject({ kind: 'slide', kindChanged: false, hidden: true });
  });

  it('keep leaves the files in the library', async () => {
    const { t, id, first } = await withMaterials();
    await t.call('source:remove', { courseId: id, sourceId: first, files: 'keep' });
    const { materials } = await t.call('material:list', { courseId: id });
    expect(materials.map((m) => m.sourceIds.length)).toEqual([1, 0]);
    expect(readdirSync(join(libraryPath, id, 'slides')).sort()).toEqual(['both.pdf', 'own.pdf']);
  });

  it.each(['keep', 'delete'] as const)(
    '%s forgets everything recorded for the removed source only',
    async (files) => {
      const { t, id, first, second } = await withMaterials();
      const db = t.storage.db;
      for (const sourceId of [first, second]) {
        db.prepare('INSERT INTO source_state (course_id, source_id) VALUES (?, ?)').run(
          id,
          sourceId,
        );
        db.prepare(
          "INSERT INTO sync_state (course_id, source_id, source_kind, external_key) VALUES (?, ?, 'local_index', 'k')",
        ).run(id, sourceId);
      }
      await t.call('source:remove', { courseId: id, sourceId: first, files });
      for (const table of ['source_state', 'sync_state', 'material_sources']) {
        const left = db.prepare(`SELECT source_id FROM ${table}`).pluck().all();
        expect(left, table).toEqual([second]);
      }
    },
  );

  it('delete removes only the copies no other source brought, never the originals', async () => {
    const { t, id, first } = await withMaterials();
    await t.call('source:remove', { courseId: id, sourceId: first, files: 'delete' });
    const { materials } = await t.call('material:list', { courseId: id });
    expect(materials.map((m) => m.path)).toEqual(['slides/both.pdf']);
    expect(readdirSync(join(libraryPath, id, 'slides'))).toEqual(['both.pdf']);
    expect(t.storage.db.prepare('SELECT rel_path FROM materials').pluck().all()).toEqual([
      'slides/both.pdf',
    ]);
    expect(readdirSync(folder).sort()).toEqual(['both.pdf', 'own.pdf']);
  });
});
