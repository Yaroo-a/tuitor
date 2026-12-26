// TEMPORARY (UI-14): neutral lesson start/stop controls in the header of the lesson screen
// (QUESTIONS п.20, п.21). UI-03 replaces them.
import { useId, useSyncExternalStore } from 'react';
import { Button } from '../components/button';
import { useLanguage } from '../i18n/use-language';
import type { LessonStore } from './lesson-store';

export interface LessonToolbarProps {
  store: LessonStore;
}

export function LessonToolbar({ store }: LessonToolbarProps) {
  const { t } = useLanguage();
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const selectId = useId();
  const { phase, courses, selectedCourseId } = state;

  return (
    <div className="flex min-w-0 items-center gap-gap" data-testid="lesson-toolbar">
      {courses.length > 1 && (
        <div className="flex min-w-0 items-center">
          <label htmlFor={selectId} className="sr-only">
            {t.lesson.course}
          </label>
          <select
            id={selectId}
            value={selectedCourseId ?? ''}
            title={courses.find((course) => course.id === selectedCourseId)?.title}
            disabled={phase !== 'idle'}
            onChange={(event) => store.selectCourse(event.target.value)}
            className={
              'h-control w-full max-w-select min-w-0 truncate rounded-tt bg-surface px-pad-x text-body text-fg ' +
              'shadow-field focus-ring disabled:bg-sunken disabled:text-fg-muted disabled:shadow-none'
            }
          >
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </div>
      )}
      <Button
        variant="primary"
        disabled={phase !== 'idle' || selectedCourseId === null}
        onClick={() => void store.start()}
      >
        {t.lesson.start}
      </Button>
      <Button disabled={phase !== 'active'} onClick={() => void store.stop()}>
        {t.lesson.stop}
      </Button>
    </div>
  );
}
