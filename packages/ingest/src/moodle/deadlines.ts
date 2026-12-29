// Deadlines of a course, only from the date fields of Moodle. A date in a name or a text is not
// looked for: a wrong deadline is worse than none.
import type { MoodleDeadlineInput } from '@tutor/storage';
import type { MoodleSection } from './client.js';
import { cleanName } from './secrets.js';

/** Of `CourseDeadlineView`. */
const MAX_TITLE_CHARS = 200;

/** Module types with a deadline, and what it is called. An exam is not told apart from a quiz. */
export const DEADLINE_KINDS = { assign: 'assignment', quiz: 'quiz' } as const;
export type DeadlineModule = keyof typeof DEADLINE_KINDS;

export interface ModuleDate {
  readonly moduleId: number;
  readonly name: string;
  /** Unix seconds: one moment, the same in every time zone. `null` without a date. */
  readonly at: number | null;
}

/** Those with a date whose module is in the course and open for the student. */
export function courseDeadlines(
  sections: readonly MoodleSection[],
  type: DeadlineModule,
  dates: readonly ModuleDate[],
): MoodleDeadlineInput[] {
  const open = new Set(
    sections
      .filter((section) => section.available)
      .flatMap((section) => section.modules)
      .filter((module) => module.type === type && module.available)
      .map((module) => module.id),
  );
  return dates.flatMap(({ moduleId, name, at }) => {
    if (at === null || !open.has(moduleId)) return [];
    const fallback = `${type} ${moduleId}`;
    const title = Array.from(
      cleanName(name, fallback)
        .replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ')
        .trim(),
    );
    return [
      {
        key: String(moduleId),
        title: title.slice(0, MAX_TITLE_CHARS).join('').trim() || fallback,
        kind: DEADLINE_KINDS[type],
        dueAt: new Date(at * 1000),
      },
    ];
  });
}
