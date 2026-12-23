// TEMPORARY (UI-14): neutral lesson start/stop controls for the existing `toolbar` slot of
// `TemporaryLessonLayout` (QUESTIONS п.20, п.21). Will be replaced by the human's design.
import { useId, useSyncExternalStore } from 'react';
import { Button } from '../components/button';
import type { LessonStore } from './lesson-store';

export interface LessonToolbarProps {
  store: LessonStore;
}

export function LessonToolbar({ store }: LessonToolbarProps) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const selectId = useId();
  const { phase, courses, selectedCourseId } = state;

  return (
    <div className="flex items-center gap-gap" data-testid="lesson-toolbar">
      {courses.length > 1 && (
        <div className="flex items-center gap-gap">
          <label htmlFor={selectId} className="text-small text-fg-muted">
            Курс
          </label>
          <select
            id={selectId}
            value={selectedCourseId ?? ''}
            disabled={phase !== 'idle'}
            onChange={(event) => store.selectCourse(event.target.value)}
            className={
              'h-control-sm rounded-tt bg-surface-2 px-pad-x text-small text-fg ' +
              'focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50'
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
        size="sm"
        disabled={phase !== 'idle' || selectedCourseId === null}
        onClick={() => void store.start()}
      >
        Почати урок
      </Button>
      <Button
        variant="subtle"
        size="sm"
        disabled={phase !== 'active'}
        onClick={() => void store.stop()}
      >
        Стоп
      </Button>
    </div>
  );
}
