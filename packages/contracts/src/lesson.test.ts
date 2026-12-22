import { describe, expect, it } from 'vitest';
import { NumberTolerance } from './board.js';
import {
  defaultLessonTemplate,
  invalidLessonTemplates,
  invalidMicroTasks,
  invalidVerdicts,
  validMicroTasks,
  validVerdicts,
} from './fixtures/lesson.js';
import {
  HINT_LEVELS,
  HintLevel,
  LessonTemplate,
  MicroTask,
  NumberMicroTask,
  PublicMicroTask,
  Verdict,
  toPublicMicroTask,
} from './lesson.js';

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

  it('keeps NumberMicroTask.tolerance optional and validates bounds with NumberTolerance', () => {
    const numTask = validMicroTasks.number;
    expect(numTask?.check).toBe('number');
    if (!numTask || numTask.check !== 'number') return;

    const { tolerance: _omitted, ...withoutTolerance } = numTask;
    expect(NumberMicroTask.parse(withoutTolerance).tolerance).toBeUndefined();
    expect(NumberMicroTask.parse({ ...withoutTolerance, tolerance: 0 }).tolerance).toBe(0);
    expect(NumberMicroTask.safeParse({ ...withoutTolerance, tolerance: -0.1 }).success).toBe(false);
    expect(NumberMicroTask.safeParse({ ...withoutTolerance, tolerance: Number.NaN }).success).toBe(
      false,
    );
    expect(
      NumberMicroTask.safeParse({ ...withoutTolerance, tolerance: Number.POSITIVE_INFINITY })
        .success,
    ).toBe(false);
    expect(NumberMicroTask.shape.tolerance.unwrap()).toBe(NumberTolerance);

    // Stored schema has no model tolerance cap (cap is enforced on MCP input schemas only).
    expect(
      NumberMicroTask.safeParse({
        ...withoutTolerance,
        tolerance: 100,
        expectedAnswer: { check: 'number', value: 10 },
      }).success,
    ).toBe(true);
    expect(
      NumberMicroTask.safeParse({
        ...withoutTolerance,
        tolerance: 5,
        expectedAnswer: { check: 'number', value: 0 },
      }).success,
    ).toBe(true);
  });
});

describe('PublicMicroTask and toPublicMicroTask', () => {
  const secretHints = [
    { level: 'hint' as const, text: 'SECRET_HINT_TEXT_1' },
    { level: 'direction' as const, text: 'SECRET_DIRECTION_TEXT_2' },
    { level: 'solved_step' as const, text: 'SECRET_SOLVED_STEP_TEXT_3' },
  ];

  const numberTaskWithSecrets: MicroTask = {
    id: 'pub-num-1',
    conceptId: 'concept-a',
    prompt: 'Compute equilibrium quantity.',
    check: 'number',
    unit: 'units',
    tolerance: 0.125,
    expectedAnswer: { check: 'number', value: 987654 },
    hints: secretHints,
  };

  const tasksWithSecrets: MicroTask[] = [
    numberTaskWithSecrets,
    {
      id: 'pub-dir-1',
      conceptId: 'concept-b',
      prompt: 'Which direction does demand shift?',
      check: 'direction',
      directions: ['left', 'right', 'none'],
      expectedAnswer: { check: 'direction', value: 'right' },
      hints: secretHints,
    },
    {
      id: 'pub-choice-1',
      conceptId: 'concept-c',
      prompt: 'Pick the correct statement.',
      check: 'choice',
      options: [
        { id: 'opt-alpha', label: 'Alpha' },
        { id: 'opt-secret-choice', label: 'Beta' },
      ],
      expectedAnswer: { check: 'choice', optionId: 'opt-secret-choice' },
      hints: secretHints,
    },
    {
      id: 'pub-free-1',
      conceptId: 'concept-d',
      prompt: 'Sketch the adjustment.',
      check: 'freehand',
      rubric: 'SECRET_RUBRIC_XYZ',
      hints: secretHints,
    },
  ];

  for (const task of tasksWithSecrets) {
    it(`strips solution-revealing fields for check="${task.check}"`, () => {
      const projected = toPublicMicroTask(task);
      const serialized = JSON.stringify(projected);

      expect(PublicMicroTask.safeParse(projected).success).toBe(true);
      expect(serialized).not.toContain('"expectedAnswer"');
      expect(serialized).not.toContain('"tolerance"');
      expect(serialized).not.toContain('"hints"');
      expect(serialized).not.toContain('"rubric"');
      expect(serialized).not.toContain('987654');
      expect(serialized).not.toContain('0.125');
      expect(serialized).not.toContain('SECRET_HINT_TEXT_1');
      expect(serialized).not.toContain('SECRET_DIRECTION_TEXT_2');
      expect(serialized).not.toContain('SECRET_SOLVED_STEP_TEXT_3');
      expect(serialized).not.toContain('SECRET_RUBRIC_XYZ');
      expect('expectedAnswer' in projected).toBe(false);
      expect('tolerance' in projected).toBe(false);
      expect('hints' in projected).toBe(false);
      expect('rubric' in projected).toBe(false);
    });
  }

  it('uses a strict allowlist so unexpected future fields cannot leak', () => {
    const withFutureField = {
      ...numberTaskWithSecrets,
      futureSecretField: 'NEVER_LEAK_THIS',
    } as unknown as MicroTask;
    const projected = toPublicMicroTask(withFutureField);
    expect(JSON.stringify(projected)).not.toContain('NEVER_LEAK_THIS');
    expect(JSON.stringify(projected)).not.toContain('futureSecretField');
  });

  it('rejects secret and invalid fields on PublicMicroTask', () => {
    const base = { id: 't1', conceptId: 'concept-a', prompt: 'Prompt' };
    expect(
      PublicMicroTask.safeParse({
        ...base,
        check: 'number',
        expectedAnswer: { check: 'number', value: 1 },
      }).success,
    ).toBe(false);
    expect(PublicMicroTask.safeParse({ ...base, check: 'number', tolerance: 0.1 }).success).toBe(
      false,
    );
    expect(
      PublicMicroTask.safeParse({ ...base, check: 'number', hints: secretHints }).success,
    ).toBe(false);
    expect(
      PublicMicroTask.safeParse({ ...base, check: 'freehand', rubric: 'secret' }).success,
    ).toBe(false);
    expect(
      PublicMicroTask.safeParse({ ...base, check: 'direction', directions: ['left', 'left'] })
        .success,
    ).toBe(false);
    expect(
      PublicMicroTask.safeParse({
        ...base,
        check: 'choice',
        options: [
          { id: 'a', label: 'A' },
          { id: 'a', label: 'B' },
        ],
      }).success,
    ).toBe(false);
  });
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
