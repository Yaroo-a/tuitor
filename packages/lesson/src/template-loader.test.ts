import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LessonTemplateError,
  listLessonTemplateIds,
  loadLessonTemplate,
  parseLessonTemplate,
} from './template-loader.js';

// Test-only: where the repo keeps the shipped templates. The loader itself takes the dir as a parameter.
const REPO_TEMPLATES = fileURLToPath(new URL('../../../templates/lessons/', import.meta.url));

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'lesson-tpl-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('shipped templates', () => {
  it('default.json is a valid 5-stage template', async () => {
    const t = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    expect(t.id).toBe('default');
    expect(t.mode).toBe('standard');
    expect(t.stages.map((s) => s.id)).toEqual([
      'recap',
      'overview',
      'case',
      'live_graphs',
      'summary',
    ]);
    expect(t.stages.find((s) => s.id === 'case')?.repeatable).toBe(true);
  });
});

describe('loadLessonTemplate', () => {
  it('replacing the file changes the loaded template without code changes', async () => {
    const original = parseLessonTemplate(
      await readFile(path.join(REPO_TEMPLATES, 'default.json'), 'utf8'),
      'default.json',
    );
    const custom = {
      ...original,
      id: 'custom',
      name: 'Мій метод',
      stages: original.stages.filter((s) => s.id === 'case'),
    };
    await writeFile(path.join(tmp, 'custom.json'), JSON.stringify(custom));
    const loaded = await loadLessonTemplate(tmp, 'custom');
    expect(loaded.name).toBe('Мій метод');
    expect(loaded.stages).toHaveLength(1);

    await writeFile(path.join(tmp, 'custom.json'), JSON.stringify({ ...custom, name: 'Інший' }));
    expect((await loadLessonTemplate(tmp, 'custom')).name).toBe('Інший');
  });

  it('lists template ids from the directory', async () => {
    await writeFile(path.join(tmp, 'b.json'), '{}');
    await writeFile(path.join(tmp, 'a.json'), '{}');
    await writeFile(path.join(tmp, 'notes.txt'), '');
    expect(await listLessonTemplateIds(tmp)).toEqual(['a', 'b']);
  });

  it('reports a missing file with its path', async () => {
    const error = await loadLessonTemplate(tmp, 'nope').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LessonTemplateError);
    expect((error as LessonTemplateError).code).toBe('not_found');
    expect((error as LessonTemplateError).message).toContain('nope.json');
  });

  it('rejects an invalid id (no path traversal)', async () => {
    const error = await loadLessonTemplate(tmp, '../etc/passwd').catch((e: unknown) => e);
    expect((error as LessonTemplateError).code).toBe('invalid_id');
  });

  it('reports broken JSON', async () => {
    await writeFile(path.join(tmp, 'bad.json'), '{ not json');
    const error = await loadLessonTemplate(tmp, 'bad').catch((e: unknown) => e);
    expect((error as LessonTemplateError).code).toBe('invalid_json');
  });

  it('reports contract violations with field paths', async () => {
    await writeFile(
      path.join(tmp, 'bad.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'bad',
        name: 'x',
        description: 'y',
        mode: 'standard',
        allowQuestionsAnytime: false,
        stages: [],
      }),
    );
    const error = await loadLessonTemplate(tmp, 'bad').catch((e: unknown) => e);
    expect((error as LessonTemplateError).code).toBe('invalid_template');
    expect((error as LessonTemplateError).message).toMatch(/allowQuestionsAnytime|stages/);
  });

  it('rejects a file whose id differs from its name', async () => {
    const t = await readFile(path.join(REPO_TEMPLATES, 'default.json'), 'utf8');
    await writeFile(path.join(tmp, 'other.json'), t);
    const error = await loadLessonTemplate(tmp, 'other').catch((e: unknown) => e);
    expect((error as LessonTemplateError).code).toBe('id_mismatch');
  });
});
