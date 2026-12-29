import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CourseConfig, placeMaterial } from '@tutor/contracts';
import { openDatabase, type Db } from '../database.js';
import { MaterialSearch } from '../search/search.js';
import { CourseRepository } from './courses.js';
import { DeadlineRepository } from './deadlines.js';
import { MaterialFileRepository } from './material-files.js';
import { MaterialSourceRepository } from './material-sources.js';
import { MaterialRepository } from './materials.js';
import { SourceStateRepository, SyncStateRepository } from './sync.js';

let db: Db;
let files: MaterialFileRepository;
let links: MaterialSourceRepository;
let materials: MaterialRepository;

beforeEach(() => {
  db = openDatabase({ path: ':memory:' }).db;
  new CourseRepository(db).upsertFromConfig(CourseConfig.parse({ id: 'c1', title: 'C' }));
  files = new MaterialFileRepository(db);
  links = new MaterialSourceRepository(db);
  materials = new MaterialRepository(db);
});
afterEach(() => {
  db.close();
});

const file = { courseId: 'c1', relPath: 'slides/a.pdf', sha256: 'h1', kind: 'slide' as const };
const link = { courseId: 'c1', sourceId: 's1', externalKey: 'a.pdf', relPath: 'slides/a.pdf' };

describe('material files and sources', () => {
  it('keeps the student choices and source links over a new version', () => {
    files.upsert(file);
    links.link(link);
    expect(files.setHidden('c1', './slides/a.pdf', true)).toBe(true);
    files.setKindOverride('c1', 'slides/a.pdf', 'syllabus');
    expect(files.upsert({ ...file, relPath: 'slides//a.pdf', sha256: 'h2' })).toMatchObject({
      sha256: 'h2',
      hidden: 1,
      kind_override: 'syllabus',
    });
    expect(files.list('c1')).toHaveLength(1);
    expect(links.list('c1')).toHaveLength(1);
    expect(files.setHidden('c1', 'slides/none.pdf', true)).toBe(false);
  });

  it('writes the file row and its pages in one transaction', () => {
    const doc = { ...file, pages: [{ number: 1, text: 'попит' }] };
    materials.replaceDocument(doc);
    expect(files.get('c1', 'slides/a.pdf')).toMatchObject({ sha256: 'h1', kind: 'slide' });

    const twice = [doc.pages[0]!, doc.pages[0]!];
    expect(() => materials.replaceDocument({ ...doc, sha256: 'h2', pages: twice })).toThrow(
      /UNIQUE/,
    );
    expect(files.get('c1', 'slides/a.pdf')?.sha256).toBe('h1');
    expect(materials.find('c1', 'slides/a.pdf', 1)?.sha256).toBe('h1');

    // A scan is still a file of the course, but nothing of it counts as indexed.
    const scan = { ...doc, sha256: 'h3', pages: [{ number: 1, text: '' }] };
    expect(materials.replaceDocument(scan).status).toBe('no_text');
    expect(files.get('c1', 'slides/a.pdf')?.sha256).toBe('h3');
    expect(materials.listByCourse('c1')).toEqual([]);
    expect(materials.replaceDocument(scan).status).toBe('no_text');
  });

  it('leaves hidden files out of search and filters by the chosen kind', () => {
    files.upsert(file);
    materials.replaceDocument({ ...file, pages: [{ number: 1, text: 'попит' }] });
    materials.replaceDocument({ courseId: 'c1', kind: 'note', relPath: 'n.md', text: 'попит' });
    const finder = new MaterialSearch(db, { isArchived: () => false });
    const paths = (kinds?: 'syllabus'[]) =>
      finder.search('c1', 'попит', { kinds }).results.map((hit) => hit.path);

    files.setKindOverride('c1', 'slides/a.pdf', 'syllabus');
    expect(paths(['syllabus'])).toEqual(['slides/a.pdf']);
    files.setHidden('c1', 'slides/a.pdf', true);
    expect(paths()).toEqual(['n.md']);
    expect(finder.search('c1', 'попит').total).toBe(1);
  });

  it('links two sources to one file and reports what a removal orphans', () => {
    db.transaction(() => {
      links.link(link); // before the file row: checked at commit
      files.upsert(file);
    })();
    links.link({ ...link, sourceId: 's2' });
    files.upsert({ ...file, relPath: 'slides/b.pdf' });
    links.link({ ...link, externalKey: 'b.pdf', relPath: 'slides/b.pdf' });
    expect(() => links.link({ ...link, relPath: 'slides/none.pdf' })).toThrow(/FOREIGN KEY/);
    expect(() => links.link({ ...link, externalKey: '/abs' })).toThrow();

    expect(
      placeMaterial(
        { sourceId: 's3', externalKey: 'x', wanted: 'x.pdf', sha256: 'h1' },
        files.libraryFiles('c1'),
      ),
    ).toBe('slides/a.pdf');
    expect(links.unlinkSource('c1', 's1')).toEqual(['slides/b.pdf']);
    expect(links.list('c1')).toMatchObject([{ source_id: 's2' }]);
  });

  it('deletes a file with its links and pages', () => {
    files.upsert(file);
    links.link(link);
    materials.replaceDocument({ ...file, pages: [{ number: 1, text: 'x' }] });
    expect(files.delete('c1', 'slides/a.pdf')).toBe(true);
    expect(links.list('c1')).toEqual([]);
    expect(materials.listByCourse('c1')).toEqual([]);
  });
});

describe('sync state', () => {
  it('keeps the last report while a source syncs again or fails', () => {
    const state = new SourceStateRepository(db);
    const key = { courseId: 'c1', sourceId: 's1' };
    state.save({ ...key, status: 'ok', lastSyncedAt: new Date('2026-01-01T00:00:00.000Z') });
    state.save({ ...key, status: 'error', errorCode: 'needs_login' });
    expect(state.get('c1', 's1')).toMatchObject({
      status: 'error',
      error_code: 'needs_login',
      last_synced_at: '2026-01-01T00:00:00.000Z',
    });
    state.save({ ...key, status: 'syncing' });
    expect(state.list('c1')).toMatchObject([{ status: 'syncing', error_code: null }]);
    state.delete('c1', 's1');
    expect(state.get('c1', 's1')).toBeUndefined();
  });

  it('keeps the items of two sources apart', () => {
    const items = new SyncStateRepository(db);
    const key = { courseId: 'c1', kind: 'moodle_file' as const, externalKey: '42' };
    items.put({ ...key, sourceId: 'm1', etagOrHash: 'a' });
    items.put({ ...key, sourceId: 'm2', etagOrHash: 'b' });
    items.put({ ...key, sourceId: 'm1', etagOrHash: 'c' });
    expect(items.get({ ...key, sourceId: 'm1' })?.etag_or_hash).toBe('c');
    expect(items.get({ ...key, sourceId: 'm2' })?.etag_or_hash).toBe('b');
    expect(items.deleteSource('c1', 'm1')).toBe(1);
  });
});

describe('deadlines of Moodle', () => {
  const day = (date: string) => new Date(`2027-02-${date}T10:00:00.000Z`);
  const essay = { key: '7', title: 'Essay', kind: 'assignment' as const, dueAt: day('10') };

  it('are replaced under one prefix, keep their id and change only when they differ', () => {
    const repo = new DeadlineRepository(db);
    repo.replaceMoodle('c1', 's1/assign/', [essay], day('01'));
    repo.replaceMoodle('c1', 's1/quiz/', [{ ...essay, kind: 'quiz', dueAt: day('11') }], day('01'));
    repo.replaceMoodle('c1', 's10/assign/', [{ ...essay, dueAt: day('12') }], day('01'));
    const first = repo.list('c1');
    expect(new Set(first.map((d) => d.id)).size).toBe(3);

    repo.replaceMoodle('c1', 's1/assign/', [essay], day('02'));
    expect(repo.list('c1')).toEqual(first);
    repo.replaceMoodle('c1', 's1/assign/', [{ ...essay, dueAt: day('20') }], day('03'));
    expect(repo.list('c1').at(-1)).toEqual({
      ...first[0],
      due_at: '2027-02-20T10:00:00.000Z',
      updated_at: '2027-02-03T10:00:00.000Z',
    });
    repo.replaceMoodle('c1', 's1/assign/', []);
    expect(repo.list('c1')).toEqual(first.slice(1));
  });
});
