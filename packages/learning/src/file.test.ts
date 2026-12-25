// Unit tests for loading, validating, and atomically saving concepts.json (LEARN-01).
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConceptsFile } from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConceptGraphError,
  buildConceptGraph,
  loadConceptsFile,
  saveConceptsFile,
  type ValidationIssue,
} from './index.js';

const sampleFile: ConceptsFile = {
  schemaVersion: 1,
  courseId: 'course-1',
  version: 1,
  concepts: [
    { id: 'c-a', title: 'Concept A', description: 'Intro.', sources: ['slides/l1.pdf'] },
    { id: 'c-b', title: 'Concept B' },
  ],
  edges: [{ from: 'c-a', to: 'c-b', relation: 'prerequisite' }],
};

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tutor-concepts-'));
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function expectNoAbsPath(message: string, absPath: string): void {
  expect(message).not.toContain(tmpDir);
  expect(message).not.toContain(absPath);
}

describe('loadConceptsFile', () => {
  it('loads and validates a well-formed concepts.json', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await writeFile(filePath, JSON.stringify(sampleFile), 'utf8');

    const result = await loadConceptsFile(filePath, { expectedCourseId: 'course-1' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file.courseId).toBe('course-1');
      expect(result.graph.nodeCount).toBe(2);
      expect(result.graph.topologicalOrder()).toEqual(['c-a', 'c-b']);
    }
  });

  it('returns not_found without leaking the absolute path', async () => {
    const filePath = path.join(tmpDir, 'missing.json');
    const result = await loadConceptsFile(filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('not_found');
      expectNoAbsPath(result.error.message, filePath);
    }
  });

  it('returns too_large when file exceeds maxBytes and allows exact boundary', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    const content = JSON.stringify(sampleFile);
    await writeFile(filePath, content, 'utf8');
    const exactBytes = Buffer.byteLength(content, 'utf8');

    const okAtBoundary = await loadConceptsFile(filePath, { maxBytes: exactBytes });
    expect(okAtBoundary.ok).toBe(true);

    const tooLarge = await loadConceptsFile(filePath, { maxBytes: exactBytes - 1 });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.error.code).toBe('too_large');
      expectNoAbsPath(tooLarge.error.message, filePath);
    }
  });

  it('returns invalid_json without leaking the absolute path', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await writeFile(filePath, '{ broken json', 'utf8');

    const result = await loadConceptsFile(filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_json');
      expectNoAbsPath(result.error.message, filePath);
    }
  });

  it('returns invalid_schema with issue paths and no absolute path', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await writeFile(
      filePath,
      JSON.stringify({
        ...sampleFile,
        concepts: [
          { id: 'c-a', title: 'A' },
          { id: 'c-a', title: 'Dup' },
        ],
        edges: [{ from: 'c-a', to: 'c-a', relation: 'prerequisite' }],
      }),
      'utf8',
    );

    const result = await loadConceptsFile(filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_schema');
      expect(result.error.issues?.map((i) => i.path)).toEqual(
        expect.arrayContaining(['concepts.1.id', 'edges.0.to']),
      );
      expectNoAbsPath(result.error.message, filePath);
    }
  });

  it('rejects invalid files through the contract with issue paths', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    const cases: readonly {
      readonly name: string;
      readonly payload: unknown;
      readonly check: (issues: readonly ValidationIssue[]) => boolean;
    }[] = [
      {
        name: 'unknown key',
        payload: { ...sampleFile, extra: 1 },
        check: (issues) => issues.some((i) => i.path === '' && /extra/.test(i.message)),
      },
      {
        name: 'duplicate id',
        payload: {
          ...sampleFile,
          concepts: [
            { id: 'c-a', title: 'A' },
            { id: 'c-a', title: 'Dup' },
          ],
          edges: [],
        },
        check: (issues) => issues.some((i) => i.path === 'concepts.1.id'),
      },
      {
        name: 'unknown endpoint',
        payload: {
          ...sampleFile,
          edges: [{ from: 'c-a', to: 'c-missing', relation: 'prerequisite' }],
        },
        check: (issues) => issues.some((i) => i.path === 'edges.0.to'),
      },
      {
        name: 'path with ".."',
        payload: {
          ...sampleFile,
          concepts: [{ id: 'c-a', title: 'A', sources: ['../secret.pdf'] }],
          edges: [],
        },
        check: (issues) => issues.some((i) => i.path === 'concepts.0.sources.0'),
      },
    ];

    for (const testCase of cases) {
      await writeFile(filePath, JSON.stringify(testCase.payload), 'utf8');
      const result = await loadConceptsFile(filePath);
      expect(result.ok, testCase.name).toBe(false);
      if (!result.ok) {
        expect(result.error.code, testCase.name).toBe('invalid_schema');
        expect(testCase.check(result.error.issues ?? []), testCase.name).toBe(true);
        expectNoAbsPath(result.error.message, filePath);
      }
    }
  });

  it('returns cycle with concrete steps and no absolute path', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await writeFile(
      filePath,
      JSON.stringify({
        ...sampleFile,
        edges: [
          { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
          { from: 'c-b', to: 'c-a', relation: 'prerequisite' },
        ],
      }),
      'utf8',
    );

    const result = await loadConceptsFile(filePath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('cycle');
      expect(result.error.cycle).toEqual([
        { id: 'c-a', title: 'Concept A' },
        { id: 'c-b', title: 'Concept B' },
        { id: 'c-a', title: 'Concept A' },
      ]);
      expectNoAbsPath(result.error.message, filePath);
    }
  });

  it('returns course_mismatch without leaking the absolute path', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await writeFile(filePath, JSON.stringify(sampleFile), 'utf8');

    const result = await loadConceptsFile(filePath, { expectedCourseId: 'course-other' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('course_mismatch');
      expect(result.error.expectedCourseId).toBe('course-other');
      expect(result.error.actualCourseId).toBe('course-1');
      expectNoAbsPath(result.error.message, filePath);
    }
  });
});

describe('saveConceptsFile', () => {
  it('writes atomically, accepts ConceptGraph, overwrites, and leaves no temp files', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    const saved = await saveConceptsFile(filePath, sampleFile, { expectedCourseId: 'course-1' });
    expect(saved.courseId).toBe('course-1');
    expect(await readdir(tmpDir)).toEqual(['concepts.json']);

    const graph = buildConceptGraph({ ...sampleFile, version: 2 });
    await saveConceptsFile(filePath, graph);
    expect(await readdir(tmpDir)).toEqual(['concepts.json']);

    const reloaded = await loadConceptsFile(filePath);
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(reloaded.file.version).toBe(2);
    }
  });

  it('leaves the existing file untouched when saving invalid or cyclic data', async () => {
    const filePath = path.join(tmpDir, 'concepts.json');
    await saveConceptsFile(filePath, sampleFile);
    const before = await readFile(filePath, 'utf8');

    const cyclic: ConceptsFile = {
      ...sampleFile,
      version: 9,
      edges: [
        { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
        { from: 'c-b', to: 'c-a', relation: 'prerequisite' },
      ],
    };
    const err = await saveConceptsFile(filePath, cyclic).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConceptGraphError);
    expect((err as ConceptGraphError).code).toBe('cycle');
    expect(await readFile(filePath, 'utf8')).toBe(before);
    expect(await readdir(tmpDir)).toEqual(['concepts.json']);
  });

  it('cleans up the temp file when rename fails (target is a directory)', async () => {
    const dirTarget = path.join(tmpDir, 'concepts.json');
    await mkdir(dirTarget);

    const err = await saveConceptsFile(dirTarget, sampleFile).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConceptGraphError);
    expect((err as ConceptGraphError).code).toBe('write_failed');
    expectNoAbsPath((err as ConceptGraphError).message, dirTarget);
    expect(await readdir(tmpDir)).toEqual(['concepts.json']);
  });

  it('fails with write_failed and no absolute path when parent directory is missing', async () => {
    const filePath = path.join(tmpDir, 'missing-dir', 'concepts.json');
    const err = await saveConceptsFile(filePath, sampleFile).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConceptGraphError);
    expect((err as ConceptGraphError).code).toBe('write_failed');
    expectNoAbsPath((err as ConceptGraphError).message, filePath);
  });
});
