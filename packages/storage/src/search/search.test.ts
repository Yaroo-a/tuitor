import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CourseConfig, SearchMaterialHit } from '@tutor/contracts';
import { openDatabase, type Db } from '../database.js';
import { CourseRepository } from '../repositories/courses.js';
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
    expect(index('slides/a.pdf', ['', ' 12 '], { sha256: 'h2' }).status).toBe('no_text');
    expect(rowCount()).toBe(0);
    expect(index('slides/a.pdf', ['', ' 12 '], { sha256: 'h2' }).status).toBe('no_text');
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
});
