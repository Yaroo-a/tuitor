// @vitest-environment jsdom
import { DEFAULT_APP_CONFIG, type LessonSummary } from '@tutor/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { LanguageProvider } from '../i18n/use-language';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { LessonStore } from '../lesson/lesson-store';
import type { TutorApi } from '../theme/bridge';
import { ThemeProvider } from '../theme/use-theme';
import { AppShell } from './app-shell';
import { ConnectionStore } from './connection-store';
import type { PastBoardsView } from './past-boards';

const YEAR = new Date().getFullYear();
const lesson = (id: string, extra: Partial<LessonSummary> = {}): LessonSummary => ({
  lessonId: id,
  courseId: 'c1',
  title: 'Податок на виробника',
  startedAt: new Date(YEAR, 1, 3, 14, 5).toISOString(),
  endedAt: null,
  state: 'unfinished',
  ...extra,
});

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const boardMounted = vi.fn();
const boardKey = vi.fn<(key: string) => void>();
function FakeBoard() {
  useEffect(() => {
    boardMounted();
    // As Excalidraw does: it listens on `document` and takes Space from the focused button.
    const onKey = (event: KeyboardEvent) => {
      boardKey(event.key);
      if (event.key === ' ') event.preventDefault();
    };
    const onPaste = () => boardKey('paste');
    for (const type of ['keydown', 'keyup'] as const) document.addEventListener(type, onKey);
    document.addEventListener('paste', onPaste);
    return () => {
      for (const type of ['keydown', 'keyup'] as const) document.removeEventListener(type, onKey);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
  return <button>Дошка</button>;
}

async function setup(initial: Partial<PastBoardsView> | null, language: 'uk' | 'en' = 'uk') {
  boardMounted.mockClear();
  boardKey.mockClear();
  const listeners = new Map<string, (payload: unknown) => void>();
  const started = vi.fn<(request: unknown) => Promise<unknown>>(() =>
    Promise.resolve({ lessonId: 'l9', sessionId: 's1' }),
  );
  const api = {
    on: (channel: string, listener: (payload: unknown) => void) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
    invoke: (channel: string, request: unknown) =>
      channel === 'lesson:start'
        ? started(request)
        : Promise.resolve({
            ...DEFAULT_APP_CONFIG,
            courses: [
              { id: 'c1', title: 'Мікроекономіка', manualDeadlines: [] },
              { id: 'c2', title: 'Фінанси', manualDeadlines: [] },
            ],
            providers: {},
            dataSources: { hasFredApiKey: false },
            effectiveLanguages: { app: language, tutor: language },
          }),
  } as unknown as TutorApi;
  const calls = {
    onShowCourse: vi.fn(),
    onFreeBoard: vi.fn(),
    onOpen: vi.fn(),
    onMore: vi.fn(),
    onRetryList: vi.fn(),
    onRetryOpen: vi.fn(),
    onOpenPrevious: vi.fn(),
    onClose: vi.fn(),
    onRetrySave: vi.fn(),
    onStay: vi.fn(),
    onLeave: vi.fn(),
  };
  let view: PastBoardsView | undefined = initial
    ? {
        list: null,
        open: null,
        trouble: null,
        checkAsked: false,
        unsaved: false,
        ...calls,
        ...initial,
      }
    : undefined;
  let changed = () => {};
  const set = (patch: Partial<PastBoardsView>) =>
    act(() => {
      view = { ...view!, ...patch };
      changed();
    });
  const chatStore = new ChatStore(api);
  const connectionStore = new ConnectionStore(api);
  const lessonStore = new LessonStore(api, { onSession: (id) => chatStore.setSessionId(id) });
  lessonStore.connect();
  connectionStore.connect();
  function App() {
    const past = useSyncExternalStore(
      (listener) => {
        changed = listener;
        return () => {};
      },
      () => view,
    );
    return (
      <AppShell
        lessonStore={lessonStore}
        connectionStore={connectionStore}
        lessonControls={<LessonToolbar store={lessonStore} />}
        board={<FakeBoard />}
        chat={(slot) => <ChatPanel api={api} store={chatStore} {...slot} />}
        past={past}
      />
    );
  }
  render(
    <ThemeProvider api={api}>
      <LanguageProvider api={api}>
        <App />
      </LanguageProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(lessonStore.getState().coursesLoaded).toBe(true));
  await act(async () => {});
  return { ...calls, started, set, lessonStore, chatStore, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const list = (name = 'Минулі дошки') => screen.queryByRole('region', { name });
const path = () => within(screen.getByRole('navigation', { name: 'Шлях' }));
/** By its card on the home screen or by the way back from the board. */
const toCourse = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Мікроекономіка' }));
const ready = (...lessons: LessonSummary[]) =>
  ({ courseId: 'c1', state: 'ready', lessons, more: false }) as const;

describe('the list of past boards', () => {
  it.each([
    ['no data at all', null],
    ['no list', { list: null }],
    ['the list of another course', { list: { ...ready(lesson('l1')), courseId: 'c2' } }],
  ])('is not shown: %s', async (_, view) => {
    const { user } = await setup(view);
    await toCourse(user);
    expect(screen.getByTestId('course-screen')).toBeTruthy();
    expect(list()).toBeNull();
  });

  it('a row has the topic, the day and the time; the year only when it is another one', async () => {
    const { user } = await setup({
      list: ready(
        lesson('l1'),
        lesson('l2', { title: 'Мікроекономіка' }),
        lesson('l3', { startedAt: new Date(YEAR - 1, 11, 22, 9, 0).toISOString() }),
      ),
    });
    await toCourse(user);
    const rows = within(list()!)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows[0]).toContain('Податок на виробника');
    expect(rows[0]).toContain('3 лютого, 14:05');
    expect(rows[0]).not.toContain(String(YEAR));
    // Without a topic the lesson is called by its day, not by the course.
    expect(rows[1]).toBe('Урок 3 лютого14:05');
    expect(rows[2]).toContain(String(YEAR - 1));
  });

  it('is opened from the keyboard', async () => {
    const first = lesson('l1');
    const { user, onOpen } = await setup({ list: ready(first, lesson('l2')) });
    await toCourse(user);
    within(list()!).getAllByRole('button')[0]!.focus();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(first);
  });

  it('is locked while a lesson runs, and says why', async () => {
    const { user, lessonStore } = await setup({ list: ready(lesson('l1')) });
    await act(() => lessonStore.start());
    await toCourse(user);
    expect(within(list()!).queryByRole('button')).toBeNull();
    expect(list()!.textContent).toContain('Минулу дошку можна відкрити, коли завершиш урок.');
  });

  it('shows older rows only when there are some', async () => {
    const { user, set, onMore } = await setup({ list: ready(lesson('l1')) });
    await toCourse(user);
    expect(screen.queryByRole('button', { name: 'Показати давніші' })).toBeNull();
    set({ list: { ...ready(lesson('l1')), more: true } });
    await user.click(button('Показати давніші'));
    expect(onMore).toHaveBeenCalledOnce();
  });

  it('says that it is empty or was not read', async () => {
    const { user, set, onRetryList } = await setup({ list: ready() });
    await toCourse(user);
    expect(list()!.textContent).toContain('Тут зʼявляться дошки твоїх уроків.');
    set({ list: { courseId: 'c1', state: 'failed' } });
    expect(within(list()!).getByRole('alert')).toBeTruthy();
    await user.click(within(list()!).getByRole('button', { name: 'Повторити' }));
    expect(onRetryList).toHaveBeenCalledOnce();
  });

  it('speaks English', async () => {
    const { user } = await setup({ list: ready(lesson('l1', { title: 'Мікроекономіка' })) }, 'en');
    await user.click(screen.getAllByRole('button', { name: 'Мікроекономіка' })[0]!);
    expect(list('Past boards')!.textContent).toMatch(/Lesson, .*February/);
  });
});

describe('an open past board', () => {
  const open = { lesson: lesson('l1'), problem: null };

  it('the shell goes to it and back to its course; the board is not mounted again', async () => {
    const { user, set, onClose } = await setup({ list: ready(lesson('l1')) });
    await toCourse(user);
    set({ open });
    expect(screen.queryByTestId('course-screen')).toBeNull();
    expect(path().getByText('Податок на виробника').getAttribute('aria-current')).toBe('page');
    expect(path().getByText('Минула дошка').textContent).toContain('3 лютого');
    expect(document.activeElement).toBe(screen.getByTestId('board-area'));

    // The owner saves first, so the screen waits for it.
    await toCourse(user);
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('course-screen')).toBeNull();
    set({ open: null });
    expect(screen.getByTestId('course-screen')).toBeTruthy();
    expect(boardMounted).toHaveBeenCalledOnce();
  });

  it('returns to the course of the board, not to the selected one', async () => {
    const { set } = await setup({ open: { ...open, lesson: lesson('l1', { courseId: 'c2' }) } });
    expect(path().getByRole('button', { name: 'Фінанси' })).toBeTruthy();
    set({ open: null });
    expect(screen.getByRole('heading', { name: 'Фінанси' })).toBeTruthy();
  });

  it('returns home when the course is gone', async () => {
    const { set } = await setup({ open: { ...open, lesson: lesson('l1', { courseId: 'gone' }) } });
    set({ open: null });
    expect(screen.getByTestId('home-screen')).toBeTruthy();
  });

  it('has no lesson controls and no conversation; the messages come back after it', async () => {
    const { set, chatStore, lessonStore } = await setup({});
    await act(() => lessonStore.start());
    act(() => chatStore.send('А попит?'));
    await act(() => lessonStore.stop());
    set({ open });
    expect(screen.queryByTestId('lesson-toolbar')).toBeNull();
    expect(screen.queryByText('А попит?')).toBeNull();
    expect(screen.getByText(/Це минула дошка, тютора тут немає/)).toBeTruthy();
    set({ open: null });
    expect(screen.getByText('А попит?')).toBeTruthy();
  });

  it('a conversation left open by a wide window does not cover it in a narrow one', async () => {
    const { user, set } = await setup({});
    const resize = (width: number) =>
      act(() => {
        vi.stubGlobal('innerWidth', width);
        window.dispatchEvent(new Event('resize'));
      });
    resize(620);
    await user.click(button('Показати чат'));
    resize(1100);
    set({ open });
    resize(620);
    expect(screen.getByTestId('board-area').closest('[inert]')).toBeNull();
  });

  it('in a narrow window nothing opens over it', async () => {
    vi.stubGlobal('innerWidth', 620);
    const { user } = await setup({ open });
    expect(screen.queryByRole('button', { name: 'Показати чат' })).toBeNull();
    await user.keyboard('{Control>}\\{/Control}');
    expect(screen.getByTestId('board-area').closest('[inert]')).toBeNull();
  });
});

describe('every way out of a past board closes it first', () => {
  const open = { lesson: lesson('l1'), problem: null };
  const toSettings = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button('Я'));
    await user.click(screen.getByRole('menuitem', { name: 'Налаштування' }));
  };

  it('settings only cover it; home waits until it is closed', async () => {
    const { user, set, onClose } = await setup({ open });
    await toSettings(user);
    expect(onClose).not.toHaveBeenCalled();
    // News about the same board do not take the student out of the settings.
    set({ open: { ...open, lesson: { ...open.lesson } }, trouble: 'write_failed' });
    expect(screen.getByTestId('settings-screen')).toBeTruthy();

    await user.click(button('Головна'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('home-screen')).toBeNull();
    set({ open: null });
    expect(screen.getByTestId('home-screen')).toBeTruthy();
  });

  it('after that the same row opens again and a lesson has its controls', async () => {
    const { user, set, onOpen } = await setup({ open, list: ready(open.lesson) });
    await toSettings(user);
    await user.click(button('Головна'));
    set({ open: null });
    await user.click(screen.getByRole('button', { name: 'Мікроекономіка' }));
    await user.click(within(list()!).getByRole('button'));
    expect(onOpen).toHaveBeenCalledOnce();
    set({ open });
    expect(path().getByText('Минула дошка')).toBeTruthy();
    await toCourse(user);
    set({ open: null });
    await user.click(button('Почати урок'));
    expect(screen.getByTestId('lesson-toolbar')).toBeTruthy();
    expect(button('Стоп')).toBeTruthy();
    expect(screen.queryByText('Минула дошка')).toBeNull();
  });

  it('staying forgets where the student was going', async () => {
    const { user, set, onStay } = await setup({ open });
    await toSettings(user);
    await user.click(button('Головна'));
    set({ unsaved: true });
    await user.click(screen.getByRole('button', { name: 'Лишитися' }));
    expect(onStay).toHaveBeenCalledOnce();
    set({ unsaved: false });
    set({ open: null });
    expect(screen.getByTestId('settings-screen')).toBeTruthy();
  });
});

describe('the topic of a lesson and a past board', () => {
  const open = { lesson: lesson('l1'), problem: null };
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: /Про що урок/ });

  it('the topic waits while a past board is looked at, then the lesson starts with it', async () => {
    const { user, set, started, onOpen } = await setup({ list: ready(open.lesson) });
    await toCourse(user);
    await user.type(field(), 'Монополія');
    await user.click(within(list()!).getByRole('button'));
    expect(onOpen).toHaveBeenCalledOnce();
    set({ open });
    // No field and no start over a past board.
    expect(screen.queryByRole('textbox', { name: /Про що урок/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Почати урок' })).toBeNull();
    expect(started).not.toHaveBeenCalled();

    await toCourse(user);
    set({ open: null });
    expect(field().value).toBe('Монополія');
    await user.type(field(), '{Enter}');
    expect(started).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ courseId: 'c1', title: 'Монополія' }),
    );
    expect(button('Стоп')).toBeTruthy();
    expect(screen.queryByText('Минула дошка')).toBeNull();
  });

  it('a failed start leads back to the field, and the list still opens a board', async () => {
    const { user, set, started, onOpen, onClose } = await setup({ list: ready(open.lesson) });
    started.mockRejectedValueOnce(new Error('no'));
    await toCourse(user);
    await user.type(field(), 'Монополія{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(within(list()!).getByRole('button'));
    expect(onOpen).toHaveBeenCalledOnce();
    set({ open });
    expect(path().getByText('Минула дошка')).toBeTruthy();
    // The way back is an ordinary one: to the heading, not to the field.
    await toCourse(user);
    set({ open: null });
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(field().value).toBe('Монополія');
  });
});

describe('what the owner of the board is told', () => {
  it('which course page is shown, every time', async () => {
    const { user, set, onShowCourse } = await setup({});
    expect(onShowCourse).not.toHaveBeenCalled();
    await toCourse(user);
    expect(onShowCourse.mock.calls).toEqual([['c1']]);
    set({ list: ready() });
    expect(onShowCourse).toHaveBeenCalledOnce();
    await user.click(button('Мої курси'));
    await user.click(button('Фінанси'));
    expect(onShowCourse.mock.calls).toEqual([['c1'], ['c2']]);
  });

  it('when the free board is wanted, but not in a lesson', async () => {
    const { user, lessonStore, onFreeBoard } = await setup({});
    await toCourse(user);
    await user.click(button('Відкрити дошку'));
    expect(onFreeBoard).toHaveBeenCalledTimes(1);
    await toCourse(user);
    await user.click(button('Мої курси'));
    await user.click(button('Відкрити дошку'));
    expect(onFreeBoard).toHaveBeenCalledTimes(2);
    await act(() => lessonStore.start());
    await toCourse(user);
    await user.click(button('Продовжити'));
    expect(onFreeBoard).toHaveBeenCalledTimes(2);
  });
});

describe('a check on a past board', () => {
  const open = { lesson: lesson('l1'), problem: null };
  const told = () => screen.queryByText('Перевірити відповідь можна лише під час уроку.');

  it('the chat says that there is none; asking for it says why under the board', async () => {
    const { set } = await setup({ open });
    expect(screen.getByText(/перевірити відповідь — ні/)).toBeTruthy();
    expect(told()).toBeNull();
    set({ checkAsked: true });
    expect(screen.getByTestId('board-area').contains(told())).toBe(true);
    expect(told()!.closest('[role=status]')).toBeTruthy();
    // Unsaved work is the more important news; both would cover a small board.
    set({ trouble: 'write_failed' });
    expect(told()).toBeNull();
    set({ trouble: null, checkAsked: false });
    expect(told()).toBeNull();
  });

  it('is not spoken of without a board, nor in a lesson', async () => {
    const { set, lessonStore } = await setup({
      checkAsked: true,
      open: { ...open, problem: { kind: 'damaged', hasPrevious: false } },
    });
    expect(told()).toBeNull();
    set({ open: null });
    await act(() => lessonStore.start());
    expect(told()).toBeNull();
  });
});

describe('the keyboard', () => {
  const past = lesson('l1');
  it.each(['opening', 'damaged'] as const)(
    'nothing reaches the board under «%s»: no drawing is lost',
    async (kind) => {
      const { user, set } = await setup({
        open: { lesson: past, problem: { kind, hasPrevious: false } },
      });
      await user.keyboard('{Control>}a{/Control}{Delete}');
      await user.paste('text');
      expect(boardKey).not.toHaveBeenCalled();
      set({ open: { lesson: past, problem: null } });
      await user.keyboard('{Delete}');
      expect(boardKey).toHaveBeenCalledWith('Delete');
    },
  );

  it('nor under the question about unsaved changes', async () => {
    const { user } = await setup({ open: { lesson: past, problem: null }, unsaved: true });
    await user.keyboard('{Delete}');
    await user.paste('text');
    expect(boardKey).not.toHaveBeenCalled();
  });

  it('Space presses the buttons of the explanation and «Повторити» under the board', async () => {
    const { user, set, onRetryOpen, onRetrySave } = await setup({
      open: { lesson: past, problem: { kind: 'read_failed', hasPrevious: false } },
    });
    button('Спробувати ще раз').focus();
    await user.keyboard(' ');
    expect(onRetryOpen).toHaveBeenCalledOnce();
    set({ open: { lesson: past, problem: null }, trouble: 'write_failed' });
    expect(document.activeElement).toBe(screen.getByTestId('board-area'));
    button('Повторити').focus();
    await user.keyboard(' ');
    expect(onRetrySave).toHaveBeenCalledOnce();
  });
});

describe('a board that does not open', () => {
  const open = (kind: string, hasPrevious = false) =>
    ({ lesson: lesson('l1'), problem: { kind, hasPrevious } }) as PastBoardsView['open'];

  it('opening is told quietly and the sheet cannot be drawn on', async () => {
    const { set } = await setup({ open: open('opening') });
    expect(screen.getByText('Відкриваю дошку…').getAttribute('role')).toBe('status');
    expect(screen.getByText('Дошка').closest('[inert]')).not.toBeNull();
    set({ open: { lesson: lesson('l1'), problem: null } });
    expect(screen.getByText('Дошка').closest('[inert]')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('board-area'));
  });

  it.each([
    ['damaged', false, 'Дошку не вдалося відкрити', false, false],
    ['damaged', true, 'Остання копія дошки пошкоджена', true, false],
    ['too_large', false, 'Дошка завелика, щоб її відкрити', false, false],
    ['too_large', true, 'Дошка завелика, щоб її відкрити', true, false],
    ['read_failed', false, 'Не вдалося прочитати дошку', false, true],
    ['read_failed', true, 'Не вдалося прочитати дошку', true, true],
    ['unknown_lesson', false, 'Цього уроку вже немає', false, false],
  ])('%s, previous copy: %s', async (kind, hasPrevious, title, previous, again) => {
    const { user, ...calls } = await setup({ open: open(kind, hasPrevious) });
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    const names = [
      ['Відкрити попередню копію', previous, calls.onOpenPrevious],
      ['Спробувати ще раз', again, calls.onRetryOpen],
      ['Назад до курсу', true, calls.onClose],
    ] as const;
    for (const [name, shown, called] of names) {
      expect(screen.queryByRole('button', { name }) !== null).toBe(shown);
      if (!shown) continue;
      await user.click(button(name));
      expect(called).toHaveBeenCalledOnce();
    }
  });
});

describe('saving', () => {
  it.each([
    ['write_failed', /не збережено/, true],
    ['too_large', /завелика, нові зміни/, false],
    ['refused', /не зберігаються/, false],
  ] as const)('%s is told under the board, also in a lesson', async (trouble, text, again) => {
    const { user, set, onRetrySave } = await setup({});
    const area = within(screen.getByTestId('board-area'));
    expect(area.getByRole('alert').textContent).toBe('');
    set({ trouble });
    expect(area.getByRole('alert').textContent).toMatch(text);
    const retry = area.queryByRole('button', { name: 'Повторити' });
    expect(retry !== null).toBe(again);
    if (retry) await user.click(retry);
    expect(onRetrySave).toHaveBeenCalledTimes(again ? 1 : 0);
  });

  it('`refused` offers what can be done: closing a past board, not the one of a lesson', async () => {
    const { set, lessonStore } = await setup({ trouble: 'refused' });
    await act(() => lessonStore.start());
    const line = () => within(screen.getByTestId('board-area')).getByRole('alert').textContent;
    expect(line()).toMatch(/зникне після уроку.*знімком екрана/);
    expect(line()).not.toMatch(/Закрий/);
    set({ trouble: 'write_failed' });
    expect(line()).toMatch(/Останні зміни на дошці не збережено/);
    expect(line()).not.toMatch(/знімком екрана/);
    set({ trouble: 'refused' });
    await act(() => lessonStore.stop());
    set({ open: { lesson: lesson('l1'), problem: null } });
    expect(line()).toMatch(/Закрий її й відкрий ще раз/);
  });

  it('asks before the last changes are lost; Escape stays', async () => {
    const { user, onStay, onLeave } = await setup({
      open: { lesson: lesson('l1'), problem: null },
      unsaved: true,
    });
    const dialog = screen.getByRole('dialog', { name: 'Зміни не збережено' });
    await user.click(within(dialog).getByRole('button', { name: 'Закрити без збереження' }));
    expect(onLeave).toHaveBeenCalledOnce();
    expect(onStay).not.toHaveBeenCalled();
    act(() => void dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(onStay).toHaveBeenCalledOnce();
  });
});
