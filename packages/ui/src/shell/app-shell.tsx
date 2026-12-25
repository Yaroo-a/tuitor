// The frame of every screen (mockup v3–v5): header with the path on the left, a full-height
// right column with the pet's place and the chat. The lesson screen (the board) is always
// mounted and laid out: other screens cover it, so the lesson, the chat and unsaved input
// survive every transition, and no transition calls the model.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { cn } from '../lib';
import type { LessonStore } from '../lesson/lesson-store';
import type { ConnectionStore } from './connection-store';
import { Breadcrumb, Header, type Crumb } from './header';
import { APP_TITLE, type Screen } from './screen';
import { CourseScreen, HomeScreen, SettingsScreen } from './screens';
import { CHROME_ATTRIBUTE, useBoardKeys } from './use-board-keys';
import { useChatOpen } from './use-chat-open';

export interface AppShellProps {
  lessonStore: LessonStore;
  connectionStore: ConnectionStore;
  board: ReactNode;
  /** `inactiveReason` is set while there is no lesson a message could go to. */
  chat: (inactiveReason: string | undefined) => ReactNode;
  /** Temporary lesson controls, shown in the header of the lesson screen. */
  lessonControls?: ReactNode;
  /** Experience scale and course trail (M3); hidden while there is nothing to show. */
  progress?: ReactNode;
  trail?: ReactNode;
  /** Told which screen is shown, e.g. to switch lesson hotkeys off elsewhere. */
  onScreenChange?: (screen: Screen['name']) => void;
}

const SIDE_BUTTON =
  'cursor-pointer rounded-tt-sm text-path text-fg-muted hover:bg-surface-2 hover:text-fg ' +
  'focus-visible:outline-2 focus-visible:outline-ring';

export function AppShell({
  lessonStore,
  connectionStore,
  board,
  chat,
  lessonControls,
  progress,
  trail,
  onScreenChange,
}: AppShellProps) {
  const lesson = useSyncExternalStore(lessonStore.subscribe, lessonStore.getState);
  const connection = useSyncExternalStore(connectionStore.subscribe, connectionStore.getState);
  // The app opens on the board: the home screen has no content of its own before UI-04.
  const [screen, setScreen] = useState<Screen>({ name: 'lesson' });
  // Folding the column hides the control that had the focus: it moves to the paired one.
  const column = useRef<HTMLElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const rememberFocus = useCallback(() => {
    refocus.current = column.current?.contains(document.activeElement) ?? false;
  }, []);
  const { open, toggle } = useChatOpen(screen.name !== 'settings', rememberFocus);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (open ? hideButton : showButton).current?.focus();
  }, [open]);
  const chatId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const lessonLayer = useRef<HTMLDivElement>(null);
  const shown = useRef(screen);
  const onLesson = screen.name === 'lesson';
  const inSettings = screen.name === 'settings';

  useBoardKeys(onLesson);

  useEffect(() => onScreenChange?.(screen.name), [screen.name, onScreenChange]);

  // A new screen is announced by moving the focus to it (not when the app opens).
  useEffect(() => {
    if (shown.current === screen) return;
    shown.current = screen;
    if (screen.name === 'lesson') lessonLayer.current?.focus();
    else heading.current?.focus();
  }, [screen]);

  const goHome = useCallback(() => setScreen({ name: 'home' }), []);
  const goSettings = useCallback(() => setScreen({ name: 'settings' }), []);
  const goCourse = (courseId: string) => setScreen({ name: 'course', courseId });
  const openBoard = () => setScreen({ name: 'lesson' });
  const startLesson = (courseId: string) => {
    lessonStore.selectCourse(courseId);
    openBoard();
    void lessonStore.start();
  };
  const actions = { lesson, onStart: startLesson, onOpenBoard: openBoard };

  const courseId = screen.name === 'course' ? screen.courseId : lesson.selectedCourseId;
  const course = lesson.courses.find((c) => c.id === courseId);
  const crumbs: Crumb[] = [
    { label: APP_TITLE, onSelect: screen.name === 'home' ? undefined : goHome },
  ];
  if (screen.name === 'course' && course) crumbs.push({ label: course.title });
  if (onLesson) {
    if (course) crumbs.push({ label: course.title, onSelect: () => goCourse(course.id) });
    crumbs.push({ label: 'Урок', keep: true });
  }

  const otherCourse = screen.name === 'course' && screen.courseId !== lesson.selectedCourseId;
  const chatInactive =
    lesson.phase !== 'active'
      ? 'Писати тютору можна лише під час уроку.'
      : otherCourse
        ? 'Триває урок іншого курсу: повернися до нього, щоб писати.'
        : undefined;

  return (
    <div className="relative h-full bg-bg text-fg" data-testid="app-shell">
      <div className={cn('flex h-full', inSettings && 'invisible')} inert={inSettings}>
        <div className="flex min-w-0 flex-1 flex-col">
          <Header
            progress={progress}
            trail={trail}
            controls={onLesson ? lessonControls : undefined}
            connection={connection}
            onSettings={goSettings}
          >
            <Breadcrumb crumbs={crumbs} />
          </Header>
          <main className="relative min-h-0 flex-1">
            <div
              ref={lessonLayer}
              tabIndex={-1}
              role="region"
              aria-label="Дошка уроку"
              data-testid="board-area"
              inert={!onLesson}
              className={cn('isolate h-full overflow-hidden', !onLesson && 'invisible')}
            >
              {board}
            </div>
            {(screen.name === 'home' || screen.name === 'course') && (
              <div
                data-testid={`${screen.name}-screen`}
                className="absolute inset-0 flex flex-col gap-pad-x-lg overflow-y-auto bg-bg p-pad-x-lg"
              >
                {screen.name === 'course' && course ? (
                  <CourseScreen
                    headingRef={heading}
                    course={course}
                    {...actions}
                    onOpenBoard={() => {
                      // Ignored while a lesson runs: its course stays selected.
                      lessonStore.selectCourse(course.id);
                      openBoard();
                    }}
                  />
                ) : (
                  <HomeScreen headingRef={heading} onCourse={goCourse} {...actions} />
                )}
              </div>
            )}
          </main>
        </div>
        <aside
          ref={column}
          {...{ [CHROME_ATTRIBUTE]: '' }}
          aria-label="Пет і чат"
          className="flex min-h-0 shrink-0 flex-col border-l-side border-line-side transition-[flex-basis]"
          style={{ flexBasis: open ? 'var(--tt-chat-width)' : 'var(--tt-strip-w)', minWidth: 0 }}
        >
          {!open && (
            <button
              ref={showButton}
              type="button"
              aria-label="Показати чат"
              aria-expanded={false}
              aria-controls={chatId}
              title="Чат (Ctrl+\)"
              onClick={toggle}
              className={cn(SIDE_BUTTON, 'h-full w-full')}
            >
              ‹
            </button>
          )}
          <div
            id={chatId}
            data-testid="chat-area"
            data-open={open}
            inert={!open}
            className={cn('flex min-h-0 flex-col overflow-hidden', open ? 'flex-1' : 'h-0 w-0')}
          >
            <div className="relative shrink-0 p-pad-x-lg pb-0">
              {/* The pet's place; the pet itself is PET-02. */}
              <div data-testid="pet-slot" className="h-pet rounded-tt border border-line-side" />
              <button
                ref={hideButton}
                type="button"
                aria-label="Сховати чат"
                aria-expanded={true}
                aria-controls={chatId}
                title="Чат (Ctrl+\)"
                onClick={toggle}
                className={cn(
                  SIDE_BUTTON,
                  'absolute top-pad-x-lg right-pad-x-lg size-control-icon',
                )}
              >
                ›
              </button>
            </div>
            <section aria-label="Чат" className="min-h-0 flex-1">
              {chat(chatInactive)}
            </section>
          </div>
        </aside>
      </div>
      {inSettings && (
        <div className="absolute inset-0 flex flex-col bg-bg" data-testid="settings-screen">
          <Header connection={connection} onSettings={goSettings}>
            <button
              type="button"
              onClick={goHome}
              className="cursor-pointer rounded-tt-sm text-path text-link hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              ← Головна
            </button>
            <h1
              ref={heading}
              tabIndex={-1}
              className="min-w-0 flex-1 truncate text-title focus-visible:outline-2"
            >
              Налаштування
            </h1>
          </Header>
          <main className="min-h-0 flex-1 overflow-y-auto p-pad-x-lg">
            <SettingsScreen />
          </main>
        </div>
      )}
    </div>
  );
}
