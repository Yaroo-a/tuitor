// @vitest-environment jsdom
import { DEFAULT_APP_CONFIG, type HotkeysConfig } from '@tutor/contracts';
import type { BoardHandle } from '@tutor/board';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { LessonStore } from '../lesson/lesson-store';
import type { TutorApi } from '../theme/bridge';
import { ThemeProvider } from '../theme/use-theme';
import { AppShell } from './app-shell';
import { ConnectionStore } from './connection-store';
import { hotkeyLabel, typingIn } from './hotkeys';

/** Excalidraw listens on `document`. */
const excalidraw = vi.fn<(key: string) => void>();
const onDocument = (event: KeyboardEvent) => excalidraw(event.key);

afterEach(() => {
  cleanup();
  document.removeEventListener('keydown', onDocument);
  excalidraw.mockClear();
  vi.unstubAllGlobals();
});

async function setup(hotkeys: Partial<HotkeysConfig> = {}, courses = 1) {
  const api = {
    on: () => () => undefined,
    invoke: () =>
      Promise.resolve({
        ...DEFAULT_APP_CONFIG,
        hotkeys: { ...DEFAULT_APP_CONFIG.hotkeys, ...hotkeys },
        courses: [{ id: 'c1', title: 'Курс', manualDeadlines: [] }].slice(0, courses),
        providers: {},
        dataSources: { hasFredApiKey: false },
      }),
  } as unknown as TutorApi;
  const chatStore = new ChatStore(api);
  const connectionStore = new ConnectionStore(api);
  const lessonStore = new LessonStore(api);
  const submitCheck = vi.fn(() => false);
  lessonStore.connect();
  render(
    <ThemeProvider api={api}>
      <AppShell
        lessonStore={lessonStore}
        connectionStore={connectionStore}
        lessonControls={null}
        board={
          <>
            <canvas tabIndex={0} data-testid="canvas" />
            <input aria-label="Число" />
            <textarea aria-label="Текст на дошці" />
          </>
        }
        chat={(slot) => <ChatPanel api={api} store={chatStore} {...slot} />}
      />
    </ThemeProvider>,
  );
  await waitFor(() => expect(lessonStore.getState().coursesLoaded).toBe(true));
  // As in the app: the board is ready later than the shell and nothing is rendered for it.
  lessonStore.setBoard({ submitCheck } as unknown as BoardHandle);
  // The app starts on the home screen.
  if (courses > 0) act(() => void fireEvent.click(screen.getByTestId('open-board')));
  document.addEventListener('keydown', onDocument);
  /** `false`: the key was taken. */
  const press = (init: KeyboardEventInit, target: Element = screen.getByTestId('canvas')) => {
    let passed = true;
    act(() => void (passed = fireEvent.keyDown(target, { ctrlKey: true, ...init })));
    return passed;
  };
  const chatOpen = () => screen.getByTestId('chat-area').dataset.open === 'true';
  return { press, chatOpen, submitCheck, lessonStore };
}

const ENTER = { key: 'Enter', code: 'Enter' };
/** The same key on the American and on the Ukrainian layout. */
const BACKSLASH = [
  { key: '\\', code: 'Backslash' },
  { key: 'ґ', code: 'Backslash' },
];

describe('hotkeys of the config', () => {
  it.each(BACKSLASH)('folding the chat, once a press, on any layout: $key', async (key) => {
    const { press, chatOpen } = await setup();
    expect(press(key)).toBe(false);
    expect(chatOpen()).toBe(false);
    for (let i = 0; i < 3; i++) expect(press({ ...key, repeat: true })).toBe(false);
    expect(chatOpen()).toBe(false);
    press(key);
    expect(chatOpen()).toBe(true);
    expect(excalidraw).not.toHaveBeenCalled();
  });

  it('check, once a press; a refusal keeps the key from the board too', async () => {
    const { press, submitCheck } = await setup();
    expect(press(ENTER)).toBe(false);
    expect(press({ ...ENTER, repeat: true })).toBe(false);
    expect(submitCheck).toHaveBeenCalledOnce();
    expect(excalidraw).not.toHaveBeenCalled();
    press(ENTER, screen.getByLabelText('Число'));
    expect(submitCheck).toHaveBeenCalledTimes(2);
  });

  it('both are what the config says, also in the tooltips', async () => {
    const { press, chatOpen, submitCheck } = await setup({
      check: 'CommandOrControl+K',
      toggleChat: 'Alt+M',
    });
    expect(screen.getByRole('button', { name: 'Сховати чат' }).title).toBe('Сховати чат (Alt+M)');
    press({ key: 'л', code: 'KeyK' });
    expect(submitCheck).toHaveBeenCalledOnce();
    press({ key: 'ь', code: 'KeyM', ctrlKey: false, altKey: true });
    expect(chatOpen()).toBe(false);
    // The former ones belong to nobody now.
    expect(press(ENTER)).toBe(true);
    expect(press(BACKSLASH[0]!)).toBe(true);
    expect(submitCheck).toHaveBeenCalledOnce();
    expect(chatOpen()).toBe(false);
  });

  it('plain keys, typing and actions that do not exist yet are left alone', async () => {
    const { press, submitCheck } = await setup();
    expect(press({ ...ENTER, ctrlKey: false })).toBe(true);
    expect(press({ key: '\\', code: 'Backslash', ctrlKey: false })).toBe(true);
    expect(press(ENTER, screen.getByLabelText('Текст на дошці'))).toBe(true);
    expect(press({ ...ENTER, isComposing: true })).toBe(true);
    expect(press({ key: 'z', code: 'KeyZ' })).toBe(true);
    expect(press({ key: 'h', code: 'KeyH' })).toBe(true);
    expect(submitCheck).not.toHaveBeenCalled();
    expect(excalidraw).toHaveBeenCalledTimes(6);
  });
});

describe('an action that is not available leaves the key alone', () => {
  const toHome = () =>
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Курс' })));

  it('no check on another screen, but the chat folds there', async () => {
    const { press, chatOpen, submitCheck } = await setup();
    toHome();
    expect(press(ENTER, document.body)).toBe(true);
    expect(submitCheck).not.toHaveBeenCalled();
    expect(press(BACKSLASH[0]!, document.body)).toBe(false);
    expect(chatOpen()).toBe(false);
  });

  it('no check while the board is not ready', async () => {
    const { press, lessonStore } = await setup();
    lessonStore.setBoard(null);
    expect(press(ENTER)).toBe(true);
  });

  it('no check of a board under the conversation of a narrow window', async () => {
    vi.stubGlobal('innerWidth', 620);
    const { press, chatOpen, submitCheck } = await setup();
    press(BACKSLASH[0]!);
    expect(chatOpen()).toBe(true);
    expect(press(ENTER, screen.getByRole('log'))).toBe(true);
    press(BACKSLASH[0]!);
    press(ENTER);
    expect(submitCheck).toHaveBeenCalledOnce();
  });

  it('nothing in the settings, nor without courses, where there is no chat', async () => {
    const { press } = await setup();
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Я' })));
    act(() => void fireEvent.click(screen.getByRole('menuitem', { name: 'Налаштування' })));
    expect(press(BACKSLASH[0]!, document.body)).toBe(true);
    cleanup();
    const empty = await setup({}, 0);
    expect(empty.press(BACKSLASH[0]!, document.body)).toBe(true);
  });

  it('nothing under an open question', async () => {
    const { press, submitCheck } = await setup();
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    expect(press(ENTER)).toBe(true);
    expect(submitCheck).not.toHaveBeenCalled();
    dialog.remove();
  });
});

it('typingIn', () => {
  const at = (html: string) => {
    const box = document.createElement('div');
    box.innerHTML = html;
    return typingIn(box.querySelector('[data-at]') ?? box.firstElementChild);
  };
  expect(at('<textarea></textarea>')).toBe('text');
  expect(at('<div contenteditable="true"><b data-at></b></div>')).toBe('text');
  expect(at('<input type="number">')).toBe('line');
  expect(at('<input type="range">')).toBe('nothing');
  expect(at('<button></button>')).toBe('nothing');
  expect(typingIn(window)).toBe('nothing');
});

it('hotkeyLabel', () => {
  expect(hotkeyLabel('CommandOrControl+\\', false)).toBe('Ctrl+\\');
  expect(hotkeyLabel('CommandOrControl+\\', true)).toBe('Cmd+\\');
  expect(hotkeyLabel('alt+shift+k', false)).toBe('Alt+Shift+K');
  expect(hotkeyLabel('Control+Enter', true)).toBe('Ctrl+Enter');
  expect(hotkeyLabel('F8', false)).toBe('F8');
});
