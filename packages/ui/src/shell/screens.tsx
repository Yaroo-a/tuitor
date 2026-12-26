// The screens the shell leads to, with only what the app knows: the courses and whether a lesson
// runs. The rest belongs to UI-04 (home), UI-16 (course) and UI-05 (settings).
import type { CourseConfig } from '@tutor/contracts';
import type { ReactNode, Ref } from 'react';
import { Button } from '../components/button';
import type { Messages } from '../i18n/messages';
import { useLanguage } from '../i18n/use-language';
import type { LessonState } from '../lesson/lesson-store';
import { cn } from '../lib';
import { EmptyMeadow, Plant, PlantStrip } from '../pixel/art';
import { plantForCourse } from '../pixel/plants';

export interface ScreenHeadingProps {
  headingRef: Ref<HTMLHeadingElement>;
}

function Heading({
  headingRef,
  className,
  children,
}: ScreenHeadingProps & { className: string; children: ReactNode }) {
  return (
    <h1
      ref={headingRef}
      tabIndex={-1}
      className={cn('rounded-tt-sm font-title break-words focus-ring', className)}
    >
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

const lessonLabel = (t: Messages, lesson: LessonState) =>
  lesson.phase === 'idle' ? t.lesson.new : t.lesson.running;

/** The main block of a page: the lesson that runs, or a new one. */
function LessonBlock({
  lesson,
  note,
  title,
  courseId,
  onStart,
  onOpenBoard,
}: LessonActions & { note?: string | undefined; title: string; courseId: string | null }) {
  const { t } = useLanguage();
  const running = lesson.phase !== 'idle';
  return (
    <section
      aria-label={t.lesson.title}
      className="flex flex-wrap items-center gap-x-section gap-y-pad-x-lg rounded-card bg-hero p-hero text-hero-fg"
    >
      <div className="min-w-crumbs flex-1">
        {note !== undefined && <p className="text-hero-muted">{note}</p>}
        <p className="font-title text-title break-words">{title}</p>
      </div>
      <div className="flex gap-gap">
        {running ? (
          <Button variant="hero" size="lg" onClick={onOpenBoard}>
            {t.lesson.continue}
          </Button>
        ) : (
          <>
            <Button
              variant="hero"
              size="lg"
              disabled={courseId === null}
              onClick={() => {
                if (courseId !== null) onStart(courseId);
              }}
            >
              {t.lesson.start}
            </Button>
            <Button variant="heroSubtle" size="lg" onClick={onOpenBoard}>
              {t.lesson.openBoard}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

/** Courses in a row; the ground goes on to the end of the last row. */
const COLUMNS = 3;

function CourseBeds({
  courses,
  onCourse,
}: {
  courses: LessonState['courses'];
  onCourse: (courseId: string) => void;
}) {
  const { t } = useLanguage();
  const empty = (COLUMNS - (courses.length % COLUMNS)) % COLUMNS;
  return (
    <ul aria-label={t.courses.list} className="mt-pad-x grid grid-cols-3 gap-y-pad-x">
      {courses.map((course, index) => (
        <li key={course.id} className="min-w-0">
          <button
            type="button"
            title={course.title}
            onClick={() => onCourse(course.id)}
            className="block w-full cursor-pointer rounded-b-tt-lg pb-pad-x-lg text-left transition-colors focus-ring hover:bg-sunken"
          >
            <PlantStrip plant={plantForCourse(course.id)} seed={index + 5} />
            <span className="mt-gap line-clamp-2 px-pad-x font-title text-brand break-words">
              {course.title}
            </span>
          </button>
        </li>
      ))}
      {Array.from({ length: empty }, (_, index) => (
        <li key={index} role="presentation" aria-hidden="true">
          <PlantStrip seed={courses.length + index + 5} />
        </li>
      ))}
    </ul>
  );
}

export function HomeScreen({
  headingRef,
  onCourse,
  ...actions
}: ScreenHeadingProps & LessonActions & { onCourse: (courseId: string) => void }) {
  const { t } = useLanguage();
  const { courses, selectedCourseId, coursesLoaded } = actions.lesson;
  const selected = courses.find((course) => course.id === selectedCourseId);
  const none = coursesLoaded && courses.length === 0;
  return (
    <div className="flex min-h-full flex-col">
      <LessonBlock
        {...actions}
        note={selected && lessonLabel(t, actions.lesson)}
        title={selected?.title ?? t.courses.needed}
        courseId={selectedCourseId}
      />
      <Heading headingRef={headingRef} className="mt-section self-start text-heading">
        {t.courses.title}
      </Heading>
      {none ? (
        <>
          <p className="mt-gap text-chat text-fg-muted">{t.courses.none}</p>
          <EmptyMeadow className="-mx-page mt-auto -mb-page" />
        </>
      ) : (
        <CourseBeds courses={courses} onCourse={onCourse} />
      )}
    </div>
  );
}

export function CourseScreen({
  headingRef,
  course,
  ...actions
}: ScreenHeadingProps & LessonActions & { course: CourseConfig }) {
  const { t } = useLanguage();
  const { phase, selectedCourseId, courses } = actions.lesson;
  const other = phase !== 'idle' && selectedCourseId !== course.id;
  const running = courses.find((c) => c.id === selectedCourseId);
  return (
    <>
      <div className="mb-pad-x-lg flex items-center gap-pad-x-lg">
        <Plant name={plantForCourse(course.id)} />
        <Heading headingRef={headingRef} className="min-w-0 text-title">
          {course.title}
        </Heading>
      </div>
      <LessonBlock
        {...actions}
        note={other ? t.lesson.otherRunning : undefined}
        title={(other ? running?.title : undefined) ?? lessonLabel(t, actions.lesson)}
        courseId={course.id}
      />
    </>
  );
}

export function SettingsScreen() {
  const { t } = useLanguage();
  return <p className="text-fg-muted">{t.shell.noSettings}</p>;
}
