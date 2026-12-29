import type { CourseDeadlineView, CourseView, SourceView } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import { daysUntil, nextDue, nextExam, syncFact } from './course-facts';

const now = new Date(2026, 11, 26, 23, 50);
const due = (kind: CourseDeadlineView['kind'], dueDate: string): CourseDeadlineView => ({
  ...{ id: `${kind}-${dueDate}`, title: kind, kind, dueDate },
  source: 'manual',
});
const source = (patch: Partial<SourceView>): SourceView => ({
  ...{ id: 's', kind: 'moodle', label: '1', autosync: true, status: 'ok' },
  ...patch,
});
const course = (id: string, deadlines: CourseDeadlineView[], archived = false): CourseView => ({
  ...{ id, title: id, archived, deadlines, sources: [] },
});

it('days are of the calendar, not of 24 hours, also over a change of the clock', () => {
  expect(daysUntil('2026-12-26', now)).toBe(0);
  expect(daysUntil('2026-12-27', now)).toBe(1);
  expect(daysUntil('2026-12-25', now)).toBe(-1);
  expect(daysUntil('2027-01-04', now)).toBe(9);
  expect(daysUntil('2027-03-29', new Date(2027, 2, 27, 0, 5))).toBe(2);
});

it('the nearest deadline that has not passed', () => {
  const list = [due('final', '2027-01-20'), due('quiz', '2026-12-26'), due('other', '2026-12-01')];
  expect(nextDue(list, now)).toMatchObject({ deadline: { kind: 'quiz' }, days: 0 });
  expect(nextDue([due('final', '2026-12-25')], now)).toBeNull();
  expect(nextDue([], now)).toBeNull();
});

it('the nearest exam is of a course that is not finished; homework is not an exam', () => {
  const courses = [
    course('a', [due('assignment', '2026-12-27'), due('final', '2027-01-20')]),
    course('b', [due('midterm', '2027-01-04')]),
    course('c', [due('midterm', '2026-12-28')], true),
  ];
  expect(nextExam(courses, now)).toMatchObject({ courseId: 'b', days: 9 });
  expect(nextExam([course('a', [due('quiz', '2026-12-27')])], now)).toBeNull();
});

describe('syncFact', () => {
  const old = '2026-12-18T09:00:00Z';
  const late = '2026-12-25T23:00:00+02:00';

  it.each([
    ['nothing without sources', [], null],
    ['nothing before the first sync', [source({ status: 'never' })], null],
    [
      'the last success of all',
      [source({ lastSyncedAt: late }), source({ lastSyncedAt: old })],
      { state: 'synced', at: late },
    ],
    [
      'a running sync first',
      [source({ status: 'error', errorCode: 'failed' }), source({ status: 'syncing' })],
      { state: 'syncing' },
    ],
    [
      'a failure over a success',
      [source({ lastSyncedAt: late }), source({ status: 'error', errorCode: 'unreachable' })],
      { state: 'failed' },
    ],
    [
      'the sign-in, which the student can fix',
      [
        source({ status: 'error', errorCode: 'failed' }),
        source({ status: 'error', errorCode: 'needs_login' }),
      ],
      { state: 'needs_login' },
    ],
    [
      'Moodle only where it is Moodle',
      [source({ kind: 'link', status: 'error', errorCode: 'needs_login' })],
      { state: 'failed' },
    ],
  ])('tells %s', (_, sources, fact) => {
    expect(syncFact(sources)).toEqual(fact);
  });
});
