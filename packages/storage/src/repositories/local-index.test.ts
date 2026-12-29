import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../database.js';
import { MaterialSearch } from '../search/search.js';
import { LocalIndexRepository } from './local-index.js';
import { MaterialRepository } from './materials.js';

let db: Db;
let index: LocalIndexRepository;
beforeEach(() => {
  ({ db } = openDatabase({ path: ':memory:' }));
  db.exec("INSERT INTO courses (id, title) VALUES ('c1', 'C')");
  index = new LocalIndexRepository(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const PATH = 'slides/a.pdf';
const pages = (count: number, word: string) =>
  Array.from({ length: count }, (_, i) => ({ number: i + 1, text: `${word} ${i}` }));
const document = (count: number, word: string, sha256: string) =>
  ({ courseId: 'c1', relPath: PATH, kind: 'slide', sha256, pages: pages(count, word) }) as const;
const hits = (word: string) =>
  new MaterialSearch(db, { isArchived: () => false }).search('c1', word).total;
/** Every look at the clock is 6 ms later, so a slice of 10 ms is two rows. */
const slowClock = () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 6));
};

describe('LocalIndexRepository', () => {
  it('replaces all pages, in short steps, and shows only a whole document', () => {
    for (const _ of index.write(document(9, 'tariff', 'v1')));
    expect(hits('tariff')).toBe(9);
    slowClock();
    let steps = 0;
    for (const _ of index.write(document(4, 'quota', 'v2'))) {
      steps += 1;
      expect(hits('tariff') + hits('quota')).toBe(0);
      expect(index.isCurrent('c1', PATH, 'v2')).toBe(false);
    }
    expect(steps).toBeGreaterThanOrEqual(5);
    expect(hits('tariff')).toBe(0);
    expect(hits('quota')).toBe(4);
    expect(index.isCurrent('c1', PATH, 'v2')).toBe(true);
    expect(index.isCurrent('c1', PATH, 'v1')).toBe(false);
    new MaterialRepository(db).integrityCheck();
  });

  it('leaves the search index merging by itself, finished or not', () => {
    const automerge = () =>
      db.prepare("SELECT v FROM materials_fts_config WHERE k = 'automerge'").pluck().get();
    slowClock();
    const steps = index.write(document(9, 'tariff', 'v1'));
    steps.next();
    expect(automerge()).toBe(0);
    steps.return();
    expect(automerge()).toBe(4);
    for (const _ of index.write(document(9, 'tariff', 'v1')));
    expect(automerge()).toBe(4);
  });

  it('merges again after a crash in the middle of a document', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tutor-automerge-'));
    const path = join(dir, 'app.db');
    const value = (connection: Db) =>
      connection.prepare("SELECT v FROM materials_fts_config WHERE k = 'automerge'").pluck().get();
    try {
      const first = openDatabase({ path }).db;
      first.exec("INSERT INTO materials_fts(materials_fts, rank) VALUES ('automerge', 0)");
      expect(value(first)).toBe(0);
      first.close();
      const second = openDatabase({ path }).db;
      expect(value(second)).toBe(4);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an unfinished document is hidden and not current', () => {
    slowClock();
    index.write(document(9, 'tariff', 'v1')).next();
    expect(new MaterialRepository(db).listByCourse('c1').length).toBeGreaterThan(0);
    expect(hits('tariff')).toBe(0);
    expect(index.isCurrent('c1', PATH, 'v1')).toBe(false);
    for (const _ of index.write(document(9, 'tariff', 'v1')));
    expect(hits('tariff')).toBe(9);
  });

  it('is not current once the rows are gone or written by someone else', () => {
    for (const _ of index.write(document(2, 'tariff', 'v1')));
    db.exec('DELETE FROM materials');
    expect(index.isCurrent('c1', PATH, 'v1')).toBe(false);

    index.begin('c1', PATH);
    const materials = new MaterialRepository(db);
    materials.replaceDocument({ courseId: 'c1', kind: 'note', relPath: PATH, text: 'essay' });
    expect(hits('essay')).toBe(1);
    index.begin('c1', PATH);
    materials.upsert({ courseId: 'c1', kind: 'note', relPath: PATH, title: 'draft' });
    expect(hits('draft')).toBe(1);
  });

  it('remembers why there is no text', () => {
    for (const _ of index.write({ ...document(0, '', 'v1') }));
    expect(index.problem('c1', PATH)).toBe('no_text');
    expect(index.isCurrent('c1', PATH, 'v1')).toBe(true);
    index.fail('c1', PATH, { sha256: 'v2', code: 'encrypted', retry: false });
    expect(index.isCurrent('c1', PATH, 'v2')).toBe(true);
    index.fail('c1', PATH, { sha256: 'v2', code: 'unexpected', retry: 2 });
    expect(index.failures('c1', PATH, 'v2')).toBe(2);
    expect(index.failures('c1', PATH, 'v3')).toBe(0);
    expect(index.isCurrent('c1', PATH, 'v2')).toBe(false);
    expect(index.problem('c1', PATH)).toBe('unexpected');
  });
});
