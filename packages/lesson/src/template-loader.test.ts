import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TEMPLATES_DIR,
  LessonTemplateError,
  listLessonTemplateIds,
  loadLessonTemplate,
  parseLessonTemplate,
  selectPracticalStage,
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

  it('keeps DEFAULT_TEMPLATES_DIR pointing at shipped templates', async () => {
    const loaded = await loadLessonTemplate(DEFAULT_TEMPLATES_DIR, 'default');
    expect(loaded.id).toBe('default');
  });
});

describe('selectPracticalStage', () => {
  it('picks the practical stage on the shipped default template', async () => {
    const template = await loadLessonTemplate(REPO_TEMPLATES, 'default');
    const stage = selectPracticalStage(template);
    expect(stage.id).toBe('case');
    expect(stage.actions.some((a) => a.kind === 'present_theory')).toBe(true);
    expect(stage.questionMoments.some((m) => (m.checkTypes?.length ?? 0) > 0)).toBe(true);
  });

  it('selects by template data rather than hardcoded stage id', () => {
    const template = parseLessonTemplate(
      JSON.stringify({
        schemaVersion: 1,
        id: 'renamed',
        name: 'Custom',
        description: 'Different stage ids.',
        mode: 'standard',
        allowQuestionsAnytime: true,
        stages: [
          {
            id: 'warmup',
            title: 'Warmup',
            goal: 'Checks without theory.',
            actions: [{ id: 'w1', kind: 'recap_tasks', instruction: 'Recap.' }],
            questionMoments: [
              { id: 'wm1', trigger: 'after_action', afterActionId: 'w1', checkTypes: ['number'] },
            ],
          },
          {
            id: 'lecture-only',
            title: 'Lecture',
            goal: 'Theory without checkTypes.',
            actions: [{ id: 'l1', kind: 'present_theory', instruction: 'Explain.' }],
            questionMoments: [{ id: 'lm1', trigger: 'anytime' }],
          },
          {
            id: 'alpha-practice',
            title: 'Practice A',
            goal: 'First stage with theory and checkTypes.',
            actions: [{ id: 'p1', kind: 'present_theory', instruction: 'Theory.' }],
            questionMoments: [
              { id: 'pm1', trigger: 'after_theory', checkTypes: ['freehand', 'choice'] },
            ],
          },
          {
            id: 'beta-practice',
            title: 'Practice B',
            goal: 'Second matching stage should not be picked.',
            actions: [{ id: 'b1', kind: 'present_theory', instruction: 'More theory.' }],
            questionMoments: [{ id: 'bm1', trigger: 'after_theory', checkTypes: ['number'] }],
          },
        ],
      }),
      'renamed.json',
    );
    expect(selectPracticalStage(template).id).toBe('alpha-practice');
  });

  it('throws a typed LessonTemplateError when no stage matches', () => {
    const template = parseLessonTemplate(
      JSON.stringify({
        schemaVersion: 1,
        id: 'theory-only',
        name: 'Theory only',
        description: 'No practical stage.',
        mode: 'standard',
        allowQuestionsAnytime: true,
        stages: [
          {
            id: 'intro',
            title: 'Intro',
            goal: 'Just theory.',
            actions: [{ id: 'i1', kind: 'present_theory', instruction: 'Explain.' }],
            questionMoments: [{ id: 'im1', trigger: 'anytime' }],
          },
        ],
      }),
      'theory-only.json',
    );
    let caught: unknown;
    try {
      selectPracticalStage(template);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LessonTemplateError);
    expect((caught as LessonTemplateError).code).toBe('no_practical_stage');
    expect((caught as LessonTemplateError).source).toBe('theory-only');
  });
});
