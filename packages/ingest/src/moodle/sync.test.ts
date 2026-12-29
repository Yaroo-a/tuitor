import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type * as Fs from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capSyncReport, CourseConfig, courseSources, SyncReport } from '@tutor/contracts';
import {
  DeadlineRepository,
  Library,
  LocalIndexRepository,
  MaterialFileRepository,
  MaterialRepository,
  MaterialSearch,
  MaterialSourceRepository,
  openDatabase,
  syncCoursesFromConfig,
  SyncStateRepository,
  type Db,
} from '@tutor/storage';
import { DocumentError } from '../documents/errors.js';
import type * as Process from '../documents/process.js';
import type { ProcessDocumentOptions } from '../documents/types.js';
import { makePdf } from '../documents/test-fixtures.js';
import { LibraryWriter } from './library-writer.js';
import { courseItems } from './sync-items.js';
import { createMoodleSource, MoodleSyncError, type MoodleSyncContext } from './sync.js';
import {
  BASE,
  failure,
  fakeMoodle,
  json,
  REST,
  SITE,
  TOKEN,
  type FakeMoodle,
} from './test-server.js';

/**
 * `left`: bytes the disk still takes; the write after that fails as a full disk does. `rename`: the
 * error code of every rename. `renamed`: called after one that went well.
 */
const disk = vi.hoisted(() => ({ left: Infinity, rename: '', renamed: () => {} }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      const { rename: code } = disk;
      if (code) throw Object.assign(new Error('no'), { code, syscall: 'rename' });
      fs.renameSync(from, to);
      disk.renamed();
    },
  };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (data, options) => {
        disk.left -= (data as Uint8Array).byteLength;
        if (disk.left < 0) {
          throw Object.assign(new Error('no space'), { code: 'ENOSPC', syscall: 'write' });
        }
        await write(data, options);
      };
      return handle;
    },
  };
});

/** Files of a few words get the answer of the real reader without its worker thread (~1 s busy). */
vi.mock('../documents/process.js', async (original) => {
  const real = await original<typeof Process>();
  return {
    ...real,
    processDocument: (path: string, options?: ProcessDocumentOptions) =>
      readFileSync(path, 'latin1').startsWith('%PDF-')
        ? real.processDocument(path, options)
        : Promise.reject(
            readFileSync(path, 'latin1') === 'slow'
              ? new DocumentError('timeout', 'too slow')
              : new DocumentError('corrupted', 'not a PDF'),
          ),
  };
});

interface RemoteFile {
  module: number;
  name: string;
  body: string;
  time?: number;
  /** Declared size, when not the true one. */
  size?: number;
  folder?: string;
  revision?: number;
  mime?: string;
  /** Plain address, for names that cannot be part of one. */
  path?: string;
  /** Listed with the assignment, not with the course. `text`: a picture in its text. */
  inTask?: 'attachment' | 'text';
  /** Instead of sending the body. */
  respond?: (response: ServerResponse) => void;
}
interface RemoteModule {
  id: number;
  name: string;
  type: string;
  link?: string;
  html?: string;
  open?: boolean;
  /** Unix seconds: when an assignment is due or a quiz closes. */
  due?: number;
  /** Text of an assignment when it is not `html`; `null`: closed for now. */
  task?: string | null;
  /** `false`: in the course, but not in the list of assignments. */
  listed?: boolean;
}

/** The made-up course that the local server shows. Tests change it between syncs. */
const remote = {
  modules: [] as RemoteModule[],
  files: [] as RemoteFile[],
  site: SITE as object,
  /** Text of the only section. */
  summary: '',
  /** Instead of the course contents. */
  contents: undefined as ((response: ServerResponse) => void) | undefined,
  /** Instead of the assignments, or the quizzes. */
  assignments: undefined as ((response: ServerResponse) => void) | undefined,
  quizzes: undefined as ((response: ServerResponse) => void) | undefined,
};

const address = (file: RemoteFile): string =>
  `/webservice/pluginfile.php/${file.module}/content/${file.revision ?? 1}` +
  (file.path ?? `${encodeURI(file.folder ?? '/')}${encodeURIComponent(file.name)}`);

const fileOf = (file: RemoteFile) => ({
  filename: file.name,
  filepath: file.folder ?? '/',
  filesize: file.size ?? Buffer.byteLength(file.body),
  fileurl: `${BASE}${address(file)}?forcedownload=1`,
  timemodified: file.time ?? 1_790_000_000,
  mimetype: file.mime ?? 'application/pdf',
});

function assignments(): object {
  const listed = remote.modules.filter((m) => m.type === 'assign' && m.listed !== false);
  const files = (id: number, place: RemoteFile['inTask']) =>
    remote.files.filter((file) => file.module === id && file.inTask === place).map(fileOf);
  const list = listed.map((module) => ({
    cmid: module.id,
    name: module.name,
    duedate: module.due ?? 0,
    cutoffdate: 1_795_000_000,
    ...(module.task === null ? {} : { intro: module.task ?? module.html ?? '' }),
    introattachments: files(module.id, 'attachment'),
    introfiles: files(module.id, 'text'),
  }));
  return { courses: [{ id: 7, assignments: list }], warnings: [] };
}

function quizzes(): object {
  const list = remote.modules.filter((m) => m.type === 'quiz');
  return {
    quizzes: list.map((m) => ({ coursemodule: m.id, name: m.name, timeclose: m.due ?? 0 })),
    warnings: [],
  };
}

function contents(): object[] {
  const modules = remote.modules.map((module) => ({
    id: module.id,
    name: module.name,
    modname: module.type,
    description: module.html ?? '',
    uservisible: module.open ?? true,
    contents: [
      ...remote.files
        .filter((file) => file.module === module.id && !file.inTask)
        .map((file) => ({ type: 'file', ...fileOf(file) })),
      ...(module.link === undefined
        ? []
        : [{ type: 'url', filename: module.name, fileurl: module.link, timemodified: 5 }]),
    ],
  }));
  return [{ id: 1, name: 'Week 1', summary: remote.summary, modules }];
}

let moodle: FakeMoodle;
let tmp: string;
let root: string;
let db: Db;
let library: Library;
let sync: ReturnType<typeof createMoodleSource>;
let token: string | undefined;

const courses = [
  CourseConfig.parse({
    id: 'trade',
    title: 'Trade',
    sources: [{ id: 'src1', kind: 'moodle', moodleCourseId: '7' }],
  }),
  CourseConfig.parse({ id: 'other', title: 'Other', moodleCourseId: '8' }),
];

beforeEach(async () => {
  Object.assign(disk, { left: Infinity, rename: '', renamed: () => {} });
  token = TOKEN;
  Object.assign(remote, { modules: [], files: [], site: SITE, summary: '' });
  Object.assign(remote, { contents: undefined, assignments: undefined, quizzes: undefined });
  tmp = mkdtempSync(join(tmpdir(), 'tutor-moodle-sync-'));
  root = join(tmp, 'library');
  library = new Library({ libraryPath: root, courses });
  ({ db } = openDatabase({ path: ':memory:' }));
  syncCoursesFromConfig(db, library, courses);
  moodle = await fakeMoodle((request, response) => {
    if (request.path === REST) {
      if (request.body.get('wsfunction') === 'core_webservice_get_site_info') {
        return json(response, remote.site);
      }
      if (request.body.get('wsfunction') === 'mod_assign_get_assignments') {
        return remote.assignments ? remote.assignments(response) : json(response, assignments());
      }
      if (request.body.get('wsfunction') === 'mod_quiz_get_quizzes_by_courses') {
        return remote.quizzes ? remote.quizzes(response) : json(response, quizzes());
      }
      return remote.contents ? remote.contents(response) : json(response, contents());
    }
    const file = remote.files.find((f) => request.path.startsWith(`/learn${address(f)}?`));
    if (!file) return void response.writeHead(404).end();
    if (file.respond) return file.respond(response);
    response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file.body);
  });
  sync = createMoodleSource({
    getToken: () => token,
    limits: { pauseMs: 0, retryDelayMs: 1 },
    fetch: moodle.fetch,
  });
});
afterEach(async () => {
  await moodle.close();
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

function context(change: Partial<MoodleSyncContext> = {}): MoodleSyncContext {
  const [source] = courseSources(courses[0]!);
  if (source?.kind !== 'moodle') throw new Error('the config has no Moodle source');
  const { signal } = new AbortController();
  return { courseId: 'trade', source, library, db, moodleUrl: BASE, signal, ...change };
}
const runWithText = (change?: Partial<MoodleSyncContext>) => sync(context(change));
/** Most files here are a few words with a `.pdf` name; that they cannot be read is left out. */
const run = async (change?: Partial<MoodleSyncContext>) => {
  const changes = await runWithText(change);
  return { ...changes, skipped: changes.skipped.filter((s) => s.reason !== 'unreadable') };
};
const failureOf = async (change?: Partial<MoodleSyncContext>): Promise<MoodleSyncError> => {
  const error: unknown = await run(change).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MoodleSyncError);
  return error as MoodleSyncError;
};

const downloads = (): string[] =>
  moodle.seen.filter((r) => r.path !== REST).map((r) => decodeURIComponent(r.path));
const local = (path: string): string => readFileSync(join(root, 'trade', path), 'utf8');
/** Every file under a folder, relative to it, with `/` on every system. */
const tree = (dir = join(root, 'trade')): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll(sep, '/'),
    )
    .sort();
const states = () =>
  db
    .prepare("SELECT external_key, status FROM sync_state WHERE source_kind = 'moodle_file'")
    .raw()
    .all() as [string, string][];

function twoFilesAndVideo(): void {
  remote.modules = [
    { id: 11, name: 'Lecture 1', type: 'resource' },
    { id: 12, name: 'Readings', type: 'folder' },
    { id: 13, name: 'Lecture video', type: 'url', link: 'https://www.youtube.com/watch?v=abc123' },
  ];
  remote.files = [
    { module: 11, name: 'l1.pdf', body: 'lecture one' },
    { module: 12, name: 'r1.docx', folder: '/week 1/', body: 'reading one' },
  ];
}

describe('a Moodle source', () => {
  it('brings files into the course folders and links into the database', async () => {
    twoFilesAndVideo();
    remote.modules.push({ id: 14, name: 'Problem set', type: 'assign' });
    remote.files.push({ module: 14, name: 'ps1.pdf', body: 'solve this' });
    const changes = await run();
    expect(changes).toEqual({
      added: [
        { path: 'slides/Lecture video.url', kind: 'other' },
        { path: 'slides/l1.pdf', kind: 'slide' },
        { path: 'slides/Readings/week 1/r1.docx', kind: 'other' },
        { path: 'assignments/Problem set/ps1.pdf', kind: 'assignment' },
      ],
      updated: [],
      removed: [],
      skipped: [],
    });
    expect(tree()).toEqual(changes.added.map((item) => item.path).sort());
    expect(local('slides/Readings/week 1/r1.docx')).toBe('reading one');
    expect(new MaterialRepository(db).find('trade', 'slides/Lecture video.url')).toMatchObject({
      source_url: 'https://www.youtube.com/watch?v=abc123',
      title: 'Lecture video',
    });
    expect(new MaterialSourceRepository(db).list('trade', 'src1')).toHaveLength(4);
    const finishedAt = new Date().toISOString();
    expect(SyncReport.parse(capSyncReport({ ...changes, finishedAt })).omitted.added).toBe(0);
  });

  it('downloads nothing the second time: one request for the whole course', async () => {
    twoFilesAndVideo();
    await run();
    expect(downloads()).toHaveLength(2);
    moodle.seen.length = 0;
    const progress = vi.fn();
    expect(await run({ progress })).toEqual({ added: [], updated: [], removed: [], skipped: [] });
    expect(moodle.seen).toHaveLength(1);
    expect(moodle.seen[0]!.body.get('wsfunction')).toBe('core_course_get_contents');
    expect(progress.mock.calls).toEqual([[{ done: 0, total: 0 }]]);
  });

  it('downloads only what is new or has another date or size', async () => {
    remote.modules = [{ id: 11, name: 'Files', type: 'folder' }];
    remote.files = ['a', 'b', 'c'].map((n) => ({ module: 11, name: `${n}.pdf`, body: `${n} old` }));
    await run();
    new MaterialRepository(db).replaceDocument({
      courseId: 'trade',
      kind: 'slide',
      relPath: 'slides/Files/a.pdf',
      sha256: new MaterialFileRepository(db).get('trade', 'slides/Files/a.pdf')!.sha256,
      pages: [{ number: 1, text: 'old text' }],
    });
    moodle.seen.length = 0;
    Object.assign(remote.files[0]!, { body: 'a new', time: 1_790_000_001, revision: 2 });
    Object.assign(remote.files[1]!, { body: 'b longer' });
    remote.files.push({ module: 11, name: 'd.pdf', body: 'd' });
    const changes = await run();
    expect(changes.updated.map((i) => i.path)).toEqual([
      'slides/Files/a.pdf',
      'slides/Files/b.pdf',
    ]);
    expect(changes.added.map((i) => i.path)).toEqual(['slides/Files/d.pdf']);
    expect(downloads()).toHaveLength(3);
    expect(local('slides/Files/a.pdf')).toBe('a new');
    expect(tree()).toHaveLength(4);
    // Search must not find the text of the old version.
    expect(new MaterialRepository(db).find('trade', 'slides/Files/a.pdf', 1)).toBeUndefined();
  });

  it('does not take a new address of the same file for a new file', async () => {
    twoFilesAndVideo();
    await run();
    moodle.seen.length = 0;
    remote.files[0]!.revision = 9;
    await run();
    expect(downloads()).toEqual([]);
  });

  it('goes by the address when Moodle gives no date', async () => {
    remote.modules = [{ id: 11, name: 'L', type: 'resource' }];
    remote.files = [{ module: 11, name: 'l.pdf', body: 'one', time: 0, size: 0 }];
    await run();
    await run();
    expect(downloads()).toHaveLength(1);
    Object.assign(remote.files[0]!, { body: 'two', revision: 2 });
    await run();
    expect(downloads()).toHaveLength(2);
    expect(local('slides/l.pdf')).toBe('two');
  });

  it('lets the rest of the app run while it goes through a large course', async () => {
    remote.modules = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1,
      name: `Link ${i}`,
      type: 'url',
      link: `https://example.test/${i}`,
    }));
    await run();
    const looks = [
      vi.spyOn(SyncStateRepository.prototype, 'get'),
      vi.spyOn(MaterialFileRepository.prototype, 'get'),
    ];
    let seen = 0;
    let most = 0;
    let timer: NodeJS.Immediate;
    const turn = (): void => {
      const now = looks.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      most = Math.max(most, now - seen);
      seen = now;
      timer = setImmediate(turn);
    };
    turn();
    await run();
    turn();
    clearImmediate(timer!);
    looks.forEach((spy) => spy.mockRestore());
    // Every item is looked at twice: what is new, and what is not read yet.
    expect(seen).toBeGreaterThanOrEqual(400);
    expect(most).toBeLessThanOrEqual(100);
  }, 30_000);

  it('reports progress', async () => {
    twoFilesAndVideo();
    const progress = vi.fn();
    await run({ progress });
    expect(progress.mock.calls.map(([p]) => p as unknown)).toEqual(
      [0, 1, 2, 3].map((done) => ({ done, total: 3 })),
    );
  });

  it('updates a link whose address changed', async () => {
    twoFilesAndVideo();
    await run();
    remote.modules[2]!.link = 'https://www.youtube.com/watch?v=xyz789';
    expect((await run()).updated.map((i) => i.path)).toEqual(['slides/Lecture video.url']);
    const links = new MaterialRepository(db).listByCourse('trade').map((row) => row.source_url);
    expect(links).toEqual(['https://www.youtube.com/watch?v=xyz789']);
  });

  it('leaves out sound and video and says so', async () => {
    remote.modules = [{ id: 11, name: 'Rec', type: 'folder' }];
    remote.files = [
      { module: 11, name: 'week1.mp4', body: 'x' },
      { module: 11, name: 'sound', body: 'x', mime: 'audio/mpeg' },
    ];
    expect((await run()).skipped).toEqual([
      { name: 'Rec/week1.mp4', reason: 'unsupported_format' },
      { name: 'Rec/sound', reason: 'unsupported_format' },
    ]);
    expect(downloads()).toEqual([]);
  });

  it('takes the site and the course from the config only', async () => {
    expect(await failureOf({ moodleUrl: undefined })).toMatchObject({ code: 'failed' });
    expect(moodle.seen).toHaveLength(0);
    await run();
    expect(moodle.seen[0]!.body.get('courseid')).toBe('7');
    expect(new Set(moodle.urls.map((url) => new URL(url).origin))).toEqual(
      new Set([new URL(BASE).origin]),
    );
  });
});

describe('what Moodle no longer has', () => {
  it('stays in the library, is reported once and comes back without a download', async () => {
    twoFilesAndVideo();
    await run();
    const { files } = remote;
    remote.files = [files[1]!];
    expect((await run()).removed).toEqual([{ path: 'slides/l1.pdf', kind: 'slide' }]);
    expect(local('slides/l1.pdf')).toBe('lecture one');
    expect(new MaterialFileRepository(db).get('trade', 'slides/l1.pdf')).toBeDefined();
    expect((await run()).removed).toEqual([]);
    remote.files = files;
    moodle.seen.length = 0;
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
    expect(downloads()).toEqual([]);
    expect(states().every(([, status]) => status === 'ok')).toBe(true);
  });

  it('a module closed for now is not gone', async () => {
    twoFilesAndVideo();
    await run();
    remote.modules[0]!.open = false;
    remote.files.shift();
    expect((await run()).removed).toEqual([]);
  });

  it('an empty course deletes nothing', async () => {
    twoFilesAndVideo();
    await run();
    const before = tree();
    remote.modules = [];
    await run();
    expect(tree()).toEqual(before);
  });
});

describe('a new name in Moodle', () => {
  it('is the same file: neither gone nor a duplicate, and its next version replaces it', async () => {
    remote.modules = [{ id: 11, name: 'L', type: 'resource' }];
    remote.files = [{ module: 11, name: 'a.pdf', body: 'one' }];
    await run();
    remote.files[0]!.name = 'b.pdf';
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
    expect(tree()).toEqual(['slides/a.pdf']);
    remote.files[0]!.body = 'one, new';
    expect((await run()).updated.map((i) => i.path)).toEqual(['slides/a.pdf']);
    expect(local('slides/a.pdf')).toBe('one, new');
    expect(tree()).toHaveLength(1);
  });
});

describe('files of the student', () => {
  beforeEach(() => {
    remote.modules = [{ id: 1, name: 'M', type: 'resource' }];
    remote.files = [{ module: 1, name: 'a.pdf', body: 'v1' }];
  });
  const files = () => new MaterialFileRepository(db).list('trade').map((f) => f.rel_path);

  it('a copy with the very content of Moodle stays when Moodle changes', async () => {
    writeFileSync(join(root, 'trade/slides/a.pdf'), 'v1');
    expect((await run()).added.map((i) => i.path)).toEqual(['slides/a.pdf']);
    expect(tree()).toEqual(['slides/a.pdf']);
    remote.files[0]!.body = 'version 2';
    const [next] = (await run()).updated;
    expect(local('slides/a.pdf')).toBe('v1');
    expect(local(next!.path)).toBe('version 2');
    expect(files()).toEqual([next!.path]);
    // From then on Moodle's own copy is replaced in place.
    remote.files[0]!.body = 'version 3!';
    expect((await run()).updated.map((i) => i.path)).toEqual([next!.path]);
    expect(tree()).toHaveLength(2);
  });

  it('a link in place of a brought file is kept, and not downloaded over', async () => {
    await run();
    writeFileSync(join(root, 'trade/notes/mine.pdf'), 'mine');
    rmSync(join(root, 'trade/slides/a.pdf'));
    symlinkSync(join(root, 'trade/notes/mine.pdf'), join(root, 'trade/slides/a.pdf'));
    moodle.seen.length = 0;
    await run();
    expect(downloads()).toEqual([]);
    remote.files[0]!.body = 'version 2';
    const [next] = (await run()).updated;
    expect(lstatSync(join(root, 'trade/slides/a.pdf')).isSymbolicLink()).toBe(true);
    expect(local('notes/mine.pdf')).toBe('mine');
    expect(local(next!.path)).toBe('version 2');
    expect(files()).toEqual(['slides/a.pdf', next!.path]);
  });

  it('an old version that comes back is not mistaken for the copy with notes', async () => {
    await run();
    writeFileSync(join(root, 'trade/slides/a.pdf'), 'v1 with my notes');
    remote.files[0]!.body = 'version 2';
    const [second] = (await run()).updated;
    expect(files()).toEqual(['slides/a.pdf', second!.path]);
    remote.files[0]!.body = 'v1';
    expect((await run()).updated.map((i) => i.path)).toEqual([second!.path]);
    expect(local(second!.path)).toBe('v1');
    expect(local('slides/a.pdf')).toBe('v1 with my notes');
  });

  it('a changed copy does not stand for the same content of another module', async () => {
    await run();
    writeFileSync(join(root, 'trade/slides/a.pdf'), 'v1 with my notes');
    remote.modules.push({ id: 2, name: 'N', type: 'resource' });
    remote.files.push({ module: 2, name: 'b.pdf', body: 'v1' });
    expect((await run()).added.map((i) => i.path)).toEqual(['slides/b.pdf']);
    expect(local('slides/b.pdf')).toBe('v1');
  });
});

describe('a new version next to the work of the student', () => {
  const pdf = (line: string) => makePdf([[line]]).toString('latin1');
  const find = (word: string) =>
    new MaterialSearch(db, { isArchived: () => false })
      .search('trade', word)
      .results.map((hit) => hit.path);
  const repository = () => new MaterialFileRepository(db);
  const file = (path: string) => repository().get('trade', path)!;
  const copy = 'slides/a.pdf';

  beforeEach(async () => {
    remote.modules = [{ id: 1, name: 'M', type: 'resource' }];
    remote.files = [{ module: 1, name: 'a.pdf', body: pdf('tariff') }];
    await run();
  });

  it('both are listed and found, each by its own text', async () => {
    writeFileSync(join(root, 'trade', copy), pdf('tariff annotated'), 'latin1');
    remote.files[0]!.body = pdf('subsidy');
    const [next] = (await run()).updated;
    expect(
      repository()
        .list('trade')
        .map((f) => f.rel_path),
    ).toEqual([copy, next!.path]);
    expect(find('annotated')).toEqual([copy]);
    expect(find('subsidy')).toEqual([next!.path]);

    // Later versions leave the copy alone, even one with its very content.
    for (const body of [pdf('tariff annotated'), pdf('quota')]) {
      remote.files[0]!.body = body;
      expect((await run()).removed).toEqual([]);
      expect(find('annotated')).toContain(copy);
    }
    expect(readFileSync(join(root, 'trade', copy), 'latin1')).toBe(pdf('tariff annotated'));
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
  });

  it('a sync cut off right after the new version came shows no text of before', async () => {
    writeFileSync(join(root, 'trade', copy), pdf('annotated'), 'latin1');
    remote.files[0]!.body = pdf('subsidy');
    const controller = new AbortController();
    disk.renamed = () => controller.abort();
    await expect(run({ signal: controller.signal })).rejects.toThrow();
    expect(find('tariff')).toEqual([]);
    disk.renamed = () => {};
    await run();
    expect(find('annotated')).toEqual([copy]);
    expect(find('subsidy')).toHaveLength(1);
  });

  it('an old version without changes is not left in the list', async () => {
    remote.modules.push({ id: 2, name: 'N', type: 'resource' });
    remote.files.push({ module: 2, name: 'b.pdf', body: pdf('quota') });
    await run();
    // The first one now has the content of the second.
    remote.files[0]!.body = pdf('quota');
    await run();
    expect(find('tariff')).toEqual([]);
    expect(
      repository()
        .list('trade')
        .map((f) => f.rel_path),
    ).toEqual(['slides/b.pdf']);
  });

  it("a file brought again after its record was deleted is Moodle's own", async () => {
    writeFileSync(join(root, 'trade', copy), pdf('annotated'), 'latin1');
    remote.files[0]!.body = pdf('subsidy');
    await run();
    // The student deletes the copy with notes, from the list and from the disk.
    repository().delete('trade', copy);
    rmSync(join(root, 'trade', copy));
    remote.modules.push({ id: 2, name: 'N', type: 'resource' });
    remote.files.push({ module: 2, name: 'a.pdf', body: pdf('quota') });
    expect((await run()).added.map((i) => i.path)).toEqual([copy]);
    remote.files[1]!.body = pdf('embargo');
    expect((await run()).updated.map((i) => i.path)).toEqual([copy]);
    expect(find('embargo')).toEqual([copy]);
  });

  it('stays hidden and of the chosen kind, in place and at a new path', async () => {
    repository().setHidden('trade', copy, true);
    repository().setKindOverride('trade', copy, 'assignment');
    remote.files[0]!.body = pdf('subsidy');
    await run();
    expect(file(copy)).toMatchObject({ hidden: 1, kind_override: 'assignment' });

    writeFileSync(join(root, 'trade', copy), pdf('subsidy annotated'), 'latin1');
    remote.files[0]!.body = pdf('quota');
    const [next] = (await run()).updated;
    expect(next!.path).not.toBe(copy);
    for (const path of [copy, next!.path]) {
      expect(file(path)).toMatchObject({ hidden: 1, kind_override: 'assignment' });
    }
    expect(find('quota')).toEqual([]);
    expect(find('annotated')).toEqual([]);
  });
});

describe('a new database over the same library', () => {
  const lose = () => {
    db.close();
    ({ db } = openDatabase({ path: ':memory:' }));
    syncCoursesFromConfig(db, library, courses);
  };

  it('takes the files that are there, whatever their names became', async () => {
    remote.modules = [
      { id: 1, name: 'M', type: 'folder' },
      { id: 2, name: 'Video', type: 'url', link: 'https://video.example.test/1' },
      { id: 3, name: 'Task', type: 'assign' },
    ];
    remote.files = [
      { module: 1, name: 'a.pdf', body: 'a, one' },
      { module: 1, name: 'A.pdf', body: 'A, two' },
      { module: 1, name: 'old name.pdf', body: 'renamed' },
      { module: 3, name: 'task.pdf', body: 'task' },
    ];
    await run();
    remote.files[1]!.body = 'A, changed in place';
    remote.files[2]!.name = 'new name.pdf';
    await run();
    const before = tree();
    lose();
    const changes = await run();
    expect(tree()).toEqual(before);
    expect(changes.added).toHaveLength(5);
    expect(changes.skipped).toEqual([]);
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
    expect(tree()).toEqual(before);
  });

  it('does not take a copy with notes, a link or a file outside its folders', async () => {
    remote.modules = [{ id: 1, name: 'M', type: 'resource' }];
    remote.files = [{ module: 1, name: 'a.pdf', body: 'v1' }];
    await run();
    writeFileSync(join(root, 'trade/slides/a.pdf'), 'v1 with my notes');
    writeFileSync(join(root, 'trade/notes/mine.pdf'), 'v1');
    symlinkSync(join(root, 'trade/notes/mine.pdf'), join(root, 'trade/slides/link.pdf'));
    lose();
    const [added] = (await run()).added;
    expect(added!.path).toMatch(/^slides\/a~[\da-f]{8}\.pdf$/);
    expect(local('slides/a.pdf')).toBe('v1 with my notes');
  });
});

describe('text for search', () => {
  const pdf = (...lines: string[]) => makePdf(lines.map((line) => [line])).toString('latin1');
  const find = (word: string) =>
    new MaterialSearch(db, { isArchived: () => false })
      .search('trade', word)
      .results.map((hit) => [hit.path, hit.page]);

  beforeEach(() => {
    remote.modules = [{ id: 1, name: 'M', type: 'folder' }];
    remote.files = [
      { module: 1, name: 'a.pdf', body: pdf('tariff', 'quota') },
      { module: 1, name: 'b.pdf', body: 'not a PDF' },
    ];
  });

  it('new files are found by page; an unreadable one stays, with the reason', async () => {
    expect((await runWithText()).skipped).toEqual([{ name: 'M/b.pdf', reason: 'unreadable' }]);
    expect(find('quota')).toEqual([['slides/M/a.pdf', 2]]);
    expect(tree()).toEqual(['slides/M/a.pdf', 'slides/M/b.pdf']);
    const index = new LocalIndexRepository(db);
    expect(index.problem('trade', 'slides/M/b.pdf')).toBe('corrupted');
    // Neither is read again.
    expect((await runWithText()).skipped).toEqual([]);
  });

  it('a new version leaves nothing of the old text', async () => {
    await run();
    remote.files[0]!.body = pdf('subsidy');
    await run();
    expect(find('subsidy')).toEqual([['slides/M/a.pdf', 1]]);
    expect(find('tariff')).toEqual([]);
    remote.files[0]!.body = 'broken now';
    await run();
    expect(find('subsidy')).toEqual([]);
  });

  it('a sync cut off right after a new version came does not leave the old text', async () => {
    await run();
    remote.files[0]!.body = pdf('subsidy');
    const controller = new AbortController();
    disk.renamed = () => controller.abort();
    await expect(run({ signal: controller.signal })).rejects.toThrow();
    expect(local('slides/M/a.pdf')).toBe(remote.files[0]!.body);
    expect(find('tariff')).toEqual([]);
    disk.renamed = () => {};
    await run();
    expect(find('subsidy')).toEqual([['slides/M/a.pdf', 1]]);
  });

  it('a file that may be read the next time is reported once in every sync', async () => {
    remote.files = [{ module: 1, name: 'a.pdf', body: 'slow' }];
    const report = [{ name: 'M/a.pdf', reason: 'unreadable' }];
    expect((await runWithText()).skipped).toEqual(report);
    expect((await runWithText()).skipped).toEqual(report);
  });

  it('files left unread by an interrupted sync are read by the next one', async () => {
    const controller = new AbortController();
    remote.files.push({ module: 1, name: 'c.pdf', body: 'x' });
    const progress = ({ done }: { done: number }) => done === 1 && controller.abort();
    await expect(run({ progress, signal: controller.signal })).rejects.toThrow();
    db.exec("DELETE FROM materials; DELETE FROM sync_state WHERE source_kind = 'local_index'");
    remote.files = [remote.files[0]!];
    await run();
    expect(find('tariff')).toEqual([['slides/M/a.pdf', 1]]);
  });
});

describe('links inside texts', () => {
  const video = 'https://www.youtube.com/watch?v=abcdefghijk';
  const label = (id: number, html: string, open = true) =>
    ({ id, name: 'Start of the text', type: 'label', html, open }) as const;

  it('come from a section, a label and a description, each page once', async () => {
    remote.summary = `<p>Watch <a href="${video}&amp;t=5">the lecture</a></p>`;
    remote.modules = [
      label(5, `<iframe src="//www.youtube.com/embed/abcdefghijk"></iframe> https://a.test/data.`),
      { id: 6, name: 'Task', type: 'assign', html: '<a href="http://a.test/data/">data</a>' },
      { id: 7, name: 'Task 2', type: 'assign', html: '<a href="https://b.test/x"><b>B</b></a>' },
      { id: 8, name: 'Module', type: 'url', link: 'https://c.test/' },
      label(9, '<a href="https://c.test">same as the module</a>'),
    ];
    const changes = await run();
    expect(changes.skipped).toEqual([]);
    expect(changes.added.map((entry) => entry.path).sort()).toEqual([
      'assignments/Task 2/Task 2.md',
      'assignments/Task/Task.md',
      'slides/Module.url',
      'slides/Task 2/B.url',
      'slides/Week 1/Week 1 (a.test).url',
      'slides/Week 1/the lecture.url',
    ]);
    expect(local('slides/Week 1/the lecture.url')).toBe(
      `[InternetShortcut]\r\nURL=${video}&t=5\r\n`,
    );
    expect(downloads()).toEqual([]);

    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
  });

  it('leave out Moodle itself, other schemes, code and secrets', async () => {
    remote.modules = [
      label(
        5,
        `<a href="${BASE}/mod/quiz/view.php?id=1">quiz</a> <a href="/learn/user/">me</a>
         <a href="${BASE}/pluginfile.php/1/a.pdf?token=${TOKEN}">file</a>
         <a href="javascript:alert(1)">js</a> <a href="mailto:a@b.test">mail</a>
         <script>"<a href='https://evil.test/1'>x</a>"</script><!-- https://evil.test/2 -->
         <a href="https://a.test/?id=1&token=${TOKEN}">&lt;img onerror=x&gt; https://a.test/?token=${TOKEN}</a>`,
      ),
    ];
    const { added, skipped } = await run();
    expect(added).toEqual([{ path: 'slides/Week 1/Week 1 (a.test).url', kind: 'other' }]);
    expect(skipped).toEqual([]);
    const stored = db.serialize().toString('latin1') + local(added[0]!.path);
    expect(stored).toContain('https://a.test/?id=1');
    for (const no of [TOKEN, 'onerror', 'evil.test', 'javascript']) {
      expect(stored).not.toContain(no);
    }
  });

  it('keeps no secrets of a link module either', async () => {
    remote.modules = [
      { id: 8, name: 'Module', type: 'url', link: `https://c.test/?a=1&token=${TOKEN}` },
    ];
    await run();
    expect(local('slides/Module.url')).toContain('URL=https://c.test/?a=1\r\n');
  });

  it('a secret in any place and disguise reaches neither the disk nor the report', async () => {
    const names = [
      ...['token', 'pwd', 'apitoken', 'apiToken', 'sessiontoken', 'oauthToken', 'authkey'],
      ...['auth_key', 'ticket', 'access_token', 'sesskey', 'client_secret', 'X-Amz-Signature'],
      ...['sig', 'password', 'pass', 'sid', 'user[token]', 'Authorization', 'пароль'],
    ];
    const encode = encodeURIComponent;
    const shapes: ((name: string, secret: string) => string)[] = [
      (n, s) => `https://h.test/p?x=1&${n}=${s}`,
      (n, s) => `h.test/p?${n}=${s}`,
      (n, s) => encode(`https://h.test/p?${n}=${s}`),
      (n, s) => `https://h.test/p?${n}%3D${s}`,
      (n, s) => `https://h.test/p?${n}&equals;${s}`,
      (n, s) => `https://h.test/p#${n}=${s}?x`,
      (n, s) => `https://h.test/p#${n}%3D${s}`,
      (n, s) => `https://h.test/p#/r?${n}=${s}`,
      (n, s) => `https://h.test/p;${n}=${s}`,
      (n, s) => `https://r.test/?url=${encode(`https://h.test/p?${n}=${s}`)}&z=1`,
      (n, s) => `https://r.test/?url=${encode(encode(encode(`https://h.test/p?${n}=${s}`)))}`,
      (n, s) => `https://r.test/?next=${encode(`/p?${n}=${s}`)}`,
      (n, s) => `https://r.test/go/${encode(`https://h.test/p?${n}=${s}`)}`,
      (n, s) => `https://${n}:${s}@h.test/p`,
      (n, s) => `join: https://h.test/p?${n}=${s} (${n}=${s})`,
    ];
    let id = 100;
    const mark = `Zq7${randomBytes(4).toString('hex')}`;
    for (const name of names) {
      for (const shape of shapes) {
        const text = shape(name, `${mark}${randomBytes(6).toString('hex')}`);
        const page = `https://ok.test/${(id += 1)}`;
        remote.modules.push(
          { id: (id += 1), name: text, type: 'url', link: text },
          { id: (id += 1), name: text, type: 'url', link: page },
          {
            id: (id += 1),
            name: text,
            type: 'assign',
            html:
              `<a href="${text}">open</a> <a href="${page}/a">${text}</a> ${text} ` +
              `<iframe src="${text}"></iframe><iframe src="${page}/b" title="${text}"></iframe>` +
              `<a href="${page}/c"></a>`,
          },
        );
      }
    }
    remote.modules.push({ id: 1, name: `pwd=${mark}`, type: 'folder' });
    remote.files = [{ module: 1, name: `token=${mark}.pdf`, folder: `/key=${mark}/`, body: 'x' }];
    remote.summary = '<a href="https://ok.test/summary"></a>';
    // More than one course may give.
    const { items, unsupported } = await courseItems(
      (await moodle.client().getCourseContents('7')).map((s) => ({ ...s, name: `pwd=${mark}` })),
      BASE,
      () => Promise.resolve(),
    );
    const refused = await courseItems(
      [
        {
          ...{ id: 1, name: 'S', summaryHtml: '', available: true },
          modules: [
            {
              ...{ id: 2, type: 'url', name: 'M', descriptionHtml: '', available: true, files: [] },
              links: [{ url: `ftp://u:${mark}@h.test/`, name: `u:${mark}@h`, timeModified: null }],
            },
          ],
        },
      ],
      BASE,
      () => Promise.resolve(),
    );
    expect(refused.unsupported).toEqual(['link 2']);
    const planned = items.map((item) => ({ ...item, file: undefined }));
    expect(JSON.stringify([planned, unsupported])).not.toContain(mark);
    expect(items.length).toBeGreaterThan(1000);

    remote.modules = remote.modules.filter((_, at) => at % 7 === 0 || at > 890);
    const report = await runWithText();
    expect(JSON.stringify(report)).not.toContain(mark);
    expect(db.serialize().includes(mark)).toBe(false);
    for (const path of tree()) expect(path + local(path)).not.toContain(mark);
  }, 60_000);

  it('are told apart by ids, and one lost with its secret is in the report', async () => {
    const page = 'https://drive.test/redir';
    remote.summary =
      `<a href="${page}?resid=A%21105">a</a> <a href="${page}?resid=A%21999">b</a> ` +
      `<a href="${page}?key=${TOKEN}1">c</a> <a href="${page}?key=${TOKEN}1">c again</a> ` +
      `<a href="${page}?key=${TOKEN}2">d</a> <a href="${page}?key=${TOKEN}2">d again</a> ` +
      '<iframe src="https://www.youtube.com/embed/videoseries?list=PL1"></iframe>' +
      '<a href="https://www.youtube.com/playlist?list=PL1">list</a>';
    const report = await run();
    expect(report.added).toHaveLength(4);
    expect(report.skipped).toEqual([{ name: 'Week 1/d.url', reason: 'duplicate' }]);
    expect(JSON.stringify(report)).not.toContain(TOKEN);
    remote.modules = [{ id: 8, name: 'M', type: 'url', link: `${page}?key=${TOKEN}3` }];
    expect((await run()).skipped.map((i) => i.name)).toEqual(['Week 1/c.url', 'Week 1/d.url']);
  });

  it('are at most a thousand, and the rest is not taken for gone', async () => {
    remote.summary = Array.from({ length: 1005 }, (_, i) => `https://a.test/${i}`).join(' ');
    let pauses = 0;
    const sections = await moodle.client().getCourseContents('7');
    const course = await courseItems(sections, BASE, () => {
      pauses += 1;
      return Promise.resolve();
    });
    expect(course.items).toHaveLength(1000);
    expect(course.keys.size).toBe(1005);
    expect(course.unsupported).toEqual(['+5 links']);
    expect(pauses).toBeGreaterThan(1005);
  });

  it('are reported once when gone, not when the text is closed or the link moved', async () => {
    remote.modules = [label(5, `<a href="${video}">v</a>`), label(6, 'x')];
    await run();
    remote.modules = [label(5, '', false), label(6, 'x')];
    expect((await run()).removed).toEqual([]);
    remote.modules = [label(5, 'x'), label(6, `<a href="${video}">v</a>`)];
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });
    remote.modules = [label(5, 'x'), label(6, 'x')];
    expect((await run()).removed).toEqual([{ path: 'slides/Week 1/v.url', kind: 'other' }]);
    expect((await run()).removed).toEqual([]);
  });

  it('of a closed section are not gone', async () => {
    const section = { id: 3, name: 'S', modules: [] };
    let sent: object = { ...section, summary: 'https://a.test/x' };
    remote.contents = (response) => json(response, [sent]);
    expect((await run()).added).toHaveLength(1);
    sent = { ...section, uservisible: false };
    expect((await run()).removed).toEqual([]);
    sent = section;
    expect((await run()).removed).toHaveLength(1);
  });
});

describe('names', () => {
  it('keeps two different files with one name apart, in any case', async () => {
    remote.modules = [1, 2, 3].map((id) => ({ id, name: `M${id}`, type: 'resource' }));
    remote.files = [
      { module: 1, name: 'week.pdf', body: 'first' },
      { module: 2, name: 'week.pdf', body: 'second' },
      { module: 3, name: 'WEEK.pdf', body: 'third' },
    ];
    const { added } = await run();
    expect(added.map((i) => local(i.path))).toEqual(['first', 'second', 'third']);
    expect(new Set(added.map((i) => i.path.toLowerCase())).size).toBe(3);
    remote.files[1]!.body = 'second, new';
    const { updated } = await run();
    expect(updated.map((i) => i.path)).toEqual([added[1]!.path]);
    expect(local('slides/week.pdf')).toBe('first');
  });

  it('keeps one copy of the same content', async () => {
    remote.modules = [1, 2].map((id) => ({ id, name: `M${id}`, type: 'resource' }));
    remote.files = [
      { module: 1, name: 'a.pdf', body: 'same' },
      { module: 2, name: 'b.pdf', body: 'same' },
    ];
    expect((await run()).skipped).toEqual([{ name: 'b.pdf', reason: 'duplicate' }]);
    expect(tree()).toEqual(['slides/a.pdf']);
    await run();
    expect(downloads()).toHaveLength(2);
    // One of them changes: the other keeps its content.
    remote.files[1]!.body = 'b changed';
    await run();
    expect(local('slides/a.pdf')).toBe('same');
    expect(local('slides/b.pdf')).toBe('b changed');
  });

  it('never overwrites a file it did not bring, nor a copy the student changed', async () => {
    remote.modules = [{ id: 1, name: 'M', type: 'resource' }];
    remote.files = [{ module: 1, name: 'a.pdf', body: 'v1' }];
    writeFileSync(join(root, 'trade/slides/a.pdf'), 'mine');
    const [first] = (await run()).added;
    expect(local('slides/a.pdf')).toBe('mine');
    expect(local(first!.path)).toBe('v1');

    writeFileSync(join(root, 'trade', first!.path), 'v1 with my notes');
    remote.files[0]!.body = 'version 2';
    const [second] = (await run()).updated;
    expect(local(first!.path)).toBe('v1 with my notes');
    expect(local(second!.path)).toBe('version 2');
  });

  it('writes a folder whose name is taken by a file', async () => {
    remote.modules = [
      { id: 1, name: 'M', type: 'resource' },
      { id: 2, name: 'unit', type: 'folder' },
    ];
    remote.files = [
      { module: 1, name: 'unit', body: 'a file' },
      { module: 2, name: 'x.pdf', body: 'in the folder' },
    ];
    expect((await run()).added.map((i) => i.path)).toEqual(['slides/unit', 'slides/x.pdf']);
  });

  it('nothing leaves the course, whatever Moodle calls it', async () => {
    const outside = tree(root);
    const names = [
      '../../evil.pdf',
      '/etc/evil.pdf',
      '..\\..\\evil.pdf',
      'C:\\evil.pdf',
      '..',
      '.',
      'nul\0byte.pdf',
      'CON .txt',
      'a\ud800.pdf',
      `${'ї'.repeat(300)}.pdf`,
    ];
    remote.modules = [{ id: 1, name: '../../..', type: 'folder' }];
    const folders = ['/../../../up/', '/a/../../../b/', '/~/', '/C:/x/'];
    remote.files = names.map((name, i) => ({
      module: 1,
      name,
      folder: folders[i % folders.length]!,
      path: `/n${i}`,
      body: `${i}`,
    }));
    const { added, skipped } = await run();
    expect(skipped).toEqual([]);
    expect(added).toHaveLength(names.length);
    expect(tree()).toHaveLength(names.length);
    expect(tree(root).filter((path) => !path.startsWith('trade/'))).toEqual(outside);
    expect(readdirSync(tmp)).toEqual(['library']);
  });

  it('does not write through symlinks: a section, a folder inside it, a file', async () => {
    remote.modules = [{ id: 1, name: 'unit', type: 'folder' }];
    remote.files = [
      { module: 1, name: 'x.pdf', body: 'x' },
      { module: 1, name: 'y.pdf', folder: '/deep/', body: 'y' },
    ];
    const elsewhere = join(root, 'other', 'slides');
    symlinkSync(elsewhere, join(root, 'trade/slides/unit'), 'junction');
    expect((await run()).skipped).toEqual([
      { name: 'unit/x.pdf', reason: 'outside_source' },
      { name: 'unit/deep/y.pdf', reason: 'outside_source' },
    ]);
    expect(downloads()).toEqual([]);

    rmSync(join(root, 'trade/slides/unit'));
    mkdirSync(join(root, 'trade/slides/unit'));
    symlinkSync(join(tmp, 'nowhere.pdf'), join(root, 'trade/slides/unit/x.pdf'));
    expect((await run()).skipped).toEqual([]);
    expect(existsSync(join(tmp, 'nowhere.pdf'))).toBe(false);
    expect(lstatSync(join(root, 'trade/slides/unit/x.pdf')).isSymbolicLink()).toBe(true);

    rmSync(join(root, 'trade/slides'), { recursive: true });
    symlinkSync(elsewhere, join(root, 'trade/slides'), 'junction');
    moodle.seen.length = 0;
    expect(await failureOf()).toMatchObject({ code: 'failed', detail: 'library_path' });
    expect(moodle.seen).toHaveLength(0);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('makes keys that tell apart names that look the same as paths', async () => {
    const file = (key: string) => ({
      key,
      url: BASE,
      name: 'a.pdf',
      folders: ['_'],
      size: 1,
      timeModified: 1,
      mimeType: null,
    });
    const module = {
      id: 1,
      type: 'folder',
      name: 'M',
      descriptionHtml: '',
      available: true,
      links: [],
      files: [file('/?/a.pdf'), file('/*/a.pdf'), file('/*/a.pdf'), file(`/${'x'.repeat(5000)}`)],
    };
    const { items } = await courseItems(
      [{ id: 1, name: '', summaryHtml: '', available: true, modules: [module] }],
      BASE,
      () => Promise.resolve(),
    );
    expect(items.slice(0, 3).map((i) => i.key)).toEqual(['1/?/a.pdf', '1/*/a.pdf', '1/*/a.pdf#2']);
    expect(items[3]!.key).toMatch(/^1\/sha256:[0-9a-f]{64}$/);
  });
});

describe('interruptions', () => {
  const broken = (response: ServerResponse): void => {
    response.writeHead(200, { 'content-length': '100' });
    response.write('half', () => response.destroy());
  };

  it('a broken download keeps the old version and is repeated by the next sync', async () => {
    twoFilesAndVideo();
    await run();
    Object.assign(remote.files[0]!, { body: 'lecture one, new', respond: broken });
    remote.files.push({ module: 12, name: 'r2.pdf', body: 'reading two' });
    const changes = await run();
    expect(changes.skipped).toEqual([{ name: 'l1.pdf', reason: 'download_failed' }]);
    expect(changes.added.map((i) => i.path)).toEqual(['slides/Readings/r2.pdf']);
    expect(local('slides/l1.pdf')).toBe('lecture one');

    delete remote.files[0]!.respond;
    moodle.seen.length = 0;
    expect((await run()).updated.map((i) => i.path)).toEqual(['slides/l1.pdf']);
    expect(downloads()).toHaveLength(1);
    expect(local('slides/l1.pdf')).toBe('lecture one, new');
    expect(tree().some((path) => path.includes('.moodle-sync') || path.includes('.part'))).toBe(
      false,
    );
  });

  it('does not accept a file shorter than Moodle said', async () => {
    remote.modules = [{ id: 11, name: 'L', type: 'resource' }];
    remote.files = [{ module: 11, name: 'l.pdf', body: 'cut off', size: 5000 }];
    expect((await run()).skipped).toEqual([{ name: 'l.pdf', reason: 'download_failed' }]);
    expect(tree()).toEqual([]);
    expect(states()).toEqual([['11/l.pdf', 'error']]);
  });

  it('a cancelled sync writes nothing more, and the next one goes on from there', async () => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = ['a', 'b', 'c'].map((n) => ({ module: 11, name: `${n}.pdf`, body: n }));
    const controller = new AbortController();
    remote.files[1]!.respond = (response) => {
      response.write('b');
      setTimeout(() => controller.abort(), 20);
    };
    await expect(run({ signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
    expect(tree()).toEqual(['slides/F/a.pdf']);
    expect(states()).toEqual([['11/a.pdf', 'ok']]);

    delete remote.files[1]!.respond;
    moodle.seen.length = 0;
    expect((await run()).added.map((i) => i.path)).toEqual(['slides/F/b.pdf', 'slides/F/c.pdf']);
    expect(downloads()).toHaveLength(2);
  });

  it('an abort at any request leaves files and records in step', async () => {
    twoFilesAndVideo();
    for (let stopAt = 1; stopAt <= 4; stopAt += 1) {
      const controller = new AbortController();
      let count = 0;
      const stopping = createMoodleSource({
        getToken: () => TOKEN,
        limits: { pauseMs: 0 },
        fetch: async (url, init) => {
          const response = await moodle.fetch(url, init);
          count += 1;
          if (count === stopAt) controller.abort();
          return response;
        },
      });
      await expect(stopping(context({ signal: controller.signal }))).rejects.toMatchObject({
        code: 'cancelled',
      });
      const recorded = new MaterialFileRepository(db).list('trade').map((f) => f.rel_path);
      expect(tree()).toEqual(recorded);
      db.exec('DELETE FROM material_files; DELETE FROM sync_state');
      rmSync(join(root, 'trade'), { recursive: true });
    }
  });

  it('does not put a finished file in place after an abort', async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const writer = new LibraryWriter({
      courseId: 'trade',
      sourceId: 'src1',
      library,
      db,
      signal,
      dropText: () => Promise.resolve(),
    });
    const module = { id: 1, name: 'M', type: 'url', descriptionHtml: '', available: true };
    const link = { url: 'https://example.test/', name: 'Link', timeModified: null };
    const { items } = await courseItems(
      [
        {
          id: 1,
          name: '',
          summaryHtml: '',
          available: true,
          modules: [{ ...module, files: [], links: [link] }],
        },
      ],
      BASE,
      () => Promise.resolve(),
    );
    const staged = await writer.stageText('done');
    controller.abort();
    await expect(writer.save(items[0]!, staged)).rejects.toMatchObject({ code: 'cancelled' });
    await writer.cleanUp();
    expect(tree()).toEqual([]);
    expect(new MaterialFileRepository(db).list('trade')).toEqual([]);
  });

  it('a full disk stops the sync, keeps what is there and is not hidden as success', async () => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = ['a', 'b', 'c'].map((n) => ({
      module: 11,
      name: `${n}.pdf`,
      body: n.repeat(9),
    }));
    disk.left = 12;
    expect(await failureOf()).toMatchObject({ code: 'failed', detail: 'output_failed' });
    expect(downloads()).toHaveLength(2);
    expect(tree()).toEqual(['slides/F/a.pdf']);
    expect(local('slides/F/a.pdf')).toBe('aaaaaaaaa');

    disk.left = Infinity;
    moodle.seen.length = 0;
    expect((await run()).added).toHaveLength(2);
    expect(downloads()).toHaveLength(2);
  });

  it.each([
    ['ENOSPC', 1],
    ['EACCES', 2],
  ])('%s while a file goes in: %i downloads', async (code, count) => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = ['a', 'b'].map((n) => ({ module: 11, name: `${n}.pdf`, body: n }));
    disk.rename = code;
    if (code === 'ENOSPC')
      expect(await failureOf()).toMatchObject({ code: 'failed', detail: code });
    else expect((await run()).skipped).toHaveLength(2);
    expect(downloads()).toHaveLength(count);
    expect(tree()).toEqual([]);
  });

  it('clears what a crash left and knows a file that came without its record', async () => {
    twoFilesAndVideo();
    mkdirSync(join(root, 'trade/.moodle-sync-old'));
    writeFileSync(join(root, 'trade/.moodle-sync-old/.x.part'), 'half');
    // The file goes in, its record does not.
    db.exec(`CREATE TRIGGER crash BEFORE INSERT ON material_files WHEN new.rel_path LIKE '%l1.pdf'
      BEGIN SELECT RAISE(ABORT, 'crash'); END`);
    expect(await failureOf()).toMatchObject({ code: 'failed' });
    expect(tree()).toContain('slides/l1.pdf');
    expect(new MaterialFileRepository(db).get('trade', 'slides/l1.pdf')).toBeUndefined();
    db.exec('DROP TRIGGER crash');
    await run();
    expect(tree()).toEqual([
      'slides/Lecture video.url',
      'slides/Readings/week 1/r1.docx',
      'slides/l1.pdf',
    ]);

    // The same for a new version: the file was replaced, the record was not.
    remote.files[0]!.body = 'lecture one, new';
    writeFileSync(join(root, 'trade/slides/l1.pdf'), 'lecture one, new');
    expect((await run()).updated.map((i) => i.path)).toEqual(['slides/l1.pdf']);
    expect(tree()).toHaveLength(3);
  });

  it('brings back a file deleted from the library', async () => {
    twoFilesAndVideo();
    await run();
    rmSync(join(root, 'trade/slides/l1.pdf'));
    moodle.seen.length = 0;
    await run();
    expect(downloads()).toHaveLength(1);
    expect(local('slides/l1.pdf')).toBe('lecture one');
  });
});

describe('the site', () => {
  it.each([
    ['needs_login', 'invalidtoken'],
    ['not_found', 'invalidrecord'],
    ['not_found', 'errorcoursecontextnotvalid'],
    ['unreachable', 'sitemaintenance'],
    ['failed', 'somethingelse'],
  ])('%s when the course answers %s', async (code, errorcode) => {
    remote.contents = (response) => json(response, failure(errorcode));
    expect(await failureOf()).toMatchObject({ code });
  });

  it('needs a login without a token and asks Moodle nothing', async () => {
    token = undefined;
    expect(await failureOf()).toMatchObject({ code: 'needs_login' });
    expect(moodle.seen).toHaveLength(0);
  });

  it('a token that dies in the middle needs a login; what came before stays', async () => {
    twoFilesAndVideo();
    remote.files[1]!.respond = (r) => json(r, { error: 'x', errorcode: 'invalidtoken' }, 403);
    expect(await failureOf()).toMatchObject({ code: 'needs_login', detail: 'invalid_token' });
    expect(tree()).toContain('slides/l1.pdf');
    token = 'f'.repeat(32);
    delete remote.files[1]!.respond;
    moodle.seen.length = 0;
    expect((await run()).added).toHaveLength(1);
    expect(moodle.seen[0]!.body.get('wstoken')).toBe(token);
  });

  it('says how many files came before it stopped: no links, failures or copies', async () => {
    remote.modules = [
      { id: 1, name: 'M', type: 'folder' },
      { id: 2, name: 'Site', type: 'url', link: 'https://site.example.test/' },
    ];
    const stop = (response: ServerResponse) => json(response, failure('sitemaintenance'));
    remote.files = [
      { module: 1, name: 'a.pdf', body: 'one' },
      { module: 1, name: 'b.pdf', body: 'one' },
      { module: 1, name: 'c.pdf', body: '', respond: (r) => void r.writeHead(404).end() },
      { module: 1, name: 'd.pdf', body: 'four' },
      { module: 1, name: 'e.pdf', body: '', respond: stop },
      { module: 1, name: 'f.pdf', body: 'six' },
    ];
    const done: number[] = [];
    const error = await failureOf({ progress: (p) => void done.push(p.done) });
    expect(error).toMatchObject({ code: 'unreachable', detail: 'maintenance', downloadedCount: 2 });
    expect(done.at(-1)).toBe(5);
    expect(tree()).toHaveLength(3);

    remote.contents = stop;
    expect(await failureOf()).toMatchObject({ downloadedCount: 0 });
  });

  it('stops at once under maintenance', async () => {
    twoFilesAndVideo();
    remote.files[0]!.respond = (response) => void response.writeHead(503).end();
    expect(await failureOf()).toMatchObject({ code: 'unreachable', detail: 'maintenance' });
    // Three attempts for the first file, none for the second.
    expect(downloads()).toHaveLength(3);
  });

  it('counts only failures in a row', async () => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = [...'abcdef'].map((n) => ({ module: 11, name: `${n}.pdf`, body: n }));
    for (const index of [0, 1, 3, 4]) {
      remote.files[index]!.respond = (response) => void response.writeHead(500).end();
    }
    expect((await run()).skipped).toHaveLength(4);
    expect(tree()).toEqual(['slides/F/c.pdf', 'slides/F/f.pdf']);
  });

  it('sends one request at a time', async () => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = [...'abcdef'].map((n) => ({ module: 11, name: `${n}.pdf`, body: n }));
    let running = 0;
    let most = 0;
    for (const file of remote.files) {
      file.respond = (response) => {
        most = Math.max(most, (running += 1));
        setTimeout(() => {
          running -= 1;
          response.end(file.body);
        }, 5);
      };
    }
    await run();
    expect(most).toBe(1);
    expect(downloads()).toHaveLength(6);
  });

  it('stops at a long Retry-After, and the next course does not ask either', async () => {
    twoFilesAndVideo();
    remote.files[0]!.respond = (r) => void r.writeHead(429, { 'retry-after': '600' }).end();
    expect(await failureOf()).toMatchObject({ code: 'unreachable', detail: 'rate_limited' });
    expect(downloads()).toHaveLength(1);
    moodle.seen.length = 0;
    const [source] = courseSources(courses[1]!);
    const other = { courseId: 'other', source: source as MoodleSyncContext['source'] };
    expect(await failureOf(other)).toMatchObject({ code: 'unreachable' });
    expect(moodle.seen).toHaveLength(0);
  });

  it('gives up a site that keeps failing, and takes a bad file last the next time', async () => {
    remote.modules = [{ id: 11, name: 'F', type: 'folder' }];
    remote.files = [...'abcde'].map((n) => ({ module: 11, name: `${n}.pdf`, body: n }));
    for (const file of remote.files.slice(0, 3)) {
      file.respond = (response) => void response.writeHead(500).end();
    }
    expect(await failureOf()).toMatchObject({ code: 'unreachable', detail: 'server_error' });
    // Three files, three attempts each.
    expect(downloads()).toHaveLength(9);
    expect(await failureOf()).toMatchObject({ code: 'unreachable' });
    expect(tree()).toEqual(['slides/F/d.pdf', 'slides/F/e.pdf']);
  });

  it('does not ask for files one by one when the site forbids downloads', async () => {
    twoFilesAndVideo();
    remote.site = { ...SITE, downloadfiles: 0 };
    const changes = await run();
    expect(changes.skipped.map((s) => s.reason)).toEqual(['download_failed', 'download_failed']);
    expect(changes.added.map((i) => i.path)).toEqual(['slides/Lecture video.url']);
    expect(downloads()).toEqual([]);
  });
});

describe('the token', () => {
  it('is nowhere but in request bodies, even when the server repeats it everywhere', async () => {
    remote.modules = [
      { id: 11, name: `Module ${TOKEN}`, type: 'folder' },
      { id: 12, name: TOKEN, type: 'url', link: `https://video.example.test/?token=${TOKEN}` },
    ];
    remote.files = [
      { module: 11, name: `${TOKEN}.pdf`, body: 'x' },
      { module: 11, name: 'b.pdf', body: 'y', respond: (r) => json(r, failure('odd')) },
    ];
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const changes = await run();
    // Its address was redacted with the rest of the reply, so the file itself is not found.
    expect(changes.skipped).toHaveLength(2);
    expect(changes.added).toHaveLength(1);
    remote.contents = (response) => json(response, failure(TOKEN));
    const error = await failureOf();

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'")
      .pluck()
      .all() as string[];
    const rows = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    const written = tree().map((path) => [path, local(path)]);
    const all = [changes, String(error), error.stack, { ...error }, error.cause, rows, written];
    expect(JSON.stringify(all)).not.toContain(TOKEN);
    expect(JSON.stringify(rows)).toContain('video.example.test');
    expect(moodle.urls.join()).not.toContain(TOKEN);
    for (const spy of logged) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

describe('deadlines', () => {
  const list = () =>
    new DeadlineRepository(db).list('trade').map((d) => [d.title, d.kind, d.due_at.slice(0, 16)]);
  const at = (iso: string) => Date.parse(iso) / 1000;
  const essay = { id: 21, name: 'Essay', type: 'assign' };

  it('come from the date fields only: none without one, nothing out of a text', async () => {
    remote.modules = [
      { ...essay, due: at('2027-02-10T21:59:00Z') },
      { id: 22, name: 'Report, due 1 March 2027', type: 'assign', task: 'Submit by 2027-03-01' },
      { id: 23, name: 'Test 1', type: 'quiz', due: at('2027-02-03T10:00:00Z') },
      { id: 24, name: 'Practice', type: 'quiz' },
      { id: 25, name: 'Midterm 5 March', type: 'label', html: 'Exam: 05.03.2027' },
    ];
    await run();
    expect(list()).toEqual([
      ['Test 1', 'quiz', '2027-02-03T10:00'],
      ['Essay', 'assignment', '2027-02-10T21:59'],
    ]);
    const [first] = new DeadlineRepository(db).list('trade');
    expect(first).toMatchObject({ source: 'moodle', external_id: 'src1/quiz/23' });
    const asked = moodle.seen.map((r) => r.body.get('courseids[0]')).filter(Boolean);
    expect(asked).toEqual(['7', '7']);
  });

  it('a moved one is updated in place, a dropped or hidden one goes', async () => {
    const task: RemoteModule = { ...essay, due: at('2027-02-10T10:00:00Z') };
    const quiz: RemoteModule = { id: 23, name: 'Test', type: 'quiz', due: at('2027-02-03T10:00Z') };
    remote.modules = [task, quiz];
    await run();
    const before = new DeadlineRepository(db).list('trade');
    db.prepare(
      `INSERT INTO deadlines (id, course_id, title, kind, source, due_at)
       VALUES ('m1', 'trade', 'Final', 'final', 'manual', '2027-06-01T23:59:59.000Z')`,
    ).run();
    task.due = at('2027-02-17T10:00:00Z');
    await run();
    const after = new DeadlineRepository(db).list('trade');
    expect(after.map((d) => d.id)).toEqual([...before.map((d) => d.id), 'm1']);
    expect(list()[1]).toEqual(['Essay', 'assignment', '2027-02-17T10:00']);

    task.open = false;
    await run();
    expect(list().map(([title]) => title)).toEqual(['Test', 'Final']);
    task.open = true;
    await run();
    expect(new DeadlineRepository(db).list('trade')).toMatchObject([{}, { id: before[1]!.id }, {}]);
    // The date is taken away; then the module, and with it the last quiz.
    task.due = 0;
    remote.modules = [task];
    await run();
    expect(list().map(([title]) => title)).toEqual(['Final']);
  });

  it.each(['UTC', 'Europe/Kyiv', 'America/New_York', 'Pacific/Auckland'])(
    'are the same moment in %s, also around a change of the clocks',
    async (zone) => {
      vi.stubEnv('TZ', zone);
      try {
        expect(new Date(0).getTimezoneOffset() === 0).toBe(zone === 'UTC');
        // 23:59 in Kyiv the day before and the day after the clocks change, and twice 03:30.
        const moments = [
          '2027-03-27T21:59:00.000Z',
          '2027-03-28T20:59:00.000Z',
          '2027-10-31T00:30:00.000Z',
          '2027-10-31T01:30:00.000Z',
        ];
        remote.modules = moments.map((moment, i) => ({
          ...{ id: 30 + i, name: `T${i}`, type: 'assign', due: at(moment) },
        }));
        await run();
        const due = new DeadlineRepository(db).list('trade').map((d) => d.due_at);
        expect(due).toEqual(moments);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('stay when Moodle does not say; the files still come and the report names the task', async () => {
    remote.modules = [
      { ...essay, task: 'Write.', due: at('2027-02-10T10:00:00Z') },
      { id: 23, name: 'Test', type: 'quiz', due: at('2027-02-03T10:00:00Z') },
    ];
    remote.files = [{ module: 21, name: 'data.pdf', body: 'data', inTask: 'attachment' }];
    await run();
    const before = list();
    const nothing = (body: object) => (response: ServerResponse) => json(response, body);
    const course = [{ item: 'course', itemid: 7, warningcode: '1', message: 'no' }];
    for (const [assignmentsReply, quizzesReply] of [
      [nothing(failure('accessexception')), nothing(failure('accessexception'))],
      [nothing({ courses: [], warnings: course }), nothing({ quizzes: [], warnings: course })],
      [nothing({ strange: 1 }), nothing([])],
    ]) {
      Object.assign(remote, { assignments: assignmentsReply, quizzes: quizzesReply });
      remote.files.push({ module: 26, name: `${remote.files.length}.pdf`, body: 'x' });
      remote.modules = [...remote.modules.slice(0, 2), { id: 26, name: 'New', type: 'folder' }];
      const report = await run();
      expect(report.skipped.filter((s) => s.reason === 'download_failed')).toEqual([
        { name: 'Essay', reason: 'download_failed' },
        { name: 'Test', reason: 'download_failed' },
      ]);
      expect(report.removed).toEqual([]);
      expect(list()).toEqual(before);
    }
    remote.assignments = nothing(failure('invalidtoken'));
    expect(await failureOf()).toMatchObject({ code: 'needs_login' });
    expect(list()).toEqual(before);
  });

  it('have clean names of a length that the app shows', async () => {
    remote.modules = [
      { id: 31, name: `Zoom pwd=${TOKEN}`, type: 'quiz', due: at('2027-02-01T10:00:00Z') },
      { id: 32, name: 'ї'.repeat(400), type: 'quiz', due: at('2027-02-02T10:00:00Z') },
      { id: 33, name: ' ', type: 'quiz', due: at('2027-02-03T10:00:00Z') },
    ];
    await run();
    expect(list().map(([title]) => title)).toEqual(['quiz 31', 'ї'.repeat(200), 'quiz 33']);
  });
});

describe('assignments', () => {
  const path = 'assignments/Essay/Essay.md';
  const search = (word: string) =>
    new MaterialSearch(db, { isArchived: () => false })
      .search('trade', word)
      .results.map((hit) => hit.path);

  it('keep the task as a note that search finds, with its files next to it', async () => {
    remote.modules = [
      {
        id: 21,
        name: 'Essay',
        type: 'assign',
        task: '<p>Explain <b>dumping</b>.</p><p>2 pages</p>',
      },
    ];
    remote.files = [
      { module: 21, name: 'data.pdf', body: 'data', inTask: 'attachment' },
      { module: 21, name: 'data.pdf', body: 'curve', inTask: 'text', revision: 2 },
    ];
    const { added } = await run();
    expect(added).toEqual([
      { path, kind: 'assignment' },
      { path: 'assignments/Essay/data.pdf', kind: 'assignment' },
      {
        path: expect.stringMatching(/^assignments\/Essay\/data~\w+\.pdf$/) as string,
        kind: 'assignment',
      },
    ]);
    expect(local(path)).toBe('# Essay\n\nExplain dumping.\n\n2 pages\n');
    expect(search('dumping')).toEqual([path]);
    expect(await run()).toEqual({ added: [], updated: [], removed: [], skipped: [] });

    remote.modules[0]!.task = '<p>Explain subsidies.</p>';
    expect((await run()).updated).toEqual([{ path, kind: 'assignment' }]);
    expect([search('dumping'), search('subsidies')]).toEqual([[], [path]]);
  });

  it('closed for now, or not listed, are not gone', async () => {
    const task: RemoteModule = {
      id: 21,
      name: 'Essay',
      type: 'assign',
      task: 'Write https://a.test/',
    };
    remote.modules = [task];
    remote.files = [{ module: 21, name: 'data.pdf', body: 'data', inTask: 'attachment' }];
    await run();
    const files = tree();
    expect(files).toHaveLength(3);
    remote.files = [];
    task.task = null;
    expect((await run()).removed).toEqual([]);
    task.task = 'x';
    task.listed = false;
    expect((await run()).removed).toEqual([]);
    remote.modules = [];
    expect((await run()).removed).toHaveLength(3);
    expect(tree()).toEqual(files);
  });

  it('have no secrets in the file, the database or the report', async () => {
    // Not the token: the client masks that one itself.
    const secret = 'Zq7f31ab90cd';
    remote.modules = [
      {
        ...{ id: 21, name: 'Essay', type: 'assign' },
        task:
          `<p>Join <a href="https://zoom.test/j/1?pwd=${secret}">here</a>, ` +
          `https://zoom.test/j/2?pwd=${secret}&amp;a=1.</p><p>Password:</p><p>${secret}</p>` +
          `<p>Read chapter 2.</p><p>token=${secret}</p>`,
      },
    ];
    const report = await run();
    expect(local(path)).toBe(
      '# Essay\n\nJoin here (https://zoom.test/j/1), https://zoom.test/j/2?a=1.\n\n[…]\n\n[…]\n\nRead chapter 2.\n\n[…]\n',
    );
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(db.serialize().includes(secret)).toBe(false);
    for (const file of tree()) expect(file + local(file)).not.toContain(secret);
  });
});
