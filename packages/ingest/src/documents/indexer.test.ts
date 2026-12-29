import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourseConfig } from '@tutor/contracts';
import {
  Library,
  LocalIndexRepository,
  MaterialFileRepository,
  MaterialRepository,
  MaterialSearch,
  openDatabase,
  syncCoursesFromConfig,
  type Db,
} from '@tutor/storage';
import { CourseIndexer, type IndexDocumentOptions } from './indexer.js';
import { makePdf, makePptx } from './test-fixtures.js';

// Each PDF starts a worker thread, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const courses = [CourseConfig.parse({ id: 'trade', title: 'Trade' })];
let tmp: string;
let db: Db;
let library: Library;
let abort: AbortController;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tutor-indexer-'));
  library = new Library({ libraryPath: join(tmp, 'library'), courses });
  ({ db } = openDatabase({ path: ':memory:' }));
  syncCoursesFromConfig(db, library, courses);
  abort = new AbortController();
});
afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

function put(path: string, body: Buffer | string, sha256 = 'v1'): void {
  writeFileSync(library.resolveInCourse('trade', path), body);
  new MaterialFileRepository(db).upsert({
    courseId: 'trade',
    relPath: path,
    sha256,
    kind: 'slide',
  });
}
const indexer = (documents?: IndexDocumentOptions) =>
  new CourseIndexer({ courseId: 'trade', library, db, signal: abort.signal, documents });
const find = (word: string) =>
  new MaterialSearch(db, { isArchived: () => false })
    .search('trade', word)
    .results.map((hit) => `${hit.path}#${hit.page}`);

describe('CourseIndexer', () => {
  it('reads PDFs and presentations page by page, once', async () => {
    put('slides/a.pdf', makePdf([['Попит'], null, ['Пропозиція']]));
    put('slides/b.pptx', makePptx([{ file: 1, paragraphs: [['Мито']] }]));
    put('slides/c.docx', 'x');
    expect(await indexer().indexAll()).toEqual([]);
    expect(find('пропозиція')).toEqual(['slides/a.pdf#3']);
    expect(find('мито')).toEqual(['slides/b.pptx#1']);
    expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'unchanged' });
    expect(await indexer().index('slides/c.docx')).toEqual({ status: 'unsupported' });
    expect(await indexer().index('slides/none.pdf')).toEqual({ status: 'unsupported' });
  });

  it('records a scan and a broken file, and does not read them again', async () => {
    put('slides/scan.pdf', makePdf([null]));
    put('slides/broken.pdf', 'broken');
    put('slides/good.pdf', makePdf([['fine']]));
    expect(await indexer().indexAll()).toEqual([{ path: 'slides/broken.pdf', code: 'corrupted' }]);
    expect(find('fine')).toEqual(['slides/good.pdf#1']);
    const index = new LocalIndexRepository(db);
    expect(index.problem('trade', 'slides/scan.pdf')).toBe('no_text');
    expect(index.problem('trade', 'slides/broken.pdf')).toBe('corrupted');
    expect(index.problem('trade', 'slides/good.pdf')).toBeNull();
    expect(await indexer().index('slides/scan.pdf')).toEqual({ status: 'unchanged' });
    expect(await indexer().index('slides/broken.pdf')).toEqual({ status: 'unchanged' });
    // A new version gets another try.
    put('slides/broken.pdf', makePdf([['mended']]), 'v2');
    expect(await indexer().index('slides/broken.pdf')).toEqual({ status: 'indexed' });
    expect(index.problem('trade', 'slides/broken.pdf')).toBeNull();
  });

  it('a new version that cannot be read leaves nothing of the old text', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    await indexer().indexAll();
    put('slides/a.pdf', 'broken', 'v2');
    expect(await indexer().index('slides/a.pdf')).toMatchObject({ status: 'failed' });
    expect(find('quota')).toEqual([]);
  });

  it('tries again when the reader itself was missing', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    const broken = { limits: { maxPages: -1 } };
    expect(await indexer(broken).index('slides/a.pdf')).toMatchObject({ status: 'failed' });
    expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'indexed' });
  });

  it('tries again after a timeout, but not twice in one sync', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    const hurried = indexer({ limits: { timeoutMs: 1 } });
    expect(await hurried.index('slides/a.pdf')).toEqual({ status: 'failed', code: 'timeout' });
    expect(await hurried.index('slides/a.pdf')).toEqual({ status: 'unchanged' });
    expect(await hurried.indexAll()).toEqual([]);
    expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'indexed' });
  });

  it.each([
    ['timeout', { timeoutMs: 1 }],
    ['out_of_memory', { maxMemoryMb: 1 }],
  ])(
    'gives up after three syncs that ended in %s, until the file changes',
    async (code, limits) => {
      put('slides/a.pdf', makePdf([['quota']]));
      for (let sync = 1; sync <= 3; sync += 1) {
        expect(await indexer({ limits }).index('slides/a.pdf')).toEqual({ status: 'failed', code });
      }
      expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'unchanged' });
      put('slides/a.pdf', makePdf([['quota']]), 'v2');
      expect(await indexer({ limits }).index('slides/a.pdf')).toEqual({ status: 'failed', code });
      expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'indexed' });
    },
  );

  it('does not blame the document when the reader cannot be opened', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    expect(await indexer({ pdfjsRoot: join(tmp, 'nowhere') }).index('slides/a.pdf')).toEqual({
      status: 'failed',
      code: 'unavailable',
    });
    expect(await indexer().index('slides/a.pdf')).toEqual({ status: 'indexed' });
  });

  it('does not count a reader that cannot be opened as a try of the document', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    const index = async (options: { pdfjsRoot?: string; limits?: { timeoutMs: number } }) => {
      const outcome = await indexer(options).index('slides/a.pdf');
      return outcome.status === 'failed' ? outcome.code : outcome.status;
    };
    const away = { pdfjsRoot: join(tmp, 'nowhere') };
    const slow = { limits: { timeoutMs: 1 } };
    const outcomes: string[] = [];
    for (const options of [away, away, away, slow, away, slow, away, slow, {}]) {
      outcomes.push(await index(options));
    }
    expect(outcomes.slice(0, 4)).toEqual(['unavailable', 'unavailable', 'unavailable', 'timeout']);
    expect(outcomes.slice(-2)).toEqual(['timeout', 'unchanged']);
  });

  it('removes the text of a file that is no longer on the disk', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    await indexer().indexAll();
    rmSync(library.resolveInCourse('trade', 'slides/a.pdf'));
    await indexer().indexAll();
    expect(find('quota')).toEqual([]);
    expect(new MaterialFileRepository(db).list('trade')).toHaveLength(1);
  });

  it('stops on abort; the old text is hidden, and the next run finishes the work', async () => {
    put('slides/a.pdf', makePdf([['old']]));
    await indexer().indexAll();
    put('slides/a.pdf', makePdf([['new']]), 'v2');
    const reading = indexer().index('slides/a.pdf');
    abort.abort();
    await expect(reading).rejects.toMatchObject({ code: 'cancelled' });
    expect(find('old')).toEqual([]);
    abort = new AbortController();
    await indexer().indexAll();
    expect(find('new')).toEqual(['slides/a.pdf#1']);
    expect(find('old')).toEqual([]);
  });

  it.each(['removed', 'replaced'])('stops writing the text of a file that was %s', async (how) => {
    const slides = Array.from({ length: 40 }, (_, i) => ({
      file: i + 1,
      paragraphs: [['quota']],
    }));
    put('slides/a.pptx', makePptx(slides));
    const files = new MaterialFileRepository(db);
    const rows = () => new MaterialRepository(db).listByCourse('trade').length;
    // Every look at the clock is 6 ms later, so a slice is a few pages on any machine.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 6));
    // The task of another source, as soon as the first pages are in.
    let before = 0;
    let done = false;
    const other = () => {
      if (!done) setImmediate(other);
      if (before > 0 || rows() === 0) return;
      before = rows();
      if (how === 'removed') files.delete('trade', 'slides/a.pptx');
      else
        files.upsert({ courseId: 'trade', relPath: 'slides/a.pptx', sha256: 'v2', kind: 'slide' });
    };
    other();
    try {
      expect(await indexer().index('slides/a.pptx')).toEqual({ status: 'unchanged' });
    } finally {
      done = true;
      clock.mockRestore();
    }
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(40);
    expect(rows()).toBe(how === 'removed' ? 0 : before);
    expect(find('quota')).toEqual([]);
  });

  it('writes nothing for a file that was removed while it was read', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    const reading = indexer().index('slides/a.pdf');
    new MaterialFileRepository(db).delete('trade', 'slides/a.pdf');
    await reading;
    expect(new MaterialRepository(db).listByCourse('trade')).toEqual([]);
  });
});
