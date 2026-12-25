// Only the frame of the screens the shell leads to; their content belongs to UI-04 (home),
// UI-16 (course) and UI-05 (settings). Nothing here is invented data.
import type { CourseConfig } from '@tutor/contracts';
import type { ReactNode, Ref } from 'react';
import { Button } from '../components/button';
import type { LessonState } from '../lesson/lesson-store';

export interface ScreenHeadingProps {
  headingRef: Ref<HTMLHeadingElement>;
}

function Heading({ headingRef, children }: ScreenHeadingProps & { children: ReactNode }) {
  return (
    <h1 ref={headingRef} tabIndex={-1} className="text-path focus-visible:outline-2">
      {children}
    </h1>
  );
}

export interface LessonActions {
  lesson: LessonState;
  /** Starts a lesson of the course and shows the board. */
  onStart: (courseId: string) => void;
  /** Shows the board as it is. */
  onOpenBoard: () => void;
}

function LessonButtons({
  lesson,
  courseId,
  onStart,
  onOpenBoard,
}: LessonActions & { courseId: string | null }) {
  if (lesson.phase !== 'idle') {
    return (
      <div className="flex gap-gap">
        <Button variant="primary" onClick={onOpenBoard}>
          Продовжити
        </Button>
      </div>
    );
  }
  return (
    <div className="flex gap-gap">
      <Button
        variant="primary"
        disabled={courseId === null}
        onClick={() => {
          if (courseId !== null) onStart(courseId);
        }}
      >
        Почати урок
      </Button>
      <Button onClick={onOpenBoard}>Відкрити дошку</Button>
    </div>
  );
}

export function HomeScreen({
  headingRef,
  onCourse,
  ...actions
}: ScreenHeadingProps & LessonActions & { onCourse: (courseId: string) => void }) {
  const { courses, selectedCourseId, coursesLoaded } = actions.lesson;
  return (
    <>
      <Heading headingRef={headingRef}>Мої курси</Heading>
      <LessonButtons {...actions} courseId={selectedCourseId} />
      {courses.length > 0 ? (
        <ul className="flex flex-wrap gap-pad-x-lg">
          {courses.map((course) => (
            <li key={course.id}>
              <button
                type="button"
                onClick={() => onCourse(course.id)}
                className="cursor-pointer rounded-tt border border-line p-pad-x-lg text-path hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {course.title}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        coursesLoaded && <p className="text-fg-muted">Курсів ще немає.</p>
      )}
    </>
  );
}

export function CourseScreen({
  headingRef,
  course,
  ...actions
}: ScreenHeadingProps & LessonActions & { course: CourseConfig }) {
  const other = actions.lesson.phase !== 'idle' && actions.lesson.selectedCourseId !== course.id;
  return (
    <>
      <Heading headingRef={headingRef}>{course.title}</Heading>
      {other && <p className="text-fg-muted">Зараз триває урок іншого курсу.</p>}
      <LessonButtons {...actions} courseId={course.id} />
    </>
  );
}

export function SettingsScreen() {
  return <p className="text-fg-muted">Розділів налаштувань ще немає.</p>;
}
