// @vitest-environment jsdom
import {
  DEFAULT_APP_CONFIG,
  type IpcInvokeChannelName,
  type RedactedAppConfig,
} from '@tutor/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { LessonStore } from '../lesson/lesson-store';
import type { TutorApi } from '../theme/bridge';
import { ThemeProvider } from '../theme/use-theme';
import { AppShell, type AppShellProps } from './app-shell';
import { ConnectionStore } from './connection-store';
import { NARROW_QUERY, isChatHotkey } from './use-chat-open';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const COURSES = [
  { id: 'c1', title: 'Перший курс', manualDeadlines: [] },
  { id: 'c2', title: 'Другий курс', manualDeadlines: [] },
];

function createApi(courses: RedactedAppConfig['courses'] = COURSES, startError?: string) {
  const calls: { channel: string; request: unknown }[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const api = {
    on: (channel: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(listener));
      return () => set.delete(listener);
    },
    invoke: (channel: IpcInvokeChannelName, request: unknown) => {
      calls.push({ channel, request });
      if (channel === 'config:get') {
        return Promise.resolve({
          ...DEFAULT_APP_CONFIG,
          courses,
          providers: {},
          dataSources: { hasFredApiKey: false },
        });
      }
      if (channel === 'lesson:start') {
        if (startError !== undefined) return Promise.reject(new Error(startError));
        return Promise.resolve({ lessonId: 'l1', sessionId: 's1' });
      }
      return Promise.resolve({});
    },
  } as unknown as TutorApi;
  const push = (channel: string, payload: unknown) =>
    act(() => {
      listeners.get(channel)?.forEach((listener) => listener(payload));
    });
  return { api, calls, push };
}

const boardMounts = vi.fn();
/** Stands for the board: local state that a remount would lose, and a `document` key listener. */
function FakeBoard({ onKey }: { onKey: (key: string) => void }) {
  const [strokes, setStrokes] = useState(0);
  useEffect(() => {
    boardMounts();
    const listener = (event: KeyboardEvent) => onKey(event.key);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [onKey]);
  return (
    <button type="button" onClick={() => setStrokes((n) => n + 1)}>
      Штрихів: {strokes}
    </button>
  );
}

async function setup(
  options: {
    courses?: RedactedAppConfig['courses'];
    props?: Partial<AppShellProps>;
    startError?: string;
  } = {},
) {
  const fake = createApi(options.courses, options.startError);
  const chatStore = new ChatStore(fake.api);
  const connectionStore = new ConnectionStore(fake.api);
  const lessonStore = new LessonStore(fake.api, {
    onStartFailed: (code) => {
      if (code === 'session_failed') connectionStore.startFailed();
    },
    onSession: (id) => {
      connectionStore.sessionOpened();
      chatStore.setSessionId(id);
    },
  });
  lessonStore.connect();
  connectionStore.connect();
  const boardKey = vi.fn();
  render(
    <ThemeProvider api={fake.api}>
      <AppShell
        lessonStore={lessonStore}
        connectionStore={connectionStore}
        lessonControls={<LessonToolbar store={lessonStore} />}
        board={<FakeBoard onKey={boardKey} />}
        chat={(reason) => <ChatPanel api={fake.api} store={chatStore} inactiveReason={reason} />}
        {...options.props}
      />
    </ThemeProvider>,
  );
  await waitFor(() => expect(lessonStore.getState().coursesLoaded).toBe(true));
  await act(async () => {});
  return { ...fake, lessonStore, boardKey, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name });
const chatArea = () => screen.getByTestId('chat-area');
const boardArea = () => screen.getByTestId('board-area');
const crumbs = () => within(screen.getByRole('navigation', { name: 'Шлях' }));

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button('Я'));
  await user.click(screen.getByRole('menuitem', { name: 'Налаштування' }));
}

describe('AppShell', () => {
  it('a running lesson survives every screen: board, chat, draft, no extra requests', async () => {
    boardMounts.mockClear();
    const { user, calls, push } = await setup();
    await user.click(button('Почати урок'));
    await user.click(button('Штрихів: 0'));
    push('agent:event', { sessionId: 's1', event: { type: 'text_delta', text: 'Вітаю' } });
    await user.type(screen.getByRole('textbox', { name: 'Повідомлення' }), 'чернетка');
    const requests = calls.length;

    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    expect(screen.getByRole('heading', { name: 'Мої курси' })).toBe(document.activeElement);
    expect(boardArea().hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Стоп' })).toBeNull();

    await user.click(button('Другий курс'));
    expect(screen.getByRole('heading', { name: 'Другий курс' })).toBe(document.activeElement);
    expect(crumbs().getByText('Другий курс').getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Зараз триває урок іншого курсу.')).toBeTruthy();

    await openSettings(user);
    expect(screen.getByRole('heading', { name: 'Налаштування' })).toBe(document.activeElement);
    expect(screen.getByTestId('app-shell').firstElementChild!.hasAttribute('inert')).toBe(true);
    await user.click(button('← Головна'));
    await user.click(button('Продовжити'));

    expect(boardArea().hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(boardArea());
    expect(button('Штрихів: 1')).toBeTruthy();
    expect(boardMounts).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('log').textContent).toContain('Вітаю');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' }).value).toBe(
      'чернетка',
    );
    expect(button('Стоп').hasAttribute('disabled')).toBe(false);
    // Navigation asks main for nothing: no lesson, prompt or check request.
    expect(calls).toHaveLength(requests);
  });

  it('starting from a course page starts that course and shows the board', async () => {
    const { user, calls } = await setup();
    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    await user.click(button('Другий курс'));
    await user.click(button('Почати урок'));
    expect(calls.filter((c) => c.channel === 'lesson:start').map((c) => c.request)).toEqual([
      { courseId: 'c2' },
    ]);
    expect(boardArea().hasAttribute('inert')).toBe(false);
    expect(crumbs().getByRole('button', { name: 'Другий курс' })).toBeTruthy();
  });

  it('the board can be reopened without starting a lesson; no courses, no start', async () => {
    const { user, calls } = await setup({ courses: [] });
    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    expect(screen.getByText('Курсів ще немає.')).toBeTruthy();
    expect(button('Почати урок').hasAttribute('disabled')).toBe(true);
    await user.click(button('Відкрити дошку'));
    expect(boardArea().hasAttribute('inert')).toBe(false);
    expect(calls.some((c) => c.channel === 'lesson:start')).toBe(false);
  });

  it('keys and the clipboard reach the board only on the lesson screen', async () => {
    const { user, boardKey } = await setup();
    const paste = vi.fn();
    document.addEventListener('paste', paste);

    fireEvent.keyDown(document.body, { key: 'r' });
    expect(boardKey).toHaveBeenCalledTimes(1);
    // Space and Enter on a shell control belong to the control.
    fireEvent.keyDown(button('Тема'), { key: ' ' });
    expect(boardKey).toHaveBeenCalledTimes(1);

    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    boardKey.mockClear();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Повідомлення' }), { key: 'r' });
    fireEvent.paste(document.body);
    expect(boardKey).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
    document.removeEventListener('paste', paste);
  });

  it('the «Я» menu: keyboard, focus return, only what is known about connections', async () => {
    const { user, push, boardKey } = await setup();
    const me = button('Я');
    me.focus();
    await user.keyboard('{Enter}');
    const menu = screen.getByRole('menu', { name: 'Я' });
    expect(me.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Antigravity')).toBeTruthy();
    expect(screen.queryByText(/підключено|Moodle/)).toBeNull();
    expect(screen.queryByTestId('attention-mark')).toBeNull();
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Налаштування']);
    boardKey.mockClear();
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(me);
    expect(boardKey).not.toHaveBeenCalled();

    push('app:event', { type: 'moodle_relogin_required' });
    push('agent:event', { sessionId: 's1', event: { type: 'auth_required' } });
    expect(screen.getByTestId('attention-mark')).toBeTruthy();
    await user.click(me);
    expect(screen.getByText('Antigravity · потрібен вхід')).toBeTruthy();
    expect(screen.getByText('Moodle · потрібен вхід')).toBeTruthy();
    await user.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a started lesson shows the provider as connected', async () => {
    const { user } = await setup();
    await user.click(button('Почати урок'));
    await user.click(button('Я'));
    expect(screen.getByText('Antigravity · підключено')).toBeTruthy();
  });

  it('the «тема» menu checks and focuses the current mode and saves a choice', async () => {
    const { user, calls } = await setup();
    const trigger = button('Тема');
    await user.click(trigger);
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard('{End}{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(calls.at(-1)).toEqual({
      channel: 'config:update',
      request: { patch: { theme: 'dark' } },
    });
  });

  it('hides the experience scale and the course trail until there is data', async () => {
    await setup();
    expect(screen.queryByTestId('progress-slot')).toBeNull();
    expect(screen.queryByTestId('trail-slot')).toBeNull();
    cleanup();
    await setup({ props: { progress: 'шкала', trail: 'стежка' } });
    expect(screen.getByTestId('progress-slot').textContent).toBe('шкала');
    expect(screen.getByTestId('trail-slot').textContent).toBe('стежка');
  });

  it('the chat folds to a strip and keeps its draft; Ctrl+\\ toggles it', async () => {
    const { user } = await setup();
    await user.click(button('Почати урок'));
    await user.type(screen.getByRole('textbox', { name: 'Повідомлення' }), 'чернетка');
    await user.click(button('Сховати чат'));
    expect(chatArea().dataset['open']).toBe('false');
    expect(chatArea().hasAttribute('inert')).toBe(true);
    await user.click(button('Показати чат'));
    expect(chatArea().dataset['open']).toBe('true');
    await user.keyboard('{Control>}\\{/Control}');
    expect(chatArea().dataset['open']).toBe('false');
    fireEvent.keyDown(window, { key: '\\', metaKey: true });
    expect(chatArea().dataset['open']).toBe('true');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' }).value).toBe(
      'чернетка',
    );
  });

  it('a window narrower than 1100 folds the chat; a wide one brings it back', async () => {
    let change: ((event: { matches: boolean }) => void) | undefined;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => {
        if (query === NARROW_QUERY) change = listener;
      },
      removeEventListener: () => {},
    }));
    await setup();
    act(() => change!({ matches: true }));
    expect(chatArea().dataset['open']).toBe('false');
    act(() => change!({ matches: false }));
    expect(chatArea().dataset['open']).toBe('true');
  });

  it('folding and unfolding from the keyboard moves the focus to the paired button', async () => {
    const { user } = await setup();
    button('Сховати чат').focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(button('Показати чат'));
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(button('Сховати чат'));
    // By the hotkey from inside the chat too.
    screen.getByRole('log').focus();
    await user.keyboard('{Control>}\\{/Control}');
    expect(document.activeElement).toBe(button('Показати чат'));
  });

  it('without a lesson for this screen the chat is off, says why and keeps the draft', async () => {
    const { user, calls } = await setup();
    const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' });
    expect(input().disabled).toBe(true);
    const reason = document.getElementById(input().getAttribute('aria-describedby')!);
    expect(reason?.textContent).toBe('Писати тютору можна лише під час уроку.');

    await user.click(button('Почати урок'));
    expect(input().disabled).toBe(false);
    await user.type(input(), 'чернетка');
    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    await user.click(button('Другий курс'));
    expect(input().disabled).toBe(true);
    expect(screen.getByText(/Триває урок іншого курсу/)).toBeTruthy();
    fireEvent.submit(input().closest('form')!);
    expect(input().value).toBe('чернетка');
    expect(calls.some((c) => c.channel === 'agent:prompt')).toBe(false);
  });

  it('«Відкрити дошку» of a course page selects that course while no lesson runs', async () => {
    const { user, lessonStore } = await setup();
    await user.click(crumbs().getByRole('button', { name: 'Tutor AI' }));
    await user.click(button('Другий курс'));
    await user.click(button('Відкрити дошку'));
    expect(lessonStore.getState().selectedCourseId).toBe('c2');
    expect(crumbs().getByRole('button', { name: 'Другий курс' })).toBeTruthy();
  });

  it('a lesson that could not open a session is shown in «Я», nothing is retried', async () => {
    const { user, calls } = await setup({ startError: 'Error: [session_failed] no session' });
    await user.click(button('Почати урок'));
    expect(screen.getByTestId('attention-mark')).toBeTruthy();
    await user.click(button('Я'));
    expect(screen.getByText('Antigravity · сесія не запустилась')).toBeTruthy();
    expect(calls.filter((c) => c.channel === 'lesson:start')).toHaveLength(1);
  });

  it('a long course title is cut, not lost: full text and tooltip', async () => {
    const title = 'Мікроекономіка та теорія галузевих ринків для другого року навчання';
    const { user } = await setup({
      courses: [{ id: 'c1', title, manualDeadlines: [] }, COURSES[1]!],
    });
    const crumb = crumbs().getByRole('button', { name: title });
    expect(crumb.getAttribute('title')).toBe(title);
    expect(screen.getByRole('combobox', { name: 'Курс' }).getAttribute('title')).toBe(title);
    await user.click(crumb);
    expect(crumbs().getByText(title).getAttribute('title')).toBe(title);
  });

  it('isChatHotkey', () => {
    const base = { key: '\\', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(isChatHotkey({ ...base, ctrlKey: true })).toBe(true);
    expect(isChatHotkey({ ...base, metaKey: true })).toBe(true);
    expect(isChatHotkey(base)).toBe(false);
    expect(isChatHotkey({ ...base, ctrlKey: true, altKey: true })).toBe(false);
  });
});
