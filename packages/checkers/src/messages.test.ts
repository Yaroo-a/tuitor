// Verdict texts in both tutor languages and language-independent number parsing (LESSON-11).
import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '@tutor/contracts';
import type { AnswerValue, Language, MicroTask, Verdict } from '@tutor/contracts';
import { VERDICT_MESSAGES, checkAnswer, checkNumberInput } from './index.js';
import type { CheckOptions, NumberTask, VerdictMessage } from './index.js';

const CYRILLIC = /\p{Script=Cyrillic}/u;
const base = { id: 'task-1', conceptId: 'concept-a', prompt: 'Task.' };

const numberTask = (value: number, unit?: string): NumberTask => ({
  ...base,
  check: 'number',
  tolerance: 0,
  expectedAnswer: { check: 'number', value },
  ...(unit === undefined ? {} : { unit }),
});
const direction = (value: 'left' | 'none'): MicroTask => ({
  ...base,
  check: 'direction',
  directions: ['left', 'right', 'none'],
  expectedAnswer: { check: 'direction', value },
});
const choice: MicroTask = {
  ...base,
  check: 'choice',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
  expectedAnswer: { check: 'choice', optionId: 'a' },
};

function answered(task: MicroTask, answer: AnswerValue, options: CheckOptions): Verdict {
  const result = checkAnswer(task, answer, options);
  if (result.kind !== 'verdict') throw new Error('expected a verdict');
  return result.verdict;
}

/** One scenario per message key: a new key without a scenario is a type error. */
const SCENARIOS: Record<keyof (typeof VERDICT_MESSAGES)['uk'], (options: CheckOptions) => Verdict> =
  {
    numberCorrect: (o) => checkNumberInput(numberTask(5), '5', o),
    numberWrong: (o) => checkNumberInput(numberTask(5), '6', o),
    numberEmpty: (o) => checkNumberInput(numberTask(5), ' ', o),
    numberNonFinite: (o) => checkNumberInput(numberTask(5), '∞', o),
    numberAmbiguousSeparator: (o) => checkNumberInput(numberTask(5), '1,500', o),
    numberInvalidFormat: (o) => checkNumberInput(numberTask(5), 'abc', o),
    numberUnitMismatch: (o) => checkNumberInput(numberTask(5, 'm'), '5 cm', o),
    numberUnexpectedUnit: (o) => checkNumberInput(numberTask(5), '5 cm', o),
    directionCorrect: (o) => answered(direction('left'), { check: 'direction', value: 'left' }, o),
    directionWrong: (o) => answered(direction('left'), { check: 'direction', value: 'right' }, o),
    directionNotOffered: (o) => answered(direction('left'), { check: 'direction', value: 'up' }, o),
    choiceCorrect: (o) => answered(choice, { check: 'choice', optionId: 'a' }, o),
    choiceWrong: (o) => answered(choice, { check: 'choice', optionId: 'b' }, o),
    choiceUnknownOption: (o) => answered(choice, { check: 'choice', optionId: 'zz' }, o),
  };

const texts = (verdict: Verdict): string[] => [
  verdict.summary,
  ...(verdict.comments ?? []).map((c) => c.text),
];

describe('verdict texts in both languages', () => {
  it.each(Object.entries(SCENARIOS))('%s', (_key, run) => {
    const uk = run({ language: 'uk' });
    const en = run({ language: 'en' });
    for (const text of texts(uk)) expect(text).toMatch(CYRILLIC);
    for (const text of texts(en)) expect(text).not.toMatch(CYRILLIC);
    // Only the text depends on the language.
    expect(texts(en)).toHaveLength(texts(uk).length);
    const strip = ({ summary: _s, comments: _c, ...rest }: Verdict): unknown => rest;
    expect(strip(en)).toEqual(strip(uk));
    // Callers that pass no language keep the Ukrainian text.
    expect(run({})).toEqual(uk);
  });

  it('names every direction in both languages', () => {
    const all = ['left', 'right', 'up', 'down', 'none'] as const;
    const build = (language: Language): VerdictMessage[] =>
      all.flatMap((d) => [
        VERDICT_MESSAGES[language].directionCorrect(d),
        VERDICT_MESSAGES[language].directionNotOffered(d),
      ]);
    for (const language of LANGUAGES) {
      const summaries = build(language).map((m) => `${m.summary} ${m.comment ?? ''}`);
      expect(new Set(summaries).size).toBe(all.length * 2);
      for (const text of summaries) {
        expect(text).not.toContain('undefined');
        expect(CYRILLIC.test(text)).toBe(language === 'uk');
      }
    }
  });

  it('rejects an unknown language', () => {
    expect(() => checkNumberInput(numberTask(5), '5', { language: 'fr' as Language })).toThrow();
  });
});

describe.each(LANGUAGES)('numbers with the tutor language %s', (language) => {
  it.each([
    ['1,5', 1.5],
    ['1.5', 1.5],
    ['1 500', 1500],
    ['1\u00a0500,5', 1500.5],
    ['1 500.5', 1500.5],
    ['−3', -3],
    ['-3', -3],
    ['−1,5', -1.5],
    ['0,125', 0.125],
  ])('%s is %d', (raw, value) => {
    expect(checkNumberInput(numberTask(value), raw, { language }).status).toBe('correct');
  });

  it.each(['1,500', '1.500', '−1,500'])('%s is refused, whichever reading is right', (raw) => {
    const sign = raw.startsWith('−') ? -1 : 1;
    for (const value of [1.5 * sign, 1500 * sign]) {
      const verdict = checkNumberInput(numberTask(value), raw, { language });
      expect(verdict.status).toBe('wrong');
      expect(verdict.summary).toBe(VERDICT_MESSAGES[language].numberAmbiguousSeparator.summary);
    }
  });
});
