// Past boards of a course: the list on the course page and what stands on the board screen while
// one of them is open. The view only; reading and saving belong to the store (SHELL-18).
import type { CourseId, LessonSummary } from '@tutor/contracts';
import { Button } from '../components/button';
import { Dialog } from '../components/dialog';
import { List, ListRow } from '../components/list';
import { formatDate } from '../i18n/format';
import { useLanguage } from '../i18n/use-language';
import { Icon } from '../icons/icon';
import { CHROME_ATTRIBUTE } from './use-board-keys';

/** `courseId` keeps the boards of one course off the page of another. */
export type PastBoardsList = { courseId: CourseId } & (
  | { state: 'loading' | 'failed' }
  /** Newest first. `more`: there are older ones that are not here. */
  | { state: 'ready'; lessons: readonly LessonSummary[]; more: boolean }
);

/** Why the board is not on the screen. */
export type BoardProblemKind =
  'opening' | 'damaged' | 'too_large' | 'read_failed' | 'unknown_lesson';
/** Why the last changes are not on the disk; `null`: nothing to tell. */
export type SaveTrouble = 'write_failed' | 'too_large' | 'refused' | null;

/** All the view knows about past boards and about saving; the owner of the board fills it. */
export interface PastBoardsView {
  /** Boards of the course on the screen; `null`: nothing is shown. */
  list: PastBoardsList | null;
  /** The past board on the board screen. The shell goes to it, and to its course when it closes. */
  open: {
    lesson: LessonSummary;
    problem: { kind: BoardProblemKind; hasPrevious: boolean } | null;
  } | null;
  /** Of the board on the screen, also of the one of a running lesson. */
  trouble: SaveTrouble;
  /**
   * A check was asked for on the past board («Перевір» or its hotkey): the board says why there is
   * none. The owner sets it, and clears it when a board opens or closes.
   */
  checkAsked: boolean;
  /** The board was asked to close, but its last changes are not saved. */
  unsaved: boolean;
  /** The page of a course is shown, also after a lesson or a past board: fill `list` for it. */
  onShowCourse: (courseId: CourseId) => void;
  /** «Відкрити дошку» without a lesson: the board of no lesson is wanted, as it was left. */
  onFreeBoard: () => void;
  /** Sets `open` at once, with the problem `opening`. A double click calls it twice. */
  onOpen: (lesson: LessonSummary) => void;
  /** Older rows of the list. */
  onMore: () => void;
  onRetryList: () => void;
  onRetryOpen: () => void;
  onOpenPrevious: () => void;
  /** May be called again while it closes. Saves, then sets `open` to `null`, or `unsaved` when the save failed. */
  onClose: () => void;
  onRetrySave: () => void;
  /** Answers to the question about unsaved changes. */
  onStay: () => void;
  onLeave: () => void;
}

const DAY = { day: 'numeric', month: 'long' } as const;
const TIME = { hour: '2-digit', minute: '2-digit' } as const;

/** The year only when it is not this one. */
const dayOf = (date: Date): Intl.DateTimeFormatOptions =>
  date.getFullYear() === new Date().getFullYear() ? DAY : { ...DAY, year: 'numeric' };

/** A lesson without a topic of its own is called by its day. */
export function usePastBoardName() {
  const { t, language } = useLanguage();
  return ({ title, startedAt }: LessonSummary, courseTitle: string | undefined) => {
    const date = new Date(startedAt);
    const day = formatDate(language, date, dayOf(date));
    const time = formatDate(language, date, TIME);
    return title === courseTitle
      ? { title: t.past.untitled(day), day: null, meta: time }
      : { title, day, meta: `${day}, ${time}` };
  };
}

export function PastBoards({
  list,
  courseTitle,
  locked,
  onOpen,
  onMore,
  onRetry,
}: {
  list: PastBoardsList;
  courseTitle: string;
  /** A lesson runs: its board stays on the screen. */
  locked: boolean;
  onOpen: (lesson: LessonSummary) => void;
  onMore: () => void;
  onRetry: () => void;
}) {
  const { t } = useLanguage();
  const name = usePastBoardName();
  return (
    <section
      aria-label={t.past.title}
      className="mx-page mt-pad-x-lg mb-page flex flex-none flex-col gap-pad rounded-card bg-surface p-pad-x-lg text-fg shadow-sheet"
    >
      <h2 className="px-pad-x-lg pt-pad font-title text-heading">{t.past.title}</h2>
      {list.state === 'ready' && list.lessons.length > 0 && (
        <>
          {locked && <p className="px-pad-x-lg text-small text-fg-muted">{t.past.locked}</p>}
          <List>
            {list.lessons.map((lesson) => {
              const { title, meta } = name(lesson, courseTitle);
              return (
                <ListRow
                  key={lesson.lessonId}
                  icon="presentation"
                  title={title}
                  meta={meta}
                  onSelect={locked ? undefined : () => onOpen(lesson)}
                />
              );
            })}
          </List>
          {list.more && (
            <Button variant="ghost" className="self-center" onClick={onMore}>
              {t.past.more}
            </Button>
          )}
        </>
      )}
      {list.state === 'ready' && list.lessons.length === 0 && (
        <p className="px-pad-x-lg pb-pad text-fg-muted">{t.past.empty}</p>
      )}
      {list.state === 'failed' && (
        <div role="alert" className="flex flex-wrap items-center gap-gap px-pad-x-lg pb-pad">
          <p className="mr-auto">{t.past.listFailed}</p>
          <Button size="sm" onClick={onRetry}>
            {t.chat.retry}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Beside the name of the board: this is not a lesson. */
export function PastBoardMark({ day }: { day: string | null }) {
  const { t } = useLanguage();
  return (
    <span className="shrink-0 rounded-full bg-glass px-pad-x py-pad-xs text-small text-fg">
      {t.past.mark}
      {day !== null && <span className="max-wide:hidden"> · {day}</span>}
    </span>
  );
}

/** In place of a board that is not open. Nothing is written to its file from here. */
export function BoardProblem({
  kind,
  hasPrevious,
  onPrevious,
  onRetry,
  onBack,
}: {
  kind: BoardProblemKind;
  hasPrevious: boolean;
  onPrevious: () => void;
  onRetry: () => void;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const words = t.past.problem;
  if (kind === 'opening') {
    return (
      <p role="status" className="absolute inset-0 grid place-items-center bg-board text-fg-muted">
        {words.opening}
      </p>
    );
  }
  const text = {
    damaged: hasPrevious ? words.damagedPrevious : words.damaged,
    too_large: hasPrevious ? words.tooLargePrevious : words.tooLarge,
    read_failed: words.readFailed,
    unknown_lesson: words.unknown,
  }[kind];
  const retry = kind === 'read_failed';
  return (
    <div className="absolute inset-0 flex overflow-y-auto bg-board p-pad-x-lg">
      <div
        role="alert"
        {...{ [CHROME_ATTRIBUTE]: '' }}
        className="m-auto flex max-w-dialog flex-col items-center gap-pad-x text-center"
      >
        <h2 className="font-title text-heading text-balance text-fg">{text.title}</h2>
        <p className="text-chat text-balance text-fg-muted">{text.body}</p>
        <div className="mt-pad flex flex-wrap justify-center gap-gap">
          <Button onClick={onBack}>{words.back}</Button>
          {hasPrevious && (
            <Button variant={retry ? 'subtle' : 'primary'} onClick={onPrevious}>
              {words.openPrevious}
            </Button>
          )}
          {retry && (
            <Button variant="primary" onClick={onRetry}>
              {words.again}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Under the board, so that the sheet does not move under the pen when the line appears. */
export function SaveTroubleLine({
  trouble,
  inLesson,
  onRetry,
}: {
  trouble: SaveTrouble;
  /** The board of a running lesson cannot be closed and opened again. */
  inLesson: boolean;
  onRetry: () => void;
}) {
  const { t } = useLanguage();
  return (
    <div role="alert" {...{ [CHROME_ATTRIBUTE]: '' }} className="flex-none">
      {trouble !== null && (
        <div className="flex items-center gap-pad-x bg-warn-soft px-pad-x-lg py-pad text-small text-fg">
          <Icon name="triangle-alert" className="text-warn" />
          <p className="min-w-0 flex-1">
            {t.past.save[trouble === 'refused' && inLesson ? 'refusedInLesson' : trouble]}
          </p>
          {trouble === 'write_failed' && (
            <Button size="sm" onClick={onRetry}>
              {t.chat.retry}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** At the place of the save troubles, once a check was asked for on a past board. */
export function NoCheckLine({ shown }: { shown: boolean }) {
  const { t } = useLanguage();
  return (
    <div role="status" className="flex-none">
      {shown && (
        <p className="flex items-center gap-pad-x bg-leaf px-pad-x-lg py-pad text-small text-leaf-fg">
          <Icon name="info" />
          {t.past.noCheck}
        </p>
      )}
    </div>
  );
}

/** Asked only when what was drawn would be lost. */
export function UnsavedDialog({
  open,
  onStay,
  onLeave,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Dialog
      open={open}
      onClose={onStay}
      title={t.past.unsaved.title}
      footer={
        <>
          <Button variant="danger" onClick={onLeave}>
            {t.past.unsaved.leave}
          </Button>
          <Button variant="primary" onClick={onStay}>
            {t.past.unsaved.stay}
          </Button>
        </>
      }
    >
      <p>{t.past.unsaved.body}</p>
    </Dialog>
  );
}
