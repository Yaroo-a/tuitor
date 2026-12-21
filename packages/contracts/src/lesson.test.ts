import { describe, expect, it } from 'vitest';
import {
  defaultLessonTemplate,
  invalidLessonTemplates,
  invalidMicroTasks,
  invalidVerdicts,
  validMicroTasks,
  validVerdicts,
} from './fixtures/lesson.js';
import { HINT_LEVELS, HintLevel, LessonTemplate, MicroTask, Verdict } from './lesson.js';

describe('LessonTemplate', () => {
  it('validates the default 5-stage template from SPEC', () => {
    const parsed = LessonTemplate.parse(defaultLessonTemplate);
    expect(parsed.stages).toHaveLength(5);
    expect(parsed.stages.map((s) => s.id)).toEqual([
      'recap',
      'overview',
      'case',
      'live_graphs',
      'summary',
    ]);
    expect(parsed.allowQuestionsAnytime).toBe(true);
    expect(parsed.mode).toBe('standard');
  });

  for (const [name, template] of Object.entries(invalidLessonTemplates)) {
    it(`rejects invalid template: ${name}`, () => {
      expect(LessonTemplate.safeParse(template).success).toBe(false);
    });
  }
});

describe('MicroTask', () => {
  for (const [name, task] of Object.entries(validMicroTasks)) {
    it(`accepts valid ${name} micro-task`, () => {
      expect(MicroTask.safeParse(task).success).toBe(true);
    });
  }

  for (const [name, task] of Object.entries(invalidMicroTasks)) {
    it(`rejects invalid micro-task: ${name}`, () => {
      expect(MicroTask.safeParse(task).success).toBe(false);
    });
  }
});

describe('HintLevel', () => {
  it('keeps the exact hint ladder order', () => {
    expect(HintLevel.options).toEqual(['none', 'hint', 'direction', 'solved_step']);
    expect([...HINT_LEVELS]).toEqual(['none', 'hint', 'direction', 'solved_step']);
  });
});

describe('Verdict', () => {
  for (const [name, verdict] of Object.entries(validVerdicts)) {
    it(`accepts valid verdict: ${name}`, () => {
      expect(Verdict.safeParse(verdict).success).toBe(true);
    });
  }

  for (const [name, verdict] of Object.entries(invalidVerdicts)) {
    it(`rejects invalid verdict: ${name}`, () => {
      expect(Verdict.safeParse(verdict).success).toBe(false);
    });
  }
});
