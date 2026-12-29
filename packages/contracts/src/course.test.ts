import { describe, expect, it } from 'vitest';
import {
  AppConfig,
  AppConfigPatch,
  CourseConfig,
  courseSources,
  migrateCourseConfig,
  redactConfigSecrets,
} from './config.js';
import {
  capSyncReport,
  CourseDeleteRequest,
  CourseDeleteResponse,
  CourseView,
  NewSource,
  SourceStatePayload,
  SourceSyncProgress,
  SourceView,
  SyncReport,
} from './course.js';
import { MaterialSourceRow } from './db/rows.js';
import { sampleCourseView } from './fixtures/course.js';
import { ipcChannels, parseIpcRequest, parseIpcResponse } from './ipc.js';
import { ipcJsonSchemas } from './json-schema.js';
import {
  CourseSource,
  MaterialPath,
  placeMaterial,
  SourceFileName,
  SourceLinkUrl,
  toMaterialPath,
  toSourceFileName,
  type LibraryFile,
} from './source.js';

const folder = { id: 'f', kind: 'folder', path: '/home/student/course' } as const;

/** A config file written before sources existed. */
const oldFile = {
  schemaVersion: 1,
  courses: [{ id: 'c1', title: 'One', moodleCourseId: '101', syllabusPath: 'syllabus.pdf' }],
};

describe('course config migration', () => {
  it('reads an old file unchanged and keeps its Moodle link as a source', () => {
    const course = AppConfig.parse(oldFile).courses[0]!;
    expect(course).toEqual({ ...oldFile.courses[0], manualDeadlines: [] });
    const moodle = { id: 'moodle', kind: 'moodle', moodleCourseId: '101', autosync: false };
    expect(courseSources(course)).toEqual([moodle]);

    const migrated = migrateCourseConfig(course);
    expect(migrated).toEqual({
      id: 'c1',
      title: 'One',
      syllabusPath: 'syllabus.pdf',
      manualDeadlines: [],
      sources: [moodle],
    });
    // Written and read again: the same, and migrating twice changes nothing.
    expect(CourseConfig.parse(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
    expect(migrateCourseConfig(migrated)).toEqual(migrated);
  });

  it('does not lose the old link next to other sources, nor clash ids', () => {
    const course = CourseConfig.parse({
      ...oldFile.courses[0],
      sources: [{ ...folder, id: 'moodle' }],
    });
    expect(courseSources(course).map((s) => [s.id, s.kind])).toEqual([
      ['moodle-2', 'moodle'],
      ['moodle', 'folder'],
    ]);
  });

  it('adds nothing to a course without sources', () => {
    const course = CourseConfig.parse({ id: 'c', title: 'T' });
    expect(migrateCourseConfig(course)).toEqual(course);
  });

  it('keeps folder paths out of the renderer view and out of config:update', () => {
    const config = AppConfig.parse({ courses: [{ id: 'c', title: 'T', sources: [folder] }] });
    expect(JSON.stringify(redactConfigSecrets(config))).not.toContain('/home/student');
    expect(
      AppConfigPatch.safeParse({ courses: [{ id: 'c', title: 'T', sources: [folder] }] }).success,
    ).toBe(false);
  });
});

describe('sources', () => {
  it('have autosync off by default and unique ids', () => {
    expect(CourseSource.parse(folder).autosync).toBe(false);
    expect(CourseConfig.safeParse({ id: 'c', title: 'T', sources: [folder, folder] }).success).toBe(
      false,
    );
  });

  it('accept only http(s) links without credentials', () => {
    expect(SourceLinkUrl.safeParse('https://example.org/a?x=1@2').success).toBe(true);
    for (const url of [
      'ftp://example.org/a',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@example.org/',
      'http://user@example.org/',
    ]) {
      expect(SourceLinkUrl.safeParse(url).success).toBe(false);
    }
  });

  it.each([
    'https:///user:pass@example.org/',
    'https:////user@example.org',
    'https:/\\user:p@example.org',
    'https://\\user:p@example.org',
    'https://\tuser:p@example.org',
    'https://\nuser:p@example.org',
    'https:\n//user:p@example.org',
    'HTTPS://User:p@Example.org',
    'https://user%40host:p@example.org',
    'https://:p@example.org',
    'https://example.org%40evil.org/',
  ])('refuses credentials hidden as %j', (url) => {
    expect(SourceLinkUrl.safeParse(url).success).toBe(false);
  });

  it('stores the URL a browser would open', () => {
    expect(SourceLinkUrl.parse('HTTPS:////Example.org\\a b')).toBe('https://example.org/a%20b');
  });
});

describe('two sources, one library', () => {
  const link = (sourceId: string) => ({ sourceId, externalKey: 'notes.pdf' });
  const moodle = { path: 'notes/notes.pdf', sha256: 'a'.repeat(64), links: [link('moodle')] };
  const folder = { ...link('folder'), wanted: 'notes/notes.pdf', sha256: 'b'.repeat(64) };

  it('never lets different content take a path in use, ignoring case', () => {
    expect(placeMaterial(folder, [moodle])).toBe('notes/notes~bbbbbbbb.pdf');
    expect(placeMaterial({ ...folder, wanted: 'notes/Notes.pdf' }, [moodle])).toBe(
      'notes/Notes~bbbbbbbb.pdf',
    );
    const occupied = { ...moodle, path: 'notes/notes~bbbbbbbb.pdf', sha256: 'c'.repeat(64) };
    expect(placeMaterial(folder, [moodle, occupied])).toBe('notes/notes~bbbbbbbb-2.pdf');
  });

  it('compares with the case of the library side ignored too', () => {
    const upper = { ...moodle, path: 'Notes/NOTES.pdf' };
    expect(placeMaterial(folder, [upper])).toBe('notes/notes~bbbbbbbb.pdf');
    const occupied = { ...moodle, path: 'Notes/Notes~BBBBBBBB.PDF', sha256: 'c'.repeat(64) };
    expect(placeMaterial(folder, [upper, occupied])).toBe('notes/notes~bbbbbbbb-2.pdf');
  });

  it('is stable on resync and shares one path for the same content', () => {
    const own: LibraryFile = {
      path: 'notes/notes~bbbbbbbb.pdf',
      sha256: folder.sha256,
      links: [link('folder')],
    };
    expect(placeMaterial(folder, [moodle, own])).toBe(own.path);
    expect(placeMaterial({ ...folder, sha256: moodle.sha256 }, [moodle])).toBe(moodle.path);
    // A new version replaces its own file, but not one another source still uses.
    const changed = { ...folder, sha256: 'd'.repeat(64) };
    expect(placeMaterial(changed, [moodle, own])).toBe(own.path);
    const shared = { ...moodle, links: [link('moodle'), link('folder')] };
    expect(placeMaterial(changed, [shared])).toBe('notes/notes~dddddddd.pdf');
  });

  it('checks the paths of the rows', () => {
    const row = { course_id: 'c', source_id: 'f', external_key: 'a.pdf', rel_path: 'a.pdf' };
    expect(MaterialSourceRow.safeParse(row).success).toBe(true);
    expect(MaterialSourceRow.safeParse({ ...row, rel_path: './a.pdf' }).success).toBe(false);
    expect(MaterialSourceRow.safeParse({ ...row, external_key: '/home/a' }).success).toBe(false);
  });
});

describe('sync report', () => {
  const item = (i: number) => ({ path: `slides/${i}.pdf`, kind: 'slide' as const });
  const report = capSyncReport({
    finishedAt: '2026-02-01T10:00:00.000Z',
    added: Array.from({ length: 2001 }, (_, i) => item(i)),
    updated: [{ path: '/abs.pdf', kind: 'slide' }, item(1)],
    removed: [],
    skipped: [
      { name: 'deck: v2.key', reason: 'unsupported_format' },
      { name: '/home/student/x.key', reason: 'unsupported_name' },
      { name: 'a:b/' + 'я'.repeat(400), reason: 'unsupported_name' },
    ],
  });

  it('is cut with a count of the rest and keeps the state valid', () => {
    expect(report.added).toHaveLength(2000);
    expect(report.updated).toEqual([item(1)]);
    expect(report.omitted).toEqual({ added: 1, updated: 1, removed: 0, skipped: 0 });
    expect(SyncReport.parse(report)).toEqual(report);
    expect(
      parseIpcRequest('source:state', { courseId: 'c', sourceId: 'f', status: 'ok', report }).ok,
    ).toBe(true);
  });

  it('shows odd names without ever giving an absolute path', () => {
    expect(report.skipped.map((s) => s.name.slice(0, 20))).toEqual([
      'deck: v2.key',
      'home/student/x.key',
      'a:b/' + 'я'.repeat(16),
    ]);
  });
});

describe('names inside a source', () => {
  it.each([
    ['/C:/x', 'C_/x'],
    ['//C:\\x', 'C_/x'],
    ['../C:/x', 'C_/x'],
    ['C:\\x', 'C_/x'],
    ['\\\\srv\\a', 'srv/a'],
    ['\0/C:/x', 'C_/x'],
    ['/', '_'],
    ['a:b.pdf', 'a:b.pdf'],
  ])('makes %j valid', (raw, name) => {
    expect(toSourceFileName(raw)).toBe(name);
    expect(SourceFileName.safeParse(name).success).toBe(true);
  });
});

describe('plant of a course', () => {
  it('is optional everywhere, and null gives it back to the app', () => {
    const config = AppConfig.parse({ courses: [{ id: 'c', title: 'T', plant: 'fern' }] });
    expect(config.courses[0]!.plant).toBe('fern');
    expect(redactConfigSecrets(config).courses[0]!.plant).toBe('fern');
    expect(AppConfig.parse(oldFile).courses[0]).not.toHaveProperty('plant');
    expect(CourseView.parse({ ...sampleCourseView, plant: 'fern' }).plant).toBe('fern');
    expect(parseIpcRequest('course:create', { title: 'T', plant: 'fern' }).ok).toBe(true);
    expect(parseIpcRequest('course:create', { title: 'T', plant: null }).ok).toBe(false);
    expect(parseIpcRequest('course:update', { courseId: 'c', plant: null }).ok).toBe(true);
    expect(parseIpcRequest('course:update', { courseId: 'c', plant: 'oak' }).ok).toBe(false);
  });
});

describe('name of a Moodle course', () => {
  it('is optional and belongs to Moodle sources only', () => {
    const named = { id: 'm', kind: 'moodle', moodleCourseId: '7', title: 'Macro', autosync: false };
    expect(CourseSource.parse(named)).toEqual(named);
    const { title: _, ...old } = named;
    expect(CourseSource.parse(old)).toEqual(old);
    expect(CourseSource.safeParse({ ...folder, title: 'Macro' }).success).toBe(false);

    const view = { id: 'm', kind: 'moodle', label: '7', autosync: false, status: 'never' };
    expect(SourceView.safeParse(view).success).toBe(true);
    expect(SourceView.safeParse({ ...view, title: 'Macro' }).success).toBe(true);
    expect(SourceView.safeParse({ ...view, kind: 'folder', title: 'Macro' }).success).toBe(false);
  });
});

describe('a sync stopped by an error', () => {
  it('tells how many files are already here, and only then', () => {
    const base = { courseId: 'c', sourceId: 'f', downloadedCount: 12 };
    const failed = { ...base, status: 'error', errorCode: 'unreachable' };
    expect(parseIpcRequest('source:state', failed)).toEqual({ ok: true, data: failed });
    expect(SourceStatePayload.safeParse({ ...base, status: 'ok' }).success).toBe(false);
    const source = sampleCourseView.sources[0]!;
    expect(
      SourceView.safeParse({
        ...source,
        status: 'error',
        errorCode: 'unreachable',
        downloadedCount: 0,
      }).success,
    ).toBe(true);
    expect(SourceView.safeParse({ ...source, status: 'ok', downloadedCount: 1 }).success).toBe(
      false,
    );
  });
});

describe('material paths', () => {
  it('makes a portable path of a name with a colon', () => {
    expect(toMaterialPath('Lecture: demand.pdf')).toBe('Lecture_ demand.pdf');
    expect(toMaterialPath('slides/a?b.pdf')).toBe('slides/a_b.pdf');
    expect(MaterialPath.safeParse('slides/a:b.pdf').success).toBe(false);
  });

  it('gives one spelling to one file', () => {
    const nfc = 'слайди/йод.pdf'.normalize('NFC');
    for (const raw of [
      nfc,
      nfc.normalize('NFD'),
      `./${nfc}`,
      'слайди//йод.pdf',
      'слайди\\йод.pdf',
      'слайди/./йод.pdf/',
    ]) {
      expect(toMaterialPath(raw)).toBe(nfc);
    }
    expect(MaterialPath.safeParse(nfc).success).toBe(true);
    expect(MaterialPath.safeParse('a//b.pdf').success).toBe(false);
    expect(MaterialPath.safeParse(nfc.normalize('NFD')).success).toBe(false);
  });

  it('refuses absolute paths, "..", schemes and nothing', () => {
    for (const raw of ['/etc/passwd', 'C:\\a.pdf', '\\\\srv\\a', '../a', 'file:///a', '.', './/']) {
      expect(toMaterialPath(raw)).toBeNull();
    }
    expect(toMaterialPath('..foo/a.pdf')).toBe('..foo/a.pdf');
  });
});

describe('course channels', () => {
  it('accept a view and refuse paths in it', () => {
    expect(CourseView.parse(sampleCourseView)).toEqual(sampleCourseView);
    const source = sampleCourseView.sources[0]!;
    expect(SourceView.safeParse({ ...source, label: '/home/student/course' }).success).toBe(false);
    expect(SourceView.safeParse({ ...source, path: '/home/student' }).success).toBe(false);
    expect(SourceView.safeParse({ ...source, status: 'error' }).success).toBe(false);
    expect(
      SourceStatePayload.safeParse({
        courseId: 'c',
        sourceId: 'f',
        status: 'error',
        errorCode: 'ENOENT /home/student',
      }).success,
    ).toBe(false);
  });

  it('never take a path from the renderer', () => {
    expect(NewSource.safeParse({ kind: 'folder', grantId: 'g1' }).success).toBe(true);
    expect(NewSource.safeParse({ kind: 'folder', path: '/home/student' }).success).toBe(false);
    const names = Object.keys(ipcChannels).filter((c) => /^(course|source|material):/.test(c));
    for (const name of names) {
      const channel = ipcJsonSchemas()[name as keyof typeof ipcChannels];
      if (channel.kind !== 'invoke') continue;
      expect(JSON.stringify(channel.request)).not.toContain('"paths":');
      expect(JSON.stringify(channel.request)).not.toContain('Absolute directory');
    }
    const dropped = parseIpcRequest('source:grant-drop', { paths: ['/a'] });
    expect(dropped.ok).toBe(false);
    if (!dropped.ok) expect(dropped.error.code).toBe('unknown_channel');
  });

  it('has no request that accepts a path field', () => {
    const valid: Record<string, object> = {
      'course:list': {},
      'course:create': { title: 'T' },
      'course:update': { courseId: 'c' },
      'course:archive': { courseId: 'c', archived: true },
      'course:delete': { courseId: 'c', keepFiles: true },
      'source:pick': { kind: 'folder' },
      'source:add': { courseId: 'c', source: { kind: 'folder', grantId: 'g' } },
      'source:update': { courseId: 'c', sourceId: 'f', autosync: true },
      'source:remove': { courseId: 'c', sourceId: 'f', files: 'keep' },
      'source:sync': { courseId: 'c' },
      'material:list': { courseId: 'c' },
    };
    for (const [channel, request] of Object.entries(valid)) {
      expect(parseIpcRequest(channel, request).ok).toBe(true);
      expect(parseIpcRequest(channel, { ...request, path: '/a' }).ok).toBe(false);
    }
  });

  it('asks what to do with copies when a source is removed', () => {
    const request = { courseId: 'c', sourceId: 'f' };
    expect(parseIpcRequest('source:remove', request).ok).toBe(false);
    expect(parseIpcRequest('source:remove', { ...request, files: 'keep' }).ok).toBe(true);
  });

  it('validates course:delete and requires explicit keepFiles', () => {
    expect(CourseDeleteRequest.safeParse({ courseId: 'c' }).success).toBe(false);
    expect(
      CourseDeleteRequest.safeParse({ courseId: 'c', keepFiles: true, extra: 1 }).success,
    ).toBe(false);
    expect(parseIpcRequest('course:delete', { courseId: 'c', keepFiles: true }).ok).toBe(true);
    expect(parseIpcRequest('course:delete', { courseId: 'c', keepFiles: false }).ok).toBe(true);
    expect(parseIpcResponse('course:delete', { deleted: true }).ok).toBe(true);
    expect(CourseDeleteResponse.safeParse({ deleted: false }).success).toBe(false);
    expect(CourseDeleteResponse.safeParse({ deleted: true, extra: 1 }).success).toBe(false);
  });

  it('validates optional source progress in views and state events', () => {
    expect(SourceSyncProgress.parse({ done: 3, total: 10 })).toEqual({ done: 3, total: 10 });
    expect(SourceSyncProgress.parse({ done: 5, total: 5 })).toEqual({ done: 5, total: 5 });
    expect(SourceSyncProgress.parse({ done: 0, total: 0 })).toEqual({ done: 0, total: 0 });
    expect(SourceSyncProgress.safeParse({ done: 6, total: 5 }).success).toBe(false);
    expect(SourceSyncProgress.safeParse({ done: -1, total: 5 }).success).toBe(false);
    expect(SourceSyncProgress.safeParse({ done: 1.5, total: 5 }).success).toBe(false);
    expect(SourceSyncProgress.safeParse({ done: 1, total: 5, extra: 0 }).success).toBe(false);

    const source = sampleCourseView.sources[0]!;
    expect(SourceView.safeParse({ ...source, progress: { done: 2, total: 4 } }).success).toBe(true);
    expect(SourceView.safeParse({ ...source, progress: { done: 5, total: 4 } }).success).toBe(
      false,
    );
    expect(
      parseIpcRequest('source:state', {
        courseId: 'c',
        sourceId: 'f',
        status: 'syncing',
        progress: { done: 2, total: 4 },
      }).ok,
    ).toBe(true);
    expect(
      parseIpcRequest('source:state', {
        courseId: 'c',
        sourceId: 'f',
        status: 'syncing',
        progress: { done: 5, total: 4 },
      }).ok,
    ).toBe(false);
  });
});
