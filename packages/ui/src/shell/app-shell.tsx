// The frame of every screen: one landscape under the whole window, the header on its sky, the
// pet and the chat on the right. The lesson screen (the board) is always mounted and laid out:
// other screens stand in front of it, so the lesson, the chat and unsaved input survive every
// transition, and no transition calls the model.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import type { ChatSlot } from '../chat/chat-panel';
import { Button } from '../components/button';
import { Icon } from '../icons/icon';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import type { LessonStore } from '../lesson/lesson-store';
import { Landscape, PetStill } from '../pixel/art';
import { placeOf } from '../pixel/palettes';
import { usePixelRatio } from '../pixel/pixel-scale';
import { plantsForCourses } from '../pixel/plants';
import { useTheme } from '../theme/use-theme';
import type { ConnectionStore } from './connection-store';
import { BackLink, Header, Path } from './header';
import { NARROW_WIDTH, PET_SINK, shellLayout, useWindowSize } from './layout';
import { APP_TITLE, type Screen } from './screen';
import { CourseScreen, FirstScreen, HomeScreen, SettingsScreen } from './screens';
import { CHROME_ATTRIBUTE, useBoardKeys } from './use-board-keys';
import { useChatOpen } from './use-chat-open';

export interface AppShellProps {
  lessonStore: LessonStore;
  connectionStore: ConnectionStore;
  board: ReactNode;
  /** The chat, told where it stands and whether a message has somewhere to go. */
  chat: (slot: ChatSlot) => ReactNode;
  /** Temporary lesson controls, shown in the header of the lesson screen. */
  lessonControls?: ReactNode;
  /** Level of the pet (UI-23) and course trail (M3); hidden while there is nothing to show. */
  progress?: ReactNode;
  trail?: ReactNode;
  /** Told which screen is shown, e.g. to switch lesson hotkeys off elsewhere. */
  onScreenChange?: (screen: Screen['name']) => void;
}

/** Growth is not counted yet: PET-02 and the mastery model (M3) replace this. */
const PET_STAGE = 'calf';
/** `--tt-strip-w`: the folded column. */
const STRIP_WIDTH = 112;
/** A frame of the first pet, in art pixels. */
const SEEDLING_WIDTH = 81;
const SEEDLING_HEIGHT = 82;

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
  const { backdrop, mood, reducedMotion } = useTheme();
  const lesson = useSyncExternalStore(lessonStore.subscribe, lessonStore.getState);
  const connection = useSyncExternalStore(connectionStore.subscribe, connectionStore.getState);
  // The app opens on the board: the home screen has no content of its own before UI-04.
  const [screen, setScreen] = useState<Screen>({ name: 'lesson' });
  const { width, height } = useWindowSize();
  const ratio = usePixelRatio();
  const narrow = width < NARROW_WIDTH;
  // Folding hides the control that had the focus: it moves to the one that unfolds.
  const column = useRef<HTMLElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    // The composer of a narrow window stays where it is.
    refocus.current = narrow
      ? Boolean(focused?.closest('[data-conversation]'))
      : (column.current?.contains(focused) ?? false);
  }, [narrow]);
  const { open, setOpen } = useChatOpen(narrow, screen.name !== 'settings', rememberFocus);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    toggleButton.current?.focus();
  }, [open]);
  const chatId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const lessonLayer = useRef<HTMLDivElement>(null);
  const shown = useRef(screen);
  const onLesson = screen.name === 'lesson';
  const inSettings = screen.name === 'settings';
  const first = screen.name === 'home' && lesson.coursesLoaded && lesson.courses.length === 0;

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
  const plants = useMemo(
    () => plantsForCourses(lesson.courses.map((course) => course.id)),
    [lesson.courses],
  );

  const courseId = screen.name === 'course' ? screen.courseId : lesson.selectedCourseId;
  const course = lesson.courses.find((c) => c.id === courseId);

  const folded = !narrow && !open;
  const layout = shellLayout({
    ...{ width, height, ratio },
    kind: first ? 'first' : screen.name,
    folded: folded ? STRIP_WIDTH : null,
  });
  const { head, petPixel, horizon, scene } = layout;
  const heroHeight = horizon - head;

  const otherCourse = screen.name === 'course' && screen.courseId !== lesson.selectedCourseId;
  const chatInactive =
    lesson.phase !== 'active'
      ? t.shell.chatNeedsLesson
      : otherCourse
        ? t.shell.chatOtherCourse
        : undefined;
  const toggleLabel = open ? t.shell.hideChat : t.shell.showChat;
  const slot: ChatSlot = {
    inactiveReason: chatInactive,
    beside: layout.pet === 'strip' && !folded && <PetStill stage={PET_STAGE} px={petPixel} />,
    over: narrow ? { open, setOpen, toggleRef: toggleButton } : undefined,
  };

  return (
    <div className="relative h-full overflow-hidden bg-bg text-fg" data-testid="app-shell">
      <Landscape
        scene={scene}
        place={placeOf(backdrop)}
        mood={mood}
        moving={!onLesson && !reducedMotion}
      />
      <div
        className={cn('relative flex h-full flex-col', inSettings && 'invisible')}
        data-testid="workspace"
        inert={inSettings}
      >
        <Header
          height={head}
          trail={trail}
          controls={
            <>
              {onLesson && lessonControls}
              {!narrow && !first && (
                <Button
                  ref={toggleButton}
                  variant="ghost"
                  size="icon"
                  aria-label={toggleLabel}
                  aria-expanded={open}
                  aria-controls={chatId}
                  title={`${toggleLabel} (Ctrl+\\)`}
                  onClick={() => setOpen(!open)}
                  className="text-scene hover:bg-glass hover:text-scene"
                >
                  <Icon name={open ? 'panel-right-close' : 'panel-right-open'} size="lg" />
                </Button>
              )}
            </>
          }
          connection={connection}
          onSettings={goSettings}
        >
          <Path>
            {screen.name === 'home' && (
              <p className="truncate font-brand text-brand" aria-current="page">
                {APP_TITLE}
              </p>
            )}
            {screen.name === 'course' && <BackLink label={t.courses.title} onSelect={goHome} />}
            {onLesson && (
              <>
                {course ? (
                  <BackLink label={course.title} onSelect={() => goCourse(course.id)} />
                ) : (
                  <BackLink label={t.courses.title} onSelect={goHome} />
                )}
                <span
                  aria-current="page"
                  className="shrink-0 border-l border-scene-muted pl-pad-x font-title"
                >
                  {t.lesson.title}
                </span>
              </>
            )}
          </Path>
        </Header>
        <div className={cn('relative flex min-h-0 flex-1', narrow && 'flex-col')}>
          <main className="relative min-h-0 min-w-0 flex-1">
            <div
              ref={lessonLayer}
              tabIndex={-1}
              role="region"
              aria-label={t.shell.board}
              data-testid="board-area"
              inert={!onLesson}
              className={cn(
                'isolate h-full overflow-hidden bg-board focus-ring',
                !narrow && 'rounded-tr-card',
                // Some controls of the editor set their own visibility.
                !onLesson && 'invisible opacity-0',
              )}
            >
              {board}
            </div>
            {(screen.name === 'home' || screen.name === 'course') && (
              <div
                data-testid={`${screen.name}-screen`}
                className="absolute inset-0 overflow-y-auto"
              >
                {screen.name === 'course' && course ? (
                  <CourseScreen
                    headingRef={heading}
                    course={course}
                    plant={plants.get(course.id)!}
                    heroHeight={heroHeight}
                    {...actions}
                    onOpenBoard={() => {
                      // Ignored while a lesson runs: its course stays selected.
                      lessonStore.selectCourse(course.id);
                      openBoard();
                    }}
                  />
                ) : first ? (
                  <FirstScreen headingRef={heading} onOpenBoard={openBoard} />
                ) : (
                  <HomeScreen
                    headingRef={heading}
                    plants={plants}
                    heroHeight={heroHeight}
                    onCourse={goCourse}
                    {...actions}
                  />
                )}
              </div>
            )}
          </main>
          <aside
            ref={column}
            {...{ [CHROME_ATTRIBUTE]: '' }}
            aria-label={t.shell.column}
            hidden={first}
            className={cn('relative min-h-0 shrink-0 flex-col', !first && 'flex')}
            style={narrow ? undefined : { width: folded ? STRIP_WIDTH : layout.side }}
          >
            {layout.pet === 'scene' && (
              <div
                data-testid="pet-slot"
                className="relative flex-none"
                style={{ height: heroHeight }}
              >
                <PetStill
                  stage={PET_STAGE}
                  px={petPixel}
                  className={cn('absolute', folded ? 'left-0' : 'left-pad-xs')}
                  style={{ bottom: -PET_SINK * petPixel }}
                />
                {progress !== undefined && !folded && (
                  <div data-testid="progress-slot" className="absolute right-pad-x bottom-pad">
                    {progress}
                  </div>
                )}
              </div>
            )}
            {folded && (
              <Button
                variant="subtle"
                aria-label={t.shell.showChat}
                aria-expanded={false}
                aria-controls={chatId}
                title={`${t.shell.showChat} (Ctrl+\\)`}
                onClick={() => setOpen(true)}
                className="mx-pad-x mt-section h-auto flex-col gap-pad-xs py-pad text-small"
              >
                <Icon name="message-square" />
                {t.shell.chat}
              </Button>
            )}
            <section
              id={chatId}
              aria-label={t.shell.chat}
              data-testid="chat-area"
              data-open={open}
              inert={folded}
              className={cn('min-h-0 min-w-0 overflow-hidden', chatBox(narrow, folded))}
            >
              {chat(slot)}
            </section>
          </aside>
        </div>
      </div>
      {first && (
        <PetStill
          stage="seedling"
          px={scene.px}
          className="absolute"
          style={{
            left: Math.round((scene.width - SEEDLING_WIDTH) / 2) * scene.px,
            top: horizon + 14 * scene.px - SEEDLING_HEIGHT * scene.px,
          }}
        />
      )}
      {inSettings && (
        <div className="absolute inset-0 flex flex-col" data-testid="settings-screen">
          <Header height={head} connection={connection} onSettings={goSettings}>
            <BackLink label={t.shell.home} onSelect={goHome} />
            <h1
              ref={heading}
              tabIndex={-1}
              className="ml-pad min-w-0 flex-1 truncate rounded-tt-sm font-title text-heading focus-ring"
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

/** The folded chat keeps its place in the tree, without a size. */
function chatBox(narrow: boolean, folded: boolean): string {
  if (folded) return 'h-0 w-0';
  return narrow ? 'overflow-visible' : 'flex-1';
}
