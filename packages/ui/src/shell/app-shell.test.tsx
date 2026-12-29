// @vitest-environment jsdom
import {
  DEFAULT_APP_CONFIG,
  LESSON_NOW,
  NEXT_REFUSALS,
  type LessonNextResponse,
  type LessonViewState,
  parseIpcRequest,
  type IpcInvokeChannelName,
  type RedactedAppConfig,
} from '@tutor/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { MESSAGES } from '../i18n/messages';
import { LanguageProvider } from '../i18n/use-language';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { LessonStore } from '../lesson/lesson-store';
import type { TutorApi } from '../theme/bridge';
import { CLOUD_STEP_MS } from '../pixel/art';
import { ThemeProvider } from '../theme/use-theme';
import { AppShell, type AppShellProps } from './app-shell';
import { ConnectionStore } from './connection-store';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const COURSES = [
  { id: 'c1', title: 'Перший курс', manualDeadlines: [] },
  { id: 'c2', title: 'Другий курс', manualDeadlines: [] },
];

function createApi(
  courses: RedactedAppConfig['courses'] = COURSES,
  startError?: string | Promise<never>,
  config: Partial<RedactedAppConfig> = {},
) {
  const next = vi.fn<() => Promise<LessonNextResponse>>().mockResolvedValue({ moved: true });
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
      if (channel === 'lesson:next') return next();
      if (channel === 'config:get') {
        return Promise.resolve({
          ...DEFAULT_APP_CONFIG,
          courses,
          providers: {},
          dataSources: { hasFredApiKey: false },
          ...config,
        });
      }
      if (channel === 'lesson:start') {
        if (startError instanceof Promise) return startError;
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
  return { api, calls, push, next };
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
    language?: 'uk' | 'en';
    courses?: RedactedAppConfig['courses'];
    props?: Partial<AppShellProps>;
    /** A promise fails when the test wants it to. */
    startError?: string | Promise<never>;
    config?: Partial<RedactedAppConfig>;
  } = {},
) {
  const fake = createApi(options.courses, options.startError, options.config);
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
    <LanguageProvider initialLanguage={options.language ?? 'uk'}>
      <ThemeProvider api={fake.api}>
        <AppShell
          lessonStore={lessonStore}
          connectionStore={connectionStore}
          lessonControls={<LessonToolbar store={lessonStore} />}
          board={<FakeBoard onKey={boardKey} />}
          chat={(slot) => <ChatPanel api={fake.api} store={chatStore} {...slot} />}
          {...options.props}
        />
      </ThemeProvider>
    </LanguageProvider>,
  );
  await waitFor(() => expect(lessonStore.getState().coursesLoaded).toBe(true));
  await act(async () => {});
  return { ...fake, lessonStore, chatStore, boardKey, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name });
const chatArea = () => screen.getByTestId('chat-area');
const boardArea = () => screen.getByTestId('board-area');
const crumbs = () => within(screen.getByRole('navigation', { name: 'Шлях' }));

/** From the lesson by way of its course, as the student goes. */
async function goHome(user: ReturnType<typeof userEvent.setup>) {
  if (screen.queryByTestId('home-screen') !== null) return;
  if (screen.queryByTestId('course-screen') === null) {
    await user.click(crumbs().getByRole('button'));
  }
  if (screen.queryByTestId('home-screen') === null) await user.click(button('Мої курси'));
}

/** From the home screen, without a lesson. */
const toBoard = (user: ReturnType<typeof userEvent.setup>) => user.click(button('Відкрити дошку'));

function resize(width: number, height: number) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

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

    await goHome(user);
    expect(screen.getByRole('heading', { name: 'Мої курси' })).toBe(document.activeElement);
    expect(boardArea().hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Стоп' })).toBeNull();

    await user.click(button('Другий курс'));
    expect(screen.getByRole('heading', { name: 'Другий курс' })).toBe(document.activeElement);
    expect(screen.getByText('Зараз триває урок іншого курсу.')).toBeTruthy();

    await openSettings(user);
    expect(screen.getByRole('heading', { name: 'Налаштування' })).toBe(document.activeElement);
    expect(screen.getByTestId('workspace').hasAttribute('inert')).toBe(true);
    await user.click(button('Головна'));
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
    await goHome(user);
    await user.click(button('Другий курс'));
    await user.click(button('Почати урок'));
    expect(calls.filter((c) => c.channel === 'lesson:start').map((c) => c.request)).toEqual([
      { courseId: 'c2' },
    ]);
    expect(boardArea().hasAttribute('inert')).toBe(false);
    expect(crumbs().getByRole('button', { name: 'Другий курс' })).toBeTruthy();
  });

  describe('the topic of a lesson', () => {
    const starts = (calls: { channel: string; request: unknown }[]) =>
      calls.filter((c) => c.channel === 'lesson:start').map((c) => c.request);
    const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Про що урок?' });

    it('starts with Enter; then the field is empty for the next lesson', async () => {
      const { user, calls } = await setup();
      await goHome(user);
      await user.type(field(), '  Хто платить податок {Enter}');
      expect(starts(calls)).toEqual([{ courseId: 'c1', title: 'Хто платить податок' }]);
      expect(boardArea().hasAttribute('inert')).toBe(false);
      await user.click(button('Стоп'));
      await goHome(user);
      expect(field().value).toBe('');
    });

    it.each(['', '   '])('may be left out: "%s"', async (text) => {
      const { user, calls } = await setup();
      await goHome(user);
      field().focus();
      await user.keyboard(`${text}{Enter}`);
      expect(starts(calls)).toEqual([{ courseId: 'c1' }]);
    });

    it('a failed start leads back to the field with the topic; the next word hides the note', async () => {
      const { user } = await setup({ startError: 'Error: [session_failed] no session' });
      await goHome(user);
      await user.click(button('Другий курс'));
      await user.type(field(), 'Облігації{Enter}');
      expect(screen.getByRole('heading', { name: 'Другий курс' })).toBeTruthy();
      expect(field().value).toBe('Облігації');
      expect(document.activeElement).toBe(field());
      const note = screen.getByText('Не вдалося почати урок. Тема лишилась у полі.');
      expect(note.getAttribute('role')).toBe('alert');
      expect(field().getAttribute('aria-describedby')).toBe(note.id);
      await user.type(field(), '!');
      expect(screen.queryByText(/Не вдалося почати урок/)).toBeNull();
    });

    it('is no longer than `lesson:start` takes', async () => {
      const { user, calls } = await setup();
      await goHome(user);
      await user.click(field());
      await user.paste('я'.repeat(500));
      expect(field().value).toHaveLength(300);
      await user.keyboard('{Enter}');
      expect(starts(calls)).toEqual([{ courseId: 'c1', title: 'я'.repeat(300) }]);
      expect(parseIpcRequest('lesson:start', starts(calls)[0]).ok).toBe(true);
    });

    it('a start that fails late does not take back a student who has left the board', async () => {
      let fail = (_: Error) => {};
      const startError = new Promise<never>((_, reject) => (fail = reject));
      const { user } = await setup({ startError });
      await goHome(user);
      await user.type(field(), 'Попит{Enter}');
      await user.click(button('Я'));
      await user.click(screen.getByRole('menuitem', { name: 'Налаштування' }));
      await act(() => {
        fail(new Error('Error: [session_failed] no session'));
        return Promise.resolve();
      });
      expect(screen.getByTestId('settings-screen')).toBeTruthy();
      await user.click(button('Головна'));
      expect(field().value).toBe('Попит');
    });

    it('without a topic the note does not speak of one', async () => {
      const { user } = await setup({ startError: 'Error: [session_failed] no session' });
      await goHome(user);
      await user.click(button('Почати урок'));
      expect(screen.getByText('Не вдалося почати урок.')).toBeTruthy();
    });

    it('every course keeps its own; the button of the board uses it too', async () => {
      const { user, calls } = await setup();
      await goHome(user);
      await user.type(field(), 'Попит');
      await user.click(button('Другий курс'));
      expect(field().value).toBe('');
      await user.click(button('Мої курси'));
      expect(field().value).toBe('Попит');
      await user.click(button('Відкрити дошку'));
      await user.click(button('Почати урок'));
      expect(starts(calls)).toEqual([{ courseId: 'c1', title: 'Попит' }]);
    });

    it('a failed start from the board stays on the board', async () => {
      const { user } = await setup({ startError: 'Error: [session_failed] no session' });
      await toBoard(user);
      await user.click(button('Почати урок'));
      expect(screen.queryByTestId('home-screen')).toBeNull();
      expect(boardArea().hasAttribute('inert')).toBe(false);
    });
  });

  it('the board can be reopened without starting a lesson; no courses, no start', async () => {
    const { user, calls } = await setup({ courses: [] });
    await goHome(user);
    expect(screen.getByRole('heading', { name: 'Привіт! Почнімо з першого курсу' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Почати урок' })).toBeNull();
    expect(screen.getAllByRole('img').map((i) => i.getAttribute('aria-label'))).toEqual([
      'Паросток',
    ]);
    await user.click(button('Відкрити дошку'));
    expect(boardArea().hasAttribute('inert')).toBe(false);
    expect(calls.some((c) => c.channel === 'lesson:start')).toBe(false);
  });

  it('keys and the clipboard reach the board only on the lesson screen', async () => {
    const { user, boardKey } = await setup();
    const paste = vi.fn();
    document.addEventListener('paste', paste);
    await toBoard(user);
    boardKey.mockClear();

    fireEvent.keyDown(document.body, { key: 'r' });
    expect(boardKey).toHaveBeenCalledTimes(1);
    // Space and Enter on a shell control belong to the control.
    fireEvent.keyDown(button('Тема'), { key: ' ' });
    expect(boardKey).toHaveBeenCalledTimes(1);

    await goHome(user);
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
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(document.activeElement).toBe(items[0]);
    expect(items.at(-1)!.textContent).toBe('За часом');
    await user.keyboard('{End}{ArrowUp}{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(calls.at(-1)).toEqual({
      channel: 'config:update',
      request: { patch: { theme: 'dark', themeClock: false } },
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

  it('a narrow window opens the conversation over the board; nothing is mounted again', async () => {
    boardMounts.mockClear();
    const { user, push } = await setup();
    const conversation = () => screen.getByRole('log', { hidden: true }).parentElement!;
    const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Повідомлення' });
    await user.click(button('Почати урок'));
    await user.click(button('Штрихів: 0'));
    await user.type(input(), 'чернетка');
    resize(640, 560);
    // The composer, the pet and the board stay; the conversation waits behind its button.
    expect(conversation().hasAttribute('inert')).toBe(true);
    expect(input().value).toBe('чернетка');
    expect(screen.getByRole('img', { name: 'Слоненя' })).toBeTruthy();
    expect(boardArea().hasAttribute('inert')).toBe(false);

    push('agent:event', { sessionId: 's1', event: { type: 'text_delta', text: 'Вітаю' } });
    const toggle = button('Показати чат');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Є нові повідомлення',
    );
    await user.click(toggle);
    expect(conversation().hasAttribute('inert')).toBe(false);
    expect(button('Сховати чат').getAttribute('aria-describedby')).toBeNull();
    screen.getByRole('log').focus();
    await user.keyboard('{Control>}\\{/Control}');
    expect(conversation().hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(button('Показати чат'));

    resize(1280, 800);
    expect(conversation().hasAttribute('inert')).toBe(false);
    expect(button('Штрихів: 1')).toBeTruthy();
    expect(input().value).toBe('чернетка');
    expect(boardMounts).toHaveBeenCalledTimes(1);
  });

  it('in a narrow window a sent message opens the conversation', async () => {
    resize(640, 560);
    const { user, calls } = await setup();
    await user.click(button('Почати урок'));
    await user.type(screen.getByRole('textbox', { name: 'Повідомлення' }), 'Чому так?{Enter}');
    expect(screen.getByRole('log').textContent).toContain('Чому так?');
    expect(button('Сховати чат').getAttribute('aria-expanded')).toBe('true');
    expect(calls.filter((c) => c.channel === 'agent:prompt')).toHaveLength(1);
  });

  it('in a narrow window the closed conversation does not hide why the field is off', async () => {
    resize(640, 560);
    await setup();
    const input = screen.getByRole('textbox', { name: 'Повідомлення' });
    const reason = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(reason.textContent).toBe('Писати тютору можна лише під час уроку.');
    expect(reason.closest('[inert], [role="log"]')).toBeNull();
  });

  it('what the layer covers is out of reach; Escape and a press beside it close it', async () => {
    resize(640, 560);
    const { user, boardKey, chatStore } = await setup();
    await toBoard(user);
    const board = button('Штрихів: 0');
    board.focus();
    await user.keyboard('{Control>}\\{/Control}');
    expect(board.closest('[inert]')).toBeTruthy();
    expect(document.activeElement).toBe(button('Сховати чат'));
    boardKey.mockClear();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(boardKey).not.toHaveBeenCalled();
    // Escape of a menu is its own.
    await user.click(button('Тема'));
    await user.keyboard('{Escape}');
    expect(button('Сховати чат')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(board.closest('[inert]')).toBeNull();

    // An error of the lesson is news as well.
    act(() => chatStore.addNotice((t) => t.lesson.configFailed));
    const toggle = button('Показати чат');
    expect(toggle.getAttribute('aria-describedby')).toBeTruthy();
    await user.click(toggle);
    fireEvent.pointerDown(screen.getByTestId('stage'));
    expect(button('Показати чат').getAttribute('aria-describedby')).toBeNull();
  });

  it('the focus is not lost when the window crosses the narrow width', async () => {
    await setup();
    button('Сховати чат').focus();
    resize(640, 560);
    expect(document.activeElement).toBe(button('Показати чат'));
    resize(1280, 800);
    expect(document.activeElement).toBe(button('Сховати чат'));
    screen.getByRole('log').focus();
    resize(640, 560);
    expect(document.activeElement).toBe(button('Показати чат'));
    // What stays on the screen keeps it.
    button('Тема').focus();
    resize(1280, 800);
    expect(document.activeElement).toBe(button('Тема'));
  });

  it.each([
    ['full', true],
    ['reduced', false],
  ] as const)('with %s motion the clouds move: %s', async (motion, moves) => {
    const { user } = await setup({ config: { motion } });
    await toBoard(user);
    const timers = vi.spyOn(globalThis, 'setInterval');
    await goHome(user);
    expect(timers.mock.calls.some(([, ms]) => ms === CLOUD_STEP_MS)).toBe(moves);
    timers.mockRestore();
  });

  it('a look that could not be saved is told to the student', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { user, api } = await setup();
    const invoke = api.invoke.bind(api);
    let refuse = true;
    api.invoke = ((channel: IpcInvokeChannelName, request: never) =>
      channel === 'config:update' && refuse
        ? Promise.reject(new Error('disk'))
        : invoke(channel, request)) as TutorApi['invoke'];
    await user.click(button('Тема'));
    await user.click(screen.getByRole('menuitemradio', { name: 'Темна' }));
    const told = () => screen.queryByText(/Не вдалося зберегти вигляд/);
    await waitFor(() => expect(told()?.closest('[role="alert"]')).toBeTruthy());
    refuse = false;
    await user.click(button('Повторити'));
    await waitFor(() => expect(told()).toBeNull());
  });

  it('nine courses and more are rows with a search', async () => {
    const courses = Array.from({ length: 9 }, (_, i) => ({
      ...{ id: `c${i}`, title: `Курс ${i}`, manualDeadlines: [] },
    }));
    const { user } = await setup({ courses });
    await goHome(user);
    const list = () => screen.queryByRole('list', { name: 'Курси' });
    expect(list()!.dataset['size']).toBe('rows');
    const search = screen.getByRole('searchbox', { name: 'Знайти курс' });
    await user.type(search, 'курс 7');
    expect(within(list()!).getAllByRole('button')).toHaveLength(1);
    await user.type(search, '00');
    expect(list()).toBeNull();
    expect(screen.getByText('Немає курсу з такою назвою.').getAttribute('role')).toBe('status');
  });

  it('the backdrop and the evening sky are chosen in the settings', async () => {
    const { user, calls } = await setup();
    const landscape = () => screen.getByTestId('landscape').dataset['place'];
    expect(landscape()).toBe('meadow');
    await openSettings(user);
    await user.click(screen.getByRole('radio', { name: 'Узбережжя' }));
    expect(landscape()).toBe('coast');
    expect(calls.at(-1)!.request).toEqual({ patch: { backdrop: 'coast' } });
    await user.click(screen.getByRole('checkbox', { name: /Вечірнє небо/ }));
    expect(calls.at(-1)!.request).toEqual({ patch: { eveningSky: false } });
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
    await goHome(user);
    await user.click(button('Другий курс'));
    expect(input().disabled).toBe(true);
    expect(screen.getByText(/Триває урок іншого курсу/)).toBeTruthy();
    fireEvent.submit(input().closest('form')!);
    expect(input().value).toBe('чернетка');
    expect(calls.some((c) => c.channel === 'agent:prompt')).toBe(false);
  });

  it('«Відкрити дошку» of a course page selects that course while no lesson runs', async () => {
    const { user, lessonStore } = await setup();
    await goHome(user);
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
    await toBoard(user);
    const crumb = crumbs().getByRole('button', { name: title });
    expect(crumb.getAttribute('title')).toBe(title);
    expect(screen.getByRole('combobox', { name: 'Курс' }).getAttribute('title')).toBe(title);
    await user.click(crumb);
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
  });
});

const current: LessonViewState = {
  lessonId: 'l1',
  courseId: 'c1',
  stages: [
    { id: 'recap', title: 'Recap', status: 'done' },
    { id: 'case', title: 'Case', status: 'current' },
  ],
  step: { current: 2, total: 4 },
  task: null,
  now: 'read_step',
  controls: ['next'],
};

const waits = () => button('Далі').getAttribute('aria-disabled') === 'true';

function pendingNext() {
  let resolve!: (reply: LessonNextResponse) => void;
  const promise = new Promise<LessonNextResponse>((done) => (resolve = done));
  return {
    promise,
    reply: (response: LessonNextResponse) =>
      act(async () => {
        resolve(response);
        await promise;
      }),
  };
}

describe('lesson steps above the composer', () => {
  it('retains the first push during start, even with a late push for another lesson', async () => {
    const { user, lessonStore, push, next } = await setup();
    await toBoard(user);
    await act(async () => {
      const start = lessonStore.start();
      push('lesson:state', current);
      push('lesson:state', { ...current, lessonId: 'other', controls: [] });
      await start;
    });
    expect(button('Далі')).toBeTruthy();
    push('lesson:state', { ...current, lessonId: 'other', controls: [] });
    expect(button('Далі')).toBeTruthy();
    expect(next).not.toHaveBeenCalled();
  });

  it('follows the active snapshot, survives folding and sends just the displayed step on Enter', async () => {
    const { user, calls, push, next } = await setup();
    await user.click(button('Почати урок'));
    const absent = () => expect(screen.queryByRole('button', { name: 'Далі' })).toBeNull();
    absent();
    push('lesson:state', { ...current, lessonId: 'other' });
    absent();
    push('lesson:state', { ...current, controls: ['finish'] });
    absent();
    expect(screen.getByText('читай крок')).toBeTruthy();
    push('lesson:state', current);
    expect(chatArea().contains(button('Далі'))).toBe(true);
    expect(button('Далі').closest('form')).toBeNull();
    await user.click(button('Сховати чат'));
    expect(chatArea().contains(button('Далі'))).toBe(false);
    resize(600, 420);
    const pending = pendingNext();
    next.mockReturnValueOnce(pending.promise);
    button('Далі').focus();
    await user.keyboard('{Enter}');
    fireEvent.click(button('Далі'));
    expect(next).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toEqual({
      channel: 'lesson:next',
      request: { lessonId: 'l1', stageId: 'case', step: 2 },
    });
    await pending.reply({ moved: true });
    // Accepted, but the next snapshot is not here: one more press is still the same «Next».
    expect(waits()).toBe(true);
    expect(document.activeElement).toBe(button('Далі'));
    await user.keyboard('{Enter}');
    expect(next).toHaveBeenCalledTimes(1);
    push('lesson:state', { ...current, step: null, now: 'read_solution' });
    expect(waits()).toBe(false);
    button('Далі').focus();
    await user.keyboard(' ');
    expect(calls.at(-1)).toEqual({
      channel: 'lesson:next',
      request: { lessonId: 'l1', stageId: 'case', step: null },
    });
    expect(next).toHaveBeenCalledTimes(2);
    push('lesson:state', { ...current, controls: undefined, now: undefined });
    absent();
    expect(screen.queryByText('Зараз:')).toBeNull();
  });

  it.each(['uk', 'en'] as const)(
    'explains every phase and refusal in %s and allows retry',
    async (language) => {
      const { user, push, next } = await setup({ language });
      const t = MESSAGES[language].lesson;
      await user.click(button(t.start));
      for (const now of LESSON_NOW) {
        push('lesson:state', { ...current, now });
        expect(screen.getByText(t.phases[now])).toBeTruthy();
      }
      push('lesson:state', { ...current, pause: 'connection_lost', controls: [] });
      expect(screen.getByText(t.paused)).toBeTruthy();
      expect(screen.queryByText(t.phases.read_step)).toBeNull();
      push('lesson:state', current);
      for (const reason of NEXT_REFUSALS) {
        next.mockResolvedValueOnce({ moved: false, reason });
        await user.click(button(t.next));
        expect(within(chatArea()).getByRole('alert').textContent).toBe(t.nextError[reason]);
      }
      next.mockRejectedValueOnce(new Error('private detail'));
      await user.click(button(t.next));
      expect(within(chatArea()).getByRole('alert').textContent).toBe(t.nextError.failed);
      push('lesson:state', { ...current, controls: [] });
      expect(within(chatArea()).queryByRole('alert')).toBeNull();
    },
  );

  it('ignores a late reply after a new snapshot or stop', async () => {
    const { user, push, next } = await setup();
    await user.click(button('Почати урок'));
    const pending = pendingNext();
    next.mockReturnValueOnce(pending.promise);
    push('lesson:state', current);
    await user.click(button('Далі'));
    push('lesson:state', { ...current, step: { current: 3, total: 4 } });
    await pending.reply({ moved: false, reason: 'tutor_busy' });
    expect(within(chatArea()).queryByRole('alert')).toBeNull();
    expect(waits()).toBe(false);
    await user.click(button('Стоп'));
    push('lesson:state', current);
    await user.click(button('Почати урок'));
    expect(screen.queryByRole('button', { name: 'Далі' })).toBeNull();
  });

  it('keeps the focus while the tutor works and gives it back to the button', async () => {
    const { user, push } = await setup();
    await user.click(button('Почати урок'));
    push('lesson:state', current);
    button('Далі').focus();
    await user.keyboard('{Enter}');
    push('lesson:state', { ...current, now: 'tutor_works', controls: [] });
    expect(document.activeElement).toBe(screen.getByTestId('step-bar'));
    push('lesson:state', { ...current, step: { current: 3, total: 4 } });
    expect(document.activeElement).toBe(button('Далі'));
    // Whoever writes in the chat is left alone.
    const field = screen.getByRole('textbox', { name: 'Повідомлення' });
    field.focus();
    push('lesson:state', { ...current, controls: [] });
    push('lesson:state', current);
    expect(document.activeElement).toBe(field);
  });

  it('says a refusal although a snapshot of the same step came before it', async () => {
    const { user, push, next } = await setup();
    await user.click(button('Почати урок'));
    push('lesson:state', { ...current, minutesLeft: 20 });
    expect(screen.getByText('ще ≈ 20 хв')).toBeTruthy();
    const pending = pendingNext();
    next.mockReturnValueOnce(pending.promise);
    await user.click(button('Далі'));
    push('lesson:state', { ...current, minutesLeft: 19 });
    expect(waits()).toBe(true);
    await pending.reply({ moved: false, reason: 'tutor_busy' });
    expect(within(chatArea()).getByRole('alert').textContent).toMatch(/^Тютор ще пояснює/);
    push('lesson:state', current);
    expect(within(chatArea()).queryByRole('alert')).toBeNull();
  });
});
