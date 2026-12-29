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

  it('writes nothing for a file that was removed while it was read', async () => {
    put('slides/a.pdf', makePdf([['quota']]));
    const reading = indexer().index('slides/a.pdf');
    new MaterialFileRepository(db).delete('trade', 'slides/a.pdf');
    await reading;
    expect(new MaterialRepository(db).listByCourse('trade')).toEqual([]);
  });
});
