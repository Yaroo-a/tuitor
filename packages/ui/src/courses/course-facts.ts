// What a course card may say, from `course:list` alone. Nothing is counted or guessed: what is not
// known is `null` and is not shown.
import type { CourseDeadlineView, CourseView, SourceView } from '@tutor/contracts';

/** Cards tell of a deadline this many days ahead. */
export const DUE_DAYS = 14;

/** Whole calendar days from `now` to a day `YYYY-MM-DD`; negative: it has passed. */
export function daysUntil(day: string, now: Date): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.UTC(year, month - 1, date) - today) / 86_400_000);
}

export interface Due {
  deadline: CourseDeadlineView;
  days: number;
}

/** The nearest one that has not passed. */
export function nextDue(deadlines: readonly CourseDeadlineView[], now: Date): Due | null {
  return deadlines
    .map((deadline) => ({ deadline, days: daysUntil(deadline.dueDate, now) }))
    .filter(({ days }) => days >= 0)
    .reduce<Due | null>((next, due) => (next && next.days <= due.days ? next : due), null);
}

const isExam = ({ kind }: CourseDeadlineView) => kind === 'midterm' || kind === 'final';

/** The nearest exam of the courses that are not finished. */
export function nextExam(
  courses: readonly CourseView[],
  now: Date,
): (Due & { courseId: string }) | null {
  return courses
    .filter(({ archived }) => !archived)
    .flatMap(({ id, deadlines }) => {
      const due = nextDue(deadlines.filter(isExam), now);
      return due ? [{ ...due, courseId: id }] : [];
    })
    .reduce<(Due & { courseId: string }) | null>(
      (next, due) => (next && next.days <= due.days ? next : due),
      null,
    );
}

export type SyncFact =
  { state: 'syncing' | 'needs_login' | 'failed' } | { state: 'synced'; at: string } | null;

/** One word for all the sources: what goes on, then what went wrong, then the last success. */
export function syncFact(sources: readonly SourceView[]): SyncFact {
  if (sources.some(({ status }) => status === 'syncing')) return { state: 'syncing' };
  const failed = sources.filter(({ status }) => status === 'error');
  if (failed.some(({ kind, errorCode }) => kind === 'moodle' && errorCode === 'needs_login')) {
    return { state: 'needs_login' };
  }
  if (failed.length > 0) return { state: 'failed' };
  const at = sources
    .flatMap(({ lastSyncedAt }) => lastSyncedAt ?? [])
    .reduce((last, time) => (Date.parse(time) > Date.parse(last) ? time : last), '');
  return at === '' ? null : { state: 'synced', at };
}
