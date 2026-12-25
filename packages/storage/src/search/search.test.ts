import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourseConfig, SearchMaterialHit } from '@tutor/contracts';
import { openDatabase, type Db } from '../database.js';
import { CourseRepository } from '../repositories/courses.js';
import { MaterialFileRepository } from '../repositories/material-files.js';
import { MaterialRepository, type DocumentInput } from '../repositories/materials.js';
import { MaterialSearch, type SearchOptions } from './search.js';

let db: Db;
let materials: MaterialRepository;
let finder: MaterialSearch;
const archived = new Set<string>();

beforeEach(() => {
  db = openDatabase({ path: ':memory:' }).db;
  const courses = new CourseRepository(db);
  for (const id of ['c1', 'c2']) courses.upsertFromConfig(CourseConfig.parse({ id, title: id }));
  materials = new MaterialRepository(db);
  archived.clear();
  finder = new MaterialSearch(db, { isArchived: (id) => archived.has(id) });
});
afterEach(() => {
  db.close();
});

function index(
  relPath: string,
  texts: string[],
  extra: Partial<Pick<DocumentInput, 'courseId' | 'kind' | 'sha256' | 'title'>> = {},
) {
  return materials.replaceDocument({
    courseId: 'c1',
    kind: 'slide',
    relPath,
    pages: texts.map((text, i) => ({ number: i + 1, text })),
    ...extra,
  });
}
const search = (query: string, options?: SearchOptions) =>
  finder.search('c1', query, options).results;
const pages = (query: string) => search(query).map((hit) => hit.page);
const rowCount = () => db.prepare('SELECT count(*) FROM materials').pluck().get();

describe('indexing a document', () => {
  it('reindexes a changed file and leaves an unchanged one alone', () => {
    expect(index('slides/a.pdf', ['старий попит'], { sha256: 'h1' }).status).toBe('indexed');
    const before = materials.find('c1', 'slides/a.pdf', 1)!;
    expect(index('slides/a.pdf', ['інший текст'], { sha256: 'h1' }).status).toBe('unchanged');
    expect(materials.find('c1', 'slides/a.pdf', 1)).toEqual(before);
    expect(index('slides/a.pdf', ['нова пропозиція'], { sha256: 'h2' }).status).toBe('indexed');
    expect(pages('попит')).toEqual([]);
    expect(pages('пропозиція')).toEqual([1]);
    expect(materials.find('c1', 'slides/a.pdf', 1)!.created_at).toBe(before.created_at);
  });

  it('indexes again when the description changes or the hash is unknown', () => {
    index('slides/a.pdf', ['текст'], { sha256: 'h1' });
    expect(index('slides/a.pdf', ['текст'], { sha256: 'h1', kind: 'syllabus' }).status).toBe(
      'indexed',
    );
    index('slides/b.pdf', ['текст']);
    expect(index('slides/b.pdf', ['текст']).status).toBe('indexed');
  });

  it('leaves no old pages when a new version is shorter', () => {
    index(
      'slides/a.pdf',
      Array.from({ length: 33 }, (_, i) => `мультиплікатор ${i}`),
      { sha256: 'h1' },
    );
    index('slides/a.pdf', ['мультиплікатор', 'два', 'три'], { sha256: 'h2' });
    expect(rowCount()).toBe(3);
    expect(finder.search('c1', 'мультиплікатор').total).toBe(1);
    materials.integrityCheck();
  });

  it('replaces the pages in one transaction', () => {
    index('slides/a.pdf', ['перший', 'другий'], { sha256: 'h1' });
    expect(() =>
      materials.replaceDocument({
        courseId: 'c1',
        kind: 'slide',
        relPath: 'slides/a.pdf',
        pages: [
          { number: 1, text: 'новий' },
          { number: 1, text: 'дубль' },
        ],
      }),
    ).toThrow(/UNIQUE/);
    expect(rowCount()).toBe(2);
    expect(pages('другий')).toEqual([2]);
    materials.integrityCheck();
  });

  it('does not mark a file without text as indexed', () => {
    index('slides/a.pdf', ['попит'], { sha256: 'h1' });
    expect(index('slides/a.pdf', ['', ' — '], { sha256: 'h2' }).status).toBe('no_text');
    expect(rowCount()).toBe(0);
    expect(index('slides/a.pdf', ['', ' — '], { sha256: 'h2' }).status).toBe('no_text');
  });

  it('keeps a document of figures only', () => {
    expect(index('slides/a.pdf', ['2025 42,5']).status).toBe('indexed');
    expect(pages('42,5')).toEqual([1]);
  });

  it('indexes again when only the page numbers change', () => {
    const doc = { courseId: 'c1', kind: 'slide' as const, relPath: 'a.pdf', sha256: 'h' };
    const at = (...numbers: number[]) =>
      materials.replaceDocument({ ...doc, pages: numbers.map((number) => ({ number, text: 'x' })) })
        .status;
    expect(at(1, 2)).toBe('indexed');
    expect(at(2, 1)).toBe('unchanged');
    expect(at(1, 3)).toBe('indexed');
  });

  it('records a video without subtitles', () => {
    const result = materials.replaceDocument({
      courseId: 'c1',
      kind: 'transcript',
      relPath: 'transcripts/v.txt',
      text: '',
      transcriptStatus: 'missing',
      sha256: 'h',
    });
    expect(result.status).toBe('indexed');
    expect(materials.find('c1', 'transcripts/v.txt')?.transcript_status).toBe('missing');
  });

  it('indexes transcripts, notes and assignments as whole documents', () => {
    for (const kind of ['transcript', 'note', 'assignment'] as const) {
      materials.replaceDocument({ courseId: 'c1', kind, relPath: `x/${kind}.md`, text: 'лаг' });
    }
    const hits = search('лаг');
    expect(hits.map((h) => h.kind).sort()).toEqual(['assignment', 'note', 'transcript']);
    expect(hits.every((h) => !('page' in h))).toBe(true);
    expect(search('лаг', { kinds: ['note'] }).map((h) => h.path)).toEqual(['x/note.md']);
  });
});

describe('search', () => {
  it.each(['мультиплікатор', 'мультиплікатора', 'мультиплікатором', 'МУЛЬТИПЛІКАТОРІВ'])(
    'finds every case form for «%s»',
    (query) => {
      index('slides/a.pdf', [
        'Мультиплікатор видатків',
        'значення мультиплікатора',
        'нічого',
        'з мультиплікатором',
      ]);
      expect(pages(query).sort()).toEqual([1, 2, 4]);
    },
  );

  it('finds English forms and mixed scripts', () => {
    index('slides/a.pdf', [
      'Markets and prices',
      'the market price',
      'крива IS-LM',
      'ВВП/GDP = C + I',
      'ставка 2,5%',
      'LM then IS',
    ]);
    expect(pages('market pricing').sort()).toEqual([1, 2]);
    expect(pages('IS-LM')).toEqual([3]);
    expect(pages('gdp ввп')).toEqual([4]);
    expect(pages('2,5')).toEqual([5]);
    expect(pages('5,2')).toEqual([]);
  });

  it.each(['обʼєкт', 'об’єкт', "об'єкт", 'об‘єкт', 'ОБ`ЄКТ'])(
    'treats apostrophes alike: %s',
    (query) => {
      index('slides/a.pdf', ["об'єкт", 'об’єктом', 'обʼєкти', 'єкт']);
      expect(pages(query).sort()).toEqual([1, 2, 3]);
    },
  );

  it('ignores Unicode form, case and stress marks', () => {
    index('slides/a.pdf', ['Їжак і йод'.normalize('NFD'), 'зага́льний Café']);
    expect(pages('йод'.normalize('NFD'))).toEqual([1]);
    expect(pages('ЗАГАЛЬНИЙ cafe')).toEqual([2]);
  });

  it('never fails on arbitrary input', () => {
    index('slides/a.pdf', ['near and or not title content_text x']);
    const nasty = [
      '"',
      '"near',
      '*',
      '-x',
      'NEAR(a b, 2)',
      '(((',
      'a OR',
      'title:x',
      '^x',
      "';DROP TABLE materials;--",
      '\0',
      '\ud800',
      'ʼ',
      '   ',
      'a'.repeat(5000),
      'x '.repeat(2000),
      '²³ ½ $∑∫',
      '\u0301',
    ];
    for (const query of nasty) expect(() => search(query), query).not.toThrow();
    expect(search('NOT')).toHaveLength(1);
    expect(search('!!!')).toEqual([]);
    expect(rowCount()).toBe(1);
  });

  it('prefers pages with all words and falls back to any of them', () => {
    index('slides/a.pdf', ['попит і пропозиція', 'лише попит', 'інше']);
    expect(pages('що таке попит та пропозиція')).toEqual([1]);
    expect(pages('попит дефляція').sort()).toEqual([1, 2]);
  });

  it('matches the word being typed as a prefix on request only', () => {
    index('slides/a.pdf', ['мультиплікатор']);
    expect(search('мульти')).toEqual([]);
    expect(search('мульти', { asYouType: true })).toHaveLength(1);
  });

  it('returns course, title, relative path, page, snippet and score', () => {
    index('slides/a.pdf', ['перша', `${'слово '.repeat(200)}попит ${'слово '.repeat(200)}`], {
      title: 'Лекція 1',
    });
    const [hit] = search('попит');
    expect(hit).toMatchObject({
      courseId: 'c1',
      kind: 'slide',
      path: 'slides/a.pdf',
      page: 2,
      title: 'Лекція 1',
    });
    expect(hit!.snippet).toContain('попит');
    expect(hit!.snippet.length).toBeLessThan(400);
    const { courseId, ...contractHit } = hit!;
    expect(courseId).toBe('c1');
    expect(SearchMaterialHit.parse(contractHit)).toEqual(contractHit);
  });

  it('takes every snippet from its own page', () => {
    index('notes/other.md', ['попит ЧУЖИЙ курс'], { courseId: 'c2' });
    index('notes/hidden.md', ['попит ПРИХОВАНИЙ файл']);
    new MaterialFileRepository(db).upsert({
      courseId: 'c1',
      relPath: 'notes/hidden.md',
      sha256: 'h',
      kind: 'note',
    });
    new MaterialFileRepository(db).setHidden('c1', 'notes/hidden.md', true);
    index('slides/a.pdf', ['попит альфа', 'попит бета']);
    index('slides/b.pdf', ['попит гамма']);

    expect(
      search('попит')
        .map((hit) => [hit.path, hit.page, hit.snippet])
        .sort(),
    ).toEqual([
      ['slides/a.pdf', 1, 'попит альфа'],
      ['slides/a.pdf', 2, 'попит бета'],
      ['slides/b.pdf', 1, 'попит гамма'],
    ]);
  });

  it('forgets the vocabulary read inside a transaction that is rolled back', () => {
    index('slides/a.pdf', ['попит']);
    expect(() =>
      db.transaction(() => {
        index('slides/a.pdf', ['інше']);
        expect(search('попиту')).toEqual([]);
        throw new Error('undo');
      })(),
    ).toThrow('undo');
    expect(search('попиту')).toHaveLength(1);
    db.transaction(() => {
      index('slides/b.pdf', ['попитом']);
      expect(search('попиту')).toHaveLength(2);
    })();
  });

  it('sees words written by another connection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tutor-search-'));
    const file = join(dir, 'tutor.db');
    const writer = openDatabase({ path: file }).db;
    const reader = openDatabase({ path: file }).db;
    try {
      new CourseRepository(writer).upsertFromConfig(CourseConfig.parse({ id: 'c1', title: 'C' }));
      const add = (relPath: string, text: string) =>
        new MaterialRepository(writer).replaceDocument({
          courseId: 'c1',
          kind: 'note',
          relPath,
          text,
        });
      const remote = new MaterialSearch(reader, { isArchived: () => false });
      add('a.md', 'попит');
      expect(remote.search('c1', 'попиту').total).toBe(1);
      add('b.md', 'попитом');
      expect(remote.search('c1', 'попиту').total).toBe(2);
    } finally {
      reader.close();
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a title match once per document', () => {
    index('slides/a.pdf', ['один', 'два', 'три'], { title: 'Інфляція' });
    const result = finder.search('c1', 'інфляції');
    expect(result.total).toBe(1);
    expect(result.results.map((h) => h.page)).toEqual([1]);
  });

  it('limits the results and counts all of them', () => {
    index(
      'slides/a.pdf',
      Array.from({ length: 60 }, () => 'попит'),
    );
    expect(finder.search('c1', 'попит').results).toHaveLength(10);
    expect(finder.search('c1', 'попит', { limit: 3 })).toMatchObject({ total: 60 });
    expect(search('попит', { limit: 1000 })).toHaveLength(50);
    expect(search('попит', { limit: -1 })).toHaveLength(1);
  });

  it('keeps courses apart and returns nothing for an archived one', () => {
    index('slides/a.pdf', ['попит']);
    index('slides/b.pdf', ['попиту'], { courseId: 'c2' });
    expect(search('попит').map((h) => h.path)).toEqual(['slides/a.pdf']);
    archived.add('c1');
    expect(finder.search('c1', 'попит')).toEqual({ results: [], total: 0 });
    expect(finder.search('c2', 'попит').total).toBe(1);
  });

  /** Counts what the statements whose SQL contains `part` return. */
  function watch(part: string): { calls: number; rows: number } {
    const seen = { calls: 0, rows: 0 };
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes(part)) return statement;
      const count = <T>(result: T): T => {
        seen.calls += 1;
        seen.rows += Array.isArray(result) ? result.length : 1;
        return result;
      };
      const all = statement.all.bind(statement);
      const get = statement.get.bind(statement);
      statement.all = (...args) => count(all(...args));
      statement.get = (...args) => count(get(...args));
      return statement;
    });
    return seen;
  }

  it('makes snippets for the returned results only', () => {
    index(
      'slides/a.pdf',
      Array.from({ length: 200 }, () => 'попит'),
    );
    const snippets = watch('snippet(');
    expect(finder.search('c1', 'попит', { limit: 5 }).total).toBe(200);
    expect(snippets.rows).toBe(5);
  });

  it('reads the vocabulary once per range until the database changes', () => {
    index('slides/a.pdf', ['попит попиту пропозиція']);
    const reads = watch('WHERE term >=');
    search('попит попитом');
    search('попиту');
    expect(reads.calls).toBe(1);
    index('slides/b.pdf', ['попитом']);
    expect(search('попит')).toHaveLength(2);
    expect(reads.calls).toBe(2);
  });

  it('uses only the first words of a long query', () => {
    const words = Array.from(
      { length: 40 },
      (_, i) =>
        `${String.fromCharCode(0x430 + (i % 30))}${String.fromCharCode(0x430 + Math.floor(i / 30))}слово`,
    );
    index('slides/a.pdf', [words.join(' ')]);
    const reads = watch('WHERE term >=');
    search(words.join(' '));
    expect(reads.calls).toBe(12);
  });
});
