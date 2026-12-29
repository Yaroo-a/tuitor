// The screens the shell leads to, with only what the app knows: the courses and whether a lesson
// runs. The rest belongs to UI-16 (course) and UI-05 (settings).
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import type { Backdrop, CourseConfig, CourseView } from '@tutor/contracts';
import { useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Button } from '../components/button';
import { nextExam } from '../courses/course-facts';
import { CourseLines, dueName, DueText } from '../courses/course-lines';
import { Icon } from '../icons/icon';
import { formatDays } from '../i18n/format';
import type { Messages } from '../i18n/messages';
import { useLanguage } from '../i18n/use-language';
import type { LessonState } from '../lesson/lesson-store';
import { cn } from '../lib';
import { Plant, PlantCard, ScenePreview } from '../pixel/art';
import { placeOf } from '../pixel/palettes';
import type { PlantName } from '../pixel/plants';
import { EVENING_FROM } from '../theme/sky';
import { useTheme } from '../theme/use-theme';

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
  topicRef: Ref<HTMLInputElement>;
  /** Starts a lesson of the course and shows the board. */
  onStart: (courseId: string) => void;
  onTopic: (courseId: string, topic: string) => void;
  /** Shows the board as it is. */
  onOpenBoard: () => void;
}

const lessonLabel = (t: Messages, lesson: LessonState) =>
  lesson.phase === 'idle' ? t.lesson.new : t.lesson.running;

/** Length of `title` in `lesson:start`. */
const MAX_TOPIC = 300;

/** The topic is optional: the button starts at once, and so does Enter in the field. */
function StartForm({
  lesson,
  courseId,
  topicRef,
  onStart,
  onTopic,
  children,
}: Pick<LessonActions, 'lesson' | 'topicRef' | 'onStart' | 'onTopic'> & {
  courseId: string;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const noteId = useId();
  const topic = lesson.topics[courseId] ?? '';
  const failed = lesson.startFailedFor === courseId;
  return (
    <form
      className="w-full max-w-pane"
      onSubmit={(event) => {
        event.preventDefault();
        onStart(courseId);
      }}
    >
      {/* By the width of the column: the other button leaves the row before the hint is cut. */}
      <div className="flex flex-wrap items-start gap-gap">
        <div className="flex max-w-full min-w-0 flex-auto flex-col items-start gap-pad-xs">
          {/* Large text in a small window: the button goes under the hint instead of over it. */}
          <div className="flex w-full min-w-0 flex-wrap items-center rounded-dialog bg-surface p-pad-xs shadow-field has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-ring">
            {/* As wide as its hint in any language and size of text, whatever is typed. */}
            <div
              data-hint={t.lesson.topicPlaceholder}
              className="grid h-control max-w-full min-w-0 flex-auto items-center text-chat *:col-start-1 *:row-start-1 before:invisible before:min-w-0 before:col-start-1 before:row-start-1 before:overflow-hidden before:pl-pad-x before:whitespace-nowrap before:content-[attr(data-hint)]"
            >
              <input
                ref={topicRef}
                type="text"
                aria-label={t.lesson.topic}
                aria-describedby={failed ? noteId : undefined}
                placeholder={t.lesson.topicPlaceholder}
                maxLength={MAX_TOPIC}
                autoComplete="off"
                value={topic}
                onChange={(event) => onTopic(courseId, event.target.value)}
                className="h-full w-0 min-w-full scroll-mb-field bg-transparent pl-pad-x text-fg outline-none placeholder:text-fg-muted placeholder-shown:text-ellipsis"
              />
            </div>
            <Button type="submit" variant="primary" className="ml-auto rounded-card">
              {t.lesson.start}
            </Button>
          </div>
          {/* Right under the field; it does not widen the column. */}
          {failed && (
            <div className="w-0 min-w-full">
              <p
                id={noteId}
                role="alert"
                className="flex w-fit items-center gap-gap rounded-tt bg-warn-soft px-pad-x py-pad-xs text-small text-fg"
              >
                <Icon name="triangle-alert" size="sm" className="text-warn" />
                {topic.trim() === '' ? t.lesson.startFailed : t.lesson.startFailedTopic}
              </p>
            </div>
          )}
        </div>
        {children}
      </div>
    </form>
  );
}

/** Goes on with the lesson that runs, or starts a new one. */
function LessonButtons({
  lesson,
  courseId,
  topicRef,
  onStart,
  onTopic,
  onOpenBoard,
}: LessonActions & { courseId: string | null }) {
  const { t } = useLanguage();
  if (lesson.phase !== 'idle') {
    return (
      <Button variant="primary" size="lg" onClick={onOpenBoard}>
        {t.lesson.continue}
      </Button>
    );
  }
  const openBoard = (
    <Button variant="glass" size="lg" data-testid="open-board" onClick={onOpenBoard}>
      {t.lesson.openBoard}
    </Button>
  );
  if (courseId === null) return openBoard;
  return <StartForm {...{ lesson, courseId, topicRef, onStart, onTopic }}>{openBoard}</StartForm>;
}

/** From this number on the courses are rows with a search field. */
export const ROWS_FROM = 9;
/** Fewer than this stay the size of a card instead of filling the row. */
const FEW = 4;

const matches = (title: string, query: string) =>
  title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

function CourseTiles({
  courses,
  views,
  plants,
  onCourse,
}: {
  courses: readonly CourseConfig[];
  views: readonly CourseView[];
  plants: ReadonlyMap<string, PlantName>;
  onCourse: (courseId: string) => void;
}) {
  const { t } = useLanguage();
  const facts = useId();
  const rows = courses.length >= ROWS_FROM;
  return (
    <ul
      aria-label={t.courses.list}
      data-size={rows ? 'rows' : courses.length < FEW ? 'few' : 'cards'}
      className="tt-tiles"
    >
      {courses.map((course) => (
        <li key={course.id} className="flex min-w-0">
          <button
            type="button"
            title={course.title}
            aria-label={course.title}
            aria-describedby={`${facts}-${course.id}`}
            onClick={() => onCourse(course.id)}
            className={cn(
              'tt-tile flex w-full min-w-0 cursor-pointer overflow-hidden rounded-card bg-surface text-left text-fg shadow-sheet focus-ring',
              rows ? 'h-row items-center' : 'flex-col',
            )}
          >
            <PlantCard
              name={plants.get(course.id)!}
              className={rows ? 'size-row' : 'h-tile-art w-full'}
            />
            <span className={cn('flex min-w-0 flex-col px-pad-x-lg', !rows && 'w-full py-pad-x')}>
              <span
                className={cn(
                  'line-clamp-2 font-title break-words',
                  rows ? 'text-body' : 'text-brand',
                )}
              >
                {course.title}
              </span>
              <CourseLines
                id={`${facts}-${course.id}`}
                course={views.find(({ id }) => id === course.id)}
                short={rows}
              />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface HomeScreenProps extends ScreenHeadingProps, LessonActions {
  plants: ReadonlyMap<string, PlantName>;
  /** Height of the part that stands on the landscape. */
  heroHeight: number;
  /** What main knows of the courses; empty: the cards show only their names. */
  views: readonly CourseView[];
  onCourse: (courseId: string) => void;
  onArchive: () => void;
}

export function HomeScreen({
  headingRef,
  plants,
  heroHeight,
  views,
  onCourse,
  onArchive,
  ...actions
}: HomeScreenProps) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState('');
  const { courses, archived, coursesLoaded, selectedCourseId } = actions.lesson;
  const exam = nextExam(views, new Date());
  const examCourse = courses.find((course) => course.id === exam?.courseId);
  const selected = courses.find((course) => course.id === selectedCourseId);
  const searched = courses.length >= ROWS_FROM && query.trim() !== '';
  const found = searched ? courses.filter(({ title }) => matches(title, query)) : courses;
  return (
    <div className="flex h-full flex-col">
      <section
        aria-label={t.lesson.title}
        style={{ minHeight: heroHeight }}
        className="tt-on-scene flex flex-none flex-col items-start px-page pt-hero-top"
      >
        {selected && (
          <>
            <p className="font-control text-scene-muted">{lessonLabel(t, actions.lesson)}</p>
            <p
              title={selected.title}
              className="mt-pad-xs line-clamp-2 max-w-hero font-title text-hero text-balance break-words"
            >
              {selected.title}
            </p>
          </>
        )}
        <div className="mt-pad-x-lg flex w-full flex-wrap gap-gap">
          {/* Until the courses are known there is nothing to start. */}
          {coursesLoaded && <LessonButtons {...actions} courseId={selectedCourseId} />}
        </div>
        {exam && examCourse && (
          <Button
            variant="glass"
            aria-label={`${dueName(t, exam.deadline)} ${formatDays(language, exam.days)}, ${examCourse.title}`}
            title={`${exam.deadline.title} · ${examCourse.title}`}
            onClick={() => onCourse(examCourse.id)}
            className="mt-pad max-w-full rounded-full"
          >
            <Icon name="calendar" className="text-warn" />
            <DueText {...exam} />
            {/* The course above is named already. */}
            {examCourse.id !== selectedCourseId && (
              <span className="min-w-0 truncate text-fg-muted">{examCourse.title}</span>
            )}
          </Button>
        )}
      </section>
      <div className="tt-on-scene mt-section flex flex-none flex-wrap items-center gap-gap px-page pb-pad">
        <Heading headingRef={headingRef} className="mr-auto text-heading">
          {t.courses.title}
        </Heading>
        {courses.length >= ROWS_FROM && (
          <label className="flex h-control-sm max-w-search min-w-0 flex-1 items-center gap-gap rounded-tt bg-glass px-pad-x text-scene-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
            <Icon name="search" size="sm" />
            <input
              type="search"
              value={query}
              aria-label={t.courses.find}
              placeholder={t.courses.find}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-scene-muted"
            />
          </label>
        )}
        {archived.length > 0 && (
          <Button variant="glass" size="sm" onClick={onArchive}>
            <Icon name="archive" size="sm" />
            {t.courses.archive}
          </Button>
        )}
      </div>
      <div className="tt-fade-ends min-h-tiles flex-1 overflow-y-auto px-page pt-pad pb-page">
        {found.length > 0 ? (
          <CourseTiles {...{ courses: found, views, plants, onCourse }} />
        ) : (
          <p role="status" className="text-chat">
            {searched ? t.courses.notFound : archived.length > 0 && t.courses.allArchived}
          </p>
        )}
      </div>
    </div>
  );
}

/** Finished courses. Their pages and boards stay as they were. */
export function ArchiveScreen({
  headingRef,
  courses,
  plants,
  heroHeight,
  onRestore,
}: ScreenHeadingProps & {
  courses: readonly CourseConfig[];
  plants: ReadonlyMap<string, PlantName>;
  heroHeight: number;
  /** `false`: the course is still here. */
  onRestore: (courseId: string) => Promise<boolean>;
}) {
  const { t } = useLanguage();
  const [note, setNote] = useState<{ failed: boolean; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const restore = async ({ id, title }: CourseConfig) => {
    if (busy) return;
    setBusy(true);
    const done = await onRestore(id);
    setBusy(false);
    setNote({ failed: !done, title });
    // The button of the course goes away with it.
    if (done) list.current?.focus();
  };
  return (
    <div className="flex min-h-full flex-col">
      <div
        style={{ minHeight: heroHeight }}
        className="tt-on-scene flex flex-none flex-col items-start justify-end px-page pb-pad-x-lg"
      >
        <Heading headingRef={headingRef} className="text-hero">
          {t.courses.archive}
        </Heading>
        {courses.length > 0 && (
          <p className="font-control text-scene-muted">{t.courses.archived(courses.length)}</p>
        )}
      </div>
      <div
        ref={list}
        tabIndex={-1}
        aria-label={t.courses.archive}
        role="region"
        className="mx-page my-pad-x-lg flex flex-col gap-pad-x-lg rounded-card focus-ring"
      >
        <p role={note?.failed ? 'alert' : 'status'} className="text-chat empty:hidden">
          {note
            ? (note.failed ? t.courses.restoreFailed : t.courses.restored)(note.title)
            : courses.length === 0 && t.courses.archiveEmpty}
        </p>
        <ul aria-label={t.courses.list} data-size="actions" className="tt-tiles">
          {courses.map((course) => (
            <li
              key={course.id}
              className="flex min-h-row min-w-0 items-center overflow-hidden rounded-card bg-surface text-fg shadow-sheet"
            >
              <PlantCard name={plants.get(course.id)!} className="size-row self-start" />
              {/* Large text or a long name: the button goes under it. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-pad-xs py-pad pr-pad-x pl-pad-x-lg">
                <span
                  title={course.title}
                  className="line-clamp-2 max-w-full min-w-0 flex-auto font-title text-body break-words"
                >
                  {course.title}
                </span>
                <Button
                  size="sm"
                  aria-label={t.courses.restoreCourse(course.title)}
                  onClick={() => void restore(course)}
                  className="ml-auto"
                >
                  <Icon name="archive-restore" size="sm" />
                  {t.courses.restore}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** No courses yet: one wide scene with the pet (it is drawn by the shell). */
export function FirstScreen({
  headingRef,
  failed,
  onRetry,
  onOpenBoard,
}: ScreenHeadingProps &
  Pick<LessonActions, 'onOpenBoard'> & {
    /** The config was not read, so whether there are courses is not known. */
    failed: boolean;
    onRetry: () => void;
  }) {
  const { t } = useLanguage();
  return (
    <div className="tt-on-scene flex flex-col items-center gap-pad-x px-page pt-page text-center">
      <Heading headingRef={headingRef} className="text-hero text-balance">
        {failed ? t.lesson.configFailed : t.courses.first}
      </Heading>
      {failed ? (
        <Button variant="primary" size="lg" onClick={onRetry}>
          {t.courses.retry}
        </Button>
      ) : (
        <p className="max-w-dialog text-chat text-scene-muted text-balance">{t.lesson.noCourses}</p>
      )}
      <Button variant="glass" size="lg" data-testid="open-board" onClick={onOpenBoard}>
        {t.lesson.openBoard}
      </Button>
    </div>
  );
}

export interface CourseScreenProps extends ScreenHeadingProps, LessonActions {
  course: CourseConfig;
  /** `null`: no room for it. */
  plant: PlantName | null;
  heroHeight: number;
  /** Past boards, under the landscape. */
  past?: ReactNode;
}

export function CourseScreen({
  headingRef,
  course,
  plant,
  heroHeight,
  past,
  ...actions
}: CourseScreenProps) {
  const { t } = useLanguage();
  const { phase, selectedCourseId } = actions.lesson;
  const other = phase !== 'idle' && selectedCourseId !== course.id;
  return (
    <>
      <div
        style={{ minHeight: heroHeight }}
        className="tt-on-scene flex flex-wrap items-end gap-x-pad-x-lg gap-y-pad px-page"
      >
        {plant && <Plant name={plant} scale={3} className="-mb-pad" />}
        <div className="min-w-0 shrink grow basis-crumbs pb-pad-x">
          <Heading headingRef={headingRef} className="line-clamp-3 text-hero text-balance">
            {course.title}
          </Heading>
          <p className="font-control text-scene-muted">
            {other ? t.lesson.otherRunning : lessonLabel(t, actions.lesson)}
          </p>
        </div>
        <div className={cn('flex flex-wrap gap-gap pb-pad-x-lg', phase === 'idle' && 'w-full')}>
          <LessonButtons {...actions} courseId={course.id} />
        </div>
      </div>
      {past}
    </>
  );
}

/** Autumn and snow open with levels: UI-23. */
const BACKDROP_CHOICES = [
  'pet',
  'meadow',
  'forest',
  'mountains',
  'coast',
] as const satisfies readonly Backdrop[];

/** The first piece of «Вигляд» of UI-05: what stands behind the window. */
export function SettingsScreen() {
  const { t } = useLanguage();
  const { backdrop, setBackdrop, eveningSky, setEveningSky } = useTheme();
  return (
    <div className="mx-auto flex max-w-pane flex-col gap-pad-x-lg rounded-card bg-surface p-chat text-fg shadow-sheet">
      <section className="flex flex-col gap-pad-x">
        <h2 className="font-title text-heading">{t.look.backdrop}</h2>
        <ToggleGroup.Root
          type="single"
          value={backdrop}
          // Radix reports '' when the chosen one is clicked again.
          onValueChange={(value) => {
            const next = BACKDROP_CHOICES.find((choice) => choice === value);
            if (next) setBackdrop(next);
          }}
          aria-label={t.look.backdrop}
          className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-pad-x"
        >
          {BACKDROP_CHOICES.map((choice) => (
            <ToggleGroup.Item
              key={choice}
              value={choice}
              className="cursor-pointer overflow-hidden rounded-tt-lg bg-bg text-left font-control outline-offset-2 focus-ring data-[state=on]:outline-3 data-[state=on]:outline-accent"
            >
              <ScenePreview place={placeOf(choice)} className="h-preview" />
              <span className="flex items-center gap-pad-xs px-pad-x py-pad text-small">
                <span className="min-w-0 flex-1">{t.look.backdrops[choice]}</span>
                {backdrop === choice && <Icon name="check" size="sm" />}
              </span>
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
      </section>
      <label className="flex cursor-pointer items-start gap-pad-x">
        <input
          type="checkbox"
          checked={eveningSky}
          onChange={(event) => setEveningSky(event.target.checked)}
          className="mt-pad-xs size-icon-sm flex-none cursor-pointer accent-accent focus-ring"
        />
        <span>
          <span className="block font-control">{t.look.eveningSky}</span>
          <span className="block text-small text-fg-muted">
            {t.look.eveningSkyNote(EVENING_FROM)}
          </span>
        </span>
      </label>
    </div>
  );
}
