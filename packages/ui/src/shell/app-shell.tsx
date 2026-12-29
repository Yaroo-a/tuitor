// The frame of every screen: one landscape under the whole window, the header on its sky, the
// pet and the chat on the right. The lesson screen (the board) is always mounted and laid out:
// other screens stand in front of it, so the lesson, the chat and unsaved input survive every
// transition, and no transition calls the model.
import type { CourseView, LessonSummary } from '@tutor/contracts';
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
import { Card } from '../components/card';
import { Icon } from '../icons/icon';
import { useLanguage } from '../i18n/use-language';
import { cn } from '../lib';
import type { LessonStore } from '../lesson/lesson-store';
import { offersNext, StepBar } from '../lesson/step-bar';
import { Landscape, PetStill } from '../pixel/art';
import { placeOf } from '../pixel/palettes';
import { usePixelRatio } from '../pixel/pixel-scale';
import { plantsForCourses } from '../pixel/plants';
import { useTheme } from '../theme/use-theme';
import type { ConnectionStore } from './connection-store';
import {
  BoardProblem,
  NoCheckLine,
  PastBoardMark,
  PastBoards,
  SaveTroubleLine,
  UnsavedDialog,
  usePastBoardName,
  type PastBoardsView,
} from './past-boards';
import { BackLink, Header, Path } from './header';
import {
  NO_PLANT_HEIGHT,
  NARROW_WIDTH,
  PET_SINK,
  seedlingPlace,
  shellLayout,
  useWindowSize,
} from './layout';
import { APP_TITLE, type Screen } from './screen';
import { ArchiveScreen, CourseScreen, FirstScreen, HomeScreen, SettingsScreen } from './screens';
import { hotkeyLabel, useHotkeys } from './hotkeys';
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
  /** Without it there is no list and no word about saving. */
  past?: PastBoardsView | undefined;
  /** Deadlines and materials of the courses (`course:list`). */
  courseViews?: readonly CourseView[];
  /** Takes a course out of the archive; `false`: it could not. */
  onRestoreCourse?: (courseId: string) => Promise<boolean>;
}

const NO_VIEWS: readonly CourseView[] = [];

/** Growth is not counted yet: PET-02 and the mastery model (M3) replace this. */
const PET_STAGE = 'calf';
/** Below it the board needs every line. */
const LOW_HEIGHT = 440;
/** Width of the folded column. */
const STRIP_WIDTH = 112;

export function AppShell({
  lessonStore,
  connectionStore,
  board,
  chat,
  lessonControls,
  progress,
  trail,
  past,
  courseViews = NO_VIEWS,
  onRestoreCourse = () => Promise.resolve(false),
}: AppShellProps) {
  const pastName = usePastBoardName();
  const { t } = useLanguage();
  const { backdrop, mood, reducedMotion } = useTheme();
  const lesson = useSyncExternalStore(lessonStore.subscribe, lessonStore.getState);
  const connection = useSyncExternalStore(connectionStore.subscribe, connectionStore.getState);
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const { width, height } = useWindowSize();
  const ratio = usePixelRatio();
  const narrow = width < NARROW_WIDTH;
  const onLesson = screen.name === 'lesson';
  const opened = past?.open ?? null;
  /** A past board is on the screen: no tutor, no conversation. */
  const onPast = onLesson && opened !== null;
  const problem = onPast ? opened.problem : null;
  // Folding hides the control that had the focus: it moves to the one that unfolds.
  const column = useRef<HTMLElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    // In a narrow window the layer hides itself or what is under it; the composer stays.
    refocus.current = narrow
      ? Boolean(focused?.closest('[data-conversation], main'))
      : (column.current?.contains(focused) ?? false);
  }, [narrow]);
  const first =
    screen.name === 'home' &&
    lesson.coursesLoaded &&
    lesson.courses.length + lesson.archived.length === 0;
  // In a narrow window there is nothing to open over a past board.
  const hasChat = screen.name !== 'settings' && !first && !(narrow && onPast);
  const { open, setOpen } = useChatOpen(narrow, hasChat, rememberFocus);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    toggleButton.current?.focus();
  }, [open]);
  // Another layout can hide or remove what had the focus. It is read while the old layout still
  // stands: a render can see the new width before the window tells of it with `resize`.
  const narrowBefore = useRef(narrow);
  const focusedBefore = narrowBefore.current === narrow ? null : document.activeElement;
  useLayoutEffect(() => {
    if (narrowBefore.current === narrow) return;
    narrowBefore.current = narrow;
    if (!focusedBefore || focusedBefore === document.body) return;
    if (!focusedBefore.isConnected || focusedBefore.closest('[inert]')) {
      toggleButton.current?.focus();
    }
  }, [narrow, focusedBefore]);
  const chatId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const topicField = useRef<HTMLInputElement>(null);
  /** A failed start brought the student back: on to the field, not to the top of the screen. */
  const startFailed = useRef(false);
  const lessonLayer = useRef<HTMLDivElement>(null);
  const shown = useRef(screen);
  const inSettings = screen.name === 'settings';

  /** The conversation of a narrow window stands over the board and the screens. */
  const covered = narrow && open;
  // A board under an explanation or a question must not change unseen.
  useBoardKeys(onLesson && !covered && problem === null && !past?.unsaved);
  useHotkeys(lesson.hotkeys, () => {
    // Only the answer in front of the student is checked.
    const board = onLesson && !covered && problem === null ? lessonStore.getBoard() : null;
    return {
      ...(board && { check: () => void board.submitCheck() }),
      ...(hasChat && { toggleChat: () => setOpen(!open) }),
    };
  });
  const chatKey = hotkeyLabel(lesson.hotkeys.toggleChat);

  // A new screen is announced by moving the focus to it (not when the app opens).
  useEffect(() => {
    if (shown.current === screen) return;
    shown.current = screen;
    const toField = startFailed.current;
    startFailed.current = false;
    if (screen.name === 'lesson') lessonLayer.current?.focus();
    else if (toField && topicField.current) topicField.current.focus();
    // The start of a lesson stands above the heading of the home screen.
    else heading.current?.focus({ preventScroll: true });
  }, [screen]);

  /** Where to go when the past board has closed. */
  const afterClose = useRef<Screen | null>(null);
  const go = (next: Screen) => {
    // The layer would hide what was asked for.
    if (covered) setOpen(false);
    // The only way out of a past board: its owner saves it first. Settings only cover it.
    if (past && opened && (next.name === 'home' || next.name === 'course')) {
      afterClose.current = next;
      past.onClose();
    } else setScreen(next);
  };
  const goHome = () => go({ name: 'home' });
  const goSettings = () => go({ name: 'settings' });
  const goCourse = (courseId: string) => go({ name: 'course', courseId });
  const openBoard = () => go({ name: 'lesson' });
  const openFreeBoard = () => {
    // While a lesson runs it is the board of the lesson.
    if (lesson.phase === 'idle') past?.onFreeBoard();
    openBoard();
  };
  const startLesson = (courseId: string) => {
    lessonStore.selectCourse(courseId);
    openBoard();
    void lessonStore.start().then(() => {
      if (lessonStore.getState().startFailedFor !== courseId) return;
      // Back to the field with the topic, unless the student has already gone elsewhere.
      setScreen((now) => {
        if (now.name !== 'lesson') return now;
        startFailed.current = true;
        return screen;
      });
    });
  };
  const onTopic = (courseId: string, topic: string) => lessonStore.setTopic(courseId, topic);
  const actions = {
    lesson,
    topicRef: topicField,
    onTopic,
    onStart: startLesson,
    onOpenBoard: openFreeBoard,
  };
  const plants = useMemo(
    // The archived ones too: a course that comes back keeps its plant.
    () => plantsForCourses([...lesson.courses, ...lesson.archived].map((course) => course.id)),
    [lesson.courses, lesson.archived],
  );

  const courseOf = ({ courseId }: LessonSummary): Screen =>
    lesson.courses.some((c) => c.id === courseId) ? { name: 'course', courseId } : { name: 'home' };
  // The owner of the board opens and closes it (closing saves first); the screen follows.
  const openedLesson = opened?.lesson ?? null;
  const openedBefore = useRef<LessonSummary | null>(null);
  useEffect(() => {
    const before = openedBefore.current;
    openedBefore.current = openedLesson;
    if (openedLesson !== null) {
      if (before?.lessonId !== openedLesson.lessonId) openBoard();
    } else if (before !== null) {
      const next = afterClose.current ?? (onLesson && lesson.phase === 'idle' && courseOf(before));
      if (next) go(next);
    }
    afterClose.current = null;
    // Only a board that opens or closes moves the student.
  }, [openedLesson]);
  // Every visit asks again: a lesson may have added a board.
  const showCourse = useRef(past?.onShowCourse);
  showCourse.current = past?.onShowCourse;
  const hasPast = past !== undefined;
  useEffect(() => {
    if (hasPast && screen.name === 'course') showCourse.current?.(screen.courseId);
  }, [screen, hasPast]);
  // The conversation could be left open by a wider window.
  useEffect(() => {
    if (narrow && onPast && open) setOpen(false);
  }, [narrow, onPast, open, setOpen]);
  // The buttons of the problem go away with it.
  const hadProblem = useRef(false);
  useEffect(() => {
    if (hadProblem.current && !problem && onPast) lessonLayer.current?.focus();
    hadProblem.current = Boolean(problem);
  }, [problem, onPast]);

  const courseId =
    screen.name === 'course'
      ? screen.courseId
      : onPast
        ? opened.lesson.courseId
        : lesson.selectedCourseId;
  const course = lesson.courses.find((c) => c.id === courseId);
  const openedName = onPast ? pastName(opened.lesson, course?.title) : null;

  const folded = !narrow && !open;
  const layout = shellLayout({
    ...{ width, height, ratio },
    kind: first ? 'first' : screen.name === 'archive' ? 'course' : screen.name,
    folded: folded ? STRIP_WIDTH : null,
  });
  const { head, petPixel, horizon, scene } = layout;
  const heroHeight = horizon - head;
  const seedling = seedlingPlace({ width, height, ratio }, layout);

  const otherCourse = screen.name === 'course' && screen.courseId !== lesson.selectedCourseId;
  const chatInactive =
    onPast && !problem
      ? t.past.chat
      : lesson.phase !== 'active'
        ? t.shell.chatNeedsLesson
        : otherCourse
          ? t.shell.chatOtherCourse
          : undefined;
  const toggleLabel = open ? t.shell.hideChat : t.shell.showChat;
  const stepBar = onLesson && !onPast && lesson.phase === 'active' && lesson.view && (
    <StepBar
      view={lesson.view}
      status={lesson.nextStatus}
      store={lessonStore}
      folded={folded}
      over={narrow}
      low={height < LOW_HEIGHT}
    />
  );
  const slot: ChatSlot = {
    above: !folded && stepBar,
    aboveActs: Boolean(stepBar) && offersNext(lesson.view),
    inactiveReason: chatInactive,
    away: onPast,
    beside: layout.pet === 'strip' && !folded && <PetStill stage={PET_STAGE} px={petPixel} />,
    over: narrow ? { open, setOpen, toggleRef: toggleButton, hotkey: chatKey } : undefined,
  };

  return (
    <div className="relative h-full overflow-hidden bg-bg text-fg" data-testid="app-shell">
      <Landscape
        scene={scene}
        place={placeOf(backdrop)}
        mood={mood}
        moving={!onLesson && !reducedMotion}
      />
      {/* Under the text and the button of the first run, so it never takes their clicks. */}
      {first && (
        <PetStill
          stage="seedling"
          px={seedling.px}
          className="absolute"
          style={{ left: seedling.left, top: seedling.top }}
        />
      )}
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
              {onLesson && !onPast && lessonControls}
              {!narrow && !first && (
                <Button
                  ref={toggleButton}
                  variant="ghost"
                  size="icon"
                  aria-label={toggleLabel}
                  aria-expanded={open}
                  aria-controls={chatId}
                  title={`${toggleLabel} (${chatKey})`}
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
            {(screen.name === 'course' || screen.name === 'archive') && (
              <BackLink label={t.courses.title} onSelect={goHome} />
            )}
            {onLesson && (
              <>
                {course ? (
                  <BackLink label={course.title} onSelect={() => goCourse(course.id)} />
                ) : (
                  <BackLink label={t.courses.title} onSelect={goHome} />
                )}
                {openedName ? (
                  <>
                    <span
                      aria-current="page"
                      title={openedName.title}
                      className="min-w-0 truncate border-l border-scene-muted pl-pad-x font-title"
                    >
                      {openedName.title}
                    </span>
                    <PastBoardMark day={openedName.day} />
                  </>
                ) : (
                  <span
                    aria-current="page"
                    className="shrink-0 border-l border-scene-muted pl-pad-x font-title"
                  >
                    {t.lesson.title}
                  </span>
                )}
              </>
            )}
          </Path>
        </Header>
        <div
          data-testid="stage"
          className={cn(
            'relative min-h-0 flex-1',
            // The board and the conversation share the first row, the composer is under them.
            narrow ? 'grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto]' : 'flex',
          )}
          // What the layer covers is inert, so a press beside the layer lands here and closes it.
          onPointerDown={(event) => {
            if (covered && event.target === event.currentTarget) setOpen(false);
          }}
        >
          <main
            inert={covered}
            className={cn(
              'relative min-h-0 min-w-0',
              narrow ? 'col-start-1 row-start-1' : 'flex-1',
            )}
          >
            <div
              ref={lessonLayer}
              tabIndex={-1}
              role="region"
              aria-label={t.shell.board}
              data-testid="board-area"
              inert={!onLesson}
              className={cn(
                'isolate relative flex h-full flex-col overflow-hidden bg-board focus-ring',
                !narrow && 'rounded-tr-card',
                // Some controls of the editor set their own visibility.
                !onLesson && 'invisible opacity-0',
              )}
            >
              <div className="isolate min-h-0 flex-1" inert={problem !== null}>
                {board}
              </div>
              {past && (
                <SaveTroubleLine
                  trouble={past.trouble}
                  inLesson={lesson.phase !== 'idle'}
                  onRetry={past.onRetrySave}
                />
              )}
              {/* One line at a time: two would leave no board in a low window. */}
              {onPast && (
                <NoCheckLine shown={past!.checkAsked && !problem && past!.trouble === null} />
              )}
              {past && problem && (
                <BoardProblem
                  {...problem}
                  onBack={() => go(courseOf(opened!.lesson))}
                  onRetry={past.onRetryOpen}
                  onPrevious={past.onOpenPrevious}
                />
              )}
            </div>
            {(screen.name === 'home' || screen.name === 'course' || screen.name === 'archive') && (
              <div
                data-testid={`${screen.name}-screen`}
                className="absolute inset-0 overflow-y-auto"
              >
                {screen.name === 'course' && course ? (
                  <CourseScreen
                    headingRef={heading}
                    course={course}
                    plant={height < NO_PLANT_HEIGHT ? null : plants.get(course.id)!}
                    heroHeight={heroHeight}
                    past={
                      past?.list?.courseId === course.id && (
                        <PastBoards
                          list={past.list}
                          courseTitle={course.title}
                          locked={lesson.phase !== 'idle'}
                          onOpen={past.onOpen}
                          onMore={past.onMore}
                          onRetry={past.onRetryList}
                        />
                      )
                    }
                    {...actions}
                    onOpenBoard={() => {
                      // Ignored while a lesson runs: its course stays selected.
                      lessonStore.selectCourse(course.id);
                      openFreeBoard();
                    }}
                  />
                ) : screen.name === 'archive' ? (
                  <ArchiveScreen
                    headingRef={heading}
                    courses={lesson.archived}
                    plants={plants}
                    heroHeight={heroHeight}
                    onRestore={onRestoreCourse}
                  />
                ) : first ? (
                  <FirstScreen
                    headingRef={heading}
                    failed={lesson.configFailed}
                    onRetry={() => void lessonStore.loadConfig()}
                    onOpenBoard={openFreeBoard}
                  />
                ) : (
                  <HomeScreen
                    headingRef={heading}
                    plants={plants}
                    heroHeight={heroHeight}
                    views={courseViews}
                    onCourse={goCourse}
                    onArchive={() => go({ name: 'archive' })}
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
            className={cn(
              'relative min-h-0 shrink-0 flex-col',
              !first && (narrow ? 'contents' : 'flex'),
            )}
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
                aria-expanded={false}
                aria-controls={chatId}
                title={`${t.shell.showChat} (${chatKey})`}
                onClick={() => setOpen(true)}
                className="mx-pad-x mt-section h-auto flex-col gap-pad-xs py-pad text-small"
              >
                <Icon name="message-square" />
                {t.shell.chat}
              </Button>
            )}
            {folded && stepBar}
            <section
              id={chatId}
              aria-label={t.shell.chat}
              data-testid="chat-area"
              data-open={open}
              inert={folded}
              className={chatBox(narrow, folded)}
            >
              {chat(slot)}
            </section>
          </aside>
        </div>
      </div>
      {past && (
        <UnsavedDialog
          open={past.unsaved}
          onStay={() => {
            afterClose.current = null;
            past.onStay();
          }}
          onLeave={past.onLeave}
        />
      )}
      <SaveLookNotice />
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

/** The look is chosen in the header and in the settings, so its refusal is shown over both. */
function SaveLookNotice() {
  const { t } = useLanguage();
  const { saveFailed, retrySave, dismissSaveFailed } = useTheme();
  if (!saveFailed) return null;
  return (
    <Card
      role="alert"
      tone="warn"
      className="absolute inset-x-0 top-over-header z-20 mx-auto w-fit max-w-dialog flex-row items-center text-small shadow-float"
    >
      <span className="min-w-0 flex-1">{t.errors.look}</span>
      <Button size="sm" onClick={retrySave}>
        {t.chat.retry}
      </Button>
      <Button size="sm" variant="ghost" onClick={dismissSaveFailed}>
        {t.look.dismiss}
      </Button>
    </Card>
  );
}

/** The folded chat keeps its place in the tree, without a size. */
function chatBox(narrow: boolean, folded: boolean): string {
  if (narrow) return 'contents';
  return cn('min-h-0 min-w-0 overflow-hidden', folded ? 'h-0 w-0' : 'flex-1');
}
