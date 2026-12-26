// The frame of every screen: header with the path on the left, a full-height right column with
// the pet on its meadow and the chat under it. The lesson screen (the board) is always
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
import { Button } from '../components/button';
import { Icon } from '../icons/icon';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import type { LessonStore } from '../lesson/lesson-store';
import { Meadow } from '../pixel/art';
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

/** Growth is not counted yet: PET-02 and the mastery model (M3) replace this. */
const PET_STAGE = 'calf';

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
  const { t } = useLanguage();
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
    crumbs.push({ label: t.lesson.title, keep: true });
  }

  const otherCourse = screen.name === 'course' && screen.courseId !== lesson.selectedCourseId;
  const chatInactive =
    lesson.phase !== 'active'
      ? t.shell.chatNeedsLesson
      : otherCourse
        ? t.shell.chatOtherCourse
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
              aria-label={t.shell.board}
              data-testid="board-area"
              inert={!onLesson}
              className={cn(
                'isolate h-full overflow-hidden rounded-tr-card bg-board focus-ring',
                !onLesson && 'invisible',
              )}
            >
              {board}
            </div>
            {(screen.name === 'home' || screen.name === 'course') && (
              <div
                data-testid={`${screen.name}-screen`}
                className="absolute inset-0 overflow-y-auto bg-bg px-page pt-pad-x pb-page"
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
          aria-label={t.shell.column}
          className="flex min-h-0 shrink-0 flex-col transition-[flex-basis]"
          style={{ flexBasis: open ? 'var(--tt-chat-width)' : 'var(--tt-strip-w)', minWidth: 0 }}
        >
          {!open && (
            <>
              <Meadow pet={PET_STAGE} size="strip" />
              <Button
                ref={showButton}
                variant="ghost"
                size="icon"
                aria-label={t.shell.showChat}
                aria-expanded={false}
                aria-controls={chatId}
                title={`${t.shell.showChat} (Ctrl+\\)`}
                onClick={toggle}
                className="mt-gap self-center"
              >
                <Icon name="panel-right-open" size="lg" />
              </Button>
            </>
          )}
          <div
            id={chatId}
            data-testid="chat-area"
            data-open={open}
            inert={!open}
            className={cn('flex min-h-0 flex-col overflow-hidden', open ? 'flex-1' : 'h-0 w-0')}
          >
            <Meadow pet={PET_STAGE}>
              <Button
                ref={hideButton}
                variant="ghost"
                size="icon"
                aria-label={t.shell.hideChat}
                aria-expanded={true}
                aria-controls={chatId}
                title={`${t.shell.hideChat} (Ctrl+\\)`}
                onClick={toggle}
                className="absolute top-pad right-pad text-fg"
              >
                <Icon name="panel-right-close" size="lg" />
              </Button>
            </Meadow>
            <section aria-label={t.shell.chat} className="min-h-0 flex-1">
              {chat(chatInactive)}
            </section>
          </div>
        </aside>
      </div>
      {inSettings && (
        <div className="absolute inset-0 flex flex-col bg-bg" data-testid="settings-screen">
          <Header connection={connection} onSettings={goSettings}>
            <Button variant="ghost" onClick={goHome} className="-ml-pad-x-lg">
              <Icon name="arrow-left" />
              {t.shell.home}
            </Button>
            <h1
              ref={heading}
              tabIndex={-1}
              className="min-w-0 flex-1 truncate rounded-tt-sm font-title text-heading focus-ring"
            >
              {t.shell.settings}
            </h1>
          </Header>
          <main className="min-h-0 flex-1 overflow-y-auto px-page py-pad-x">
            <SettingsScreen />
          </main>
        </div>
      )}
    </div>
  );
}
