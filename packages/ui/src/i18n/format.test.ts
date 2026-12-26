import { describe, expect, it } from 'vitest';
import { formatDate, formatNumber, plural } from './format';
import { MESSAGES } from './messages';

describe('Intl formats', () => {
  it('dates and numbers', () => {
    const date = new Date(2026, 11, 5);
    expect(formatDate('uk', date)).toBe('5 грудня');
    expect(formatDate('en', date)).toBe('5 December');
    // No-break spaces: a number never wraps.
    expect(formatNumber('uk', 12345.6)).toBe('12\u00a0345,6');
    expect(formatNumber('en', 12345.6)).toBe('12,345.6');
  });

  it('plural forms, also where Ukrainian differs from «one or many»', () => {
    const uk = (n: number) =>
      plural('uk', n, { one: 'задача', few: 'задачі', many: 'задач', other: 'задачі' });
    expect([0, 1, 2, 5, 11, 12, 21, 22, 25, 101, 1.5].map(uk)).toEqual([
      'задач',
      'задача',
      'задачі',
      'задач',
      'задач',
      'задач',
      'задача',
      'задачі',
      'задач',
      'задача',
      'задачі',
    ]);
    const en = (n: number) => plural('en', n, { one: 'task', other: 'tasks' });
    expect([0, 1, 2, 21].map(en)).toEqual(['tasks', 'task', 'tasks', 'tasks']);
  });

  it('a form that is not given falls back to `other`', () => {
    expect(plural('uk', 5, { other: 'грн' })).toBe('грн');
  });

  it('counted captions of the board', () => {
    expect(MESSAGES.uk.verdict.moreComments(3)).toBe('Ще коментарів: 3');
    expect([1, 3].map(MESSAGES.en.verdict.moreComments)).toEqual([
      '1 more comment',
      '3 more comments',
    ]);
  });
});
