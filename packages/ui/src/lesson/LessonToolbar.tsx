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
      {phase === 'idle' && courses.length > 1 && (
        // A narrow header has no room for it; the course is chosen on the home screen too.
        <div className="flex min-w-0 items-center max-wide:hidden">
          <label htmlFor={selectId} className="sr-only">
            {t.lesson.course}
          </label>
          <select
            id={selectId}
            value={selectedCourseId ?? ''}
            title={courses.find((course) => course.id === selectedCourseId)?.title}
            onChange={(event) => store.selectCourse(event.target.value)}
            className={
              'h-control w-full max-w-select min-w-0 truncate rounded-tt bg-glass px-pad-x text-body text-fg ' +
              'focus-ring'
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
      {/* One button: what is done and undone in the same place, and the focus stays on it. */}
      {phase === 'idle' || phase === 'starting' ? (
        <Button
          key="lesson"
          variant="primary"
          disabled={phase !== 'idle' || selectedCourseId === null}
          onClick={() => void store.start()}
        >
          {t.lesson.start}
        </Button>
      ) : (
        <Button
          key="lesson"
          variant="glass"
          disabled={phase !== 'active'}
          onClick={() => void store.stop()}
        >
          {t.lesson.stop}
        </Button>
      )}
    </div>
  );
}
