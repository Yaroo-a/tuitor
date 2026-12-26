// @vitest-environment jsdom
import { DEFAULT_APP_CONFIG, redactConfigSecrets, type Language } from '@tutor/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../chat/chat-panel';
import { ChatStore } from '../chat/chat-store';
import { LessonToolbar } from '../lesson/LessonToolbar';
import { LessonStore } from '../lesson/lesson-store';
import { AppShell } from '../shell/app-shell';
import { ConnectionStore } from '../shell/connection-store';
import { MeMenu } from '../shell/header';
import type { TutorApi } from '../theme/bridge';
import { ThemeProvider } from '../theme/use-theme';
import { MESSAGES } from './messages';
import { LanguageProvider, useLanguage } from './use-language';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.lang = '';
});

/** Main with a real config: a choice is stored, absent means the language of the system. */
function fakeMain(system: string, chosen?: Language) {
  let config = {
    ...DEFAULT_APP_CONFIG,
    courses: [{ id: 'c1', title: 'Перший курс', manualDeadlines: [] }],
    ...(chosen === undefined ? {} : { appLanguage: chosen }),
  };
  const calls: string[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const api = {
    on: (channel: string, listener: (payload: unknown) => void) => {
      listeners.set(channel, listener);
      return () => undefined;
    },
    invoke: (channel: string, request: { patch?: { appLanguage?: Language | null } }) => {
      calls.push(channel);
      if (channel === 'lesson:start') {
        return Promise.resolve({ lessonId: 'l1', sessionId: 's1' });
      }
      if (channel === 'lesson:check') return Promise.reject(new Error('[no_verdict] x'));
      const language = request.patch?.appLanguage;
      if (language !== undefined) {
        const { appLanguage: _, ...rest } = config;
        config = language === null ? rest : { ...rest, appLanguage: language };
      }
      return Promise.resolve(redactConfigSecrets(config, system));
    },
  } as unknown as TutorApi;
  return {
    api,
    calls,
    push: (channel: string, payload: unknown) => listeners.get(channel)!(payload),
  };
}

function Probe() {
  const { language, t, setLanguage } = useLanguage();
  return (
    <>
      <output>
        {language} {t.lesson.start}
      </output>
      <button onClick={() => setLanguage('en')}>en</button>
      <button onClick={() => setLanguage('uk')}>uk</button>
      <button onClick={() => setLanguage(null)}>system</button>
    </>
  );
}
const shown = () => screen.getByRole('status').textContent;
const choose = (name: string) => userEvent.click(screen.getByRole('button', { name }));

describe('LanguageProvider', () => {
  it('takes the language main resolved and tells it to the page', async () => {
    const { api } = fakeMain('uk-UA');
    render(<LanguageProvider api={api} initialLanguage="en" children={<Probe />} />);
    expect(shown()).toBe('en Start lesson');
    await waitFor(() => expect(shown()).toBe('uk Почати урок'));
    expect(document.documentElement.lang).toBe('uk');
    expect(document.title).toBe('ШІ-тютор');
  });

  it('before main answers it is the language of the system', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('uk');
    render(<LanguageProvider children={<Probe />} />);
    expect(shown()).toContain('uk');
    cleanup();
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('de-DE');
    render(<LanguageProvider children={<Probe />} />);
    expect(shown()).toContain('en');
    // Without a bridge a choice still works.
    await choose('uk');
    expect(shown()).toContain('uk');
  });

  it('a choice applies at once and is saved; `null` gives the language of the system back', async () => {
    const { api, calls } = fakeMain('uk-UA');
    render(<LanguageProvider api={api} children={<Probe />} />);
    await waitFor(() => expect(shown()).toContain('uk'));
    await choose('en');
    expect(shown()).toBe('en Start lesson');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('AI tutor');
    await choose('system');
    await waitFor(() => expect(shown()).toContain('uk'));
    expect(calls).toEqual(['config:get', 'config:update', 'config:update']);
  });

  it('an answer that is out of date does not undo a later choice', async () => {
    const answers: ((config: unknown) => void)[] = [];
    const api = {
      on: () => () => undefined,
      invoke: () => new Promise((resolve) => answers.push(resolve)),
    } as unknown as TutorApi;
    render(<LanguageProvider api={api} initialLanguage="uk" children={<Probe />} />);
    await choose('en');
    await choose('uk');
    const answer = (index: number, app: Language) =>
      act(async () => {
        answers[index]!({ effectiveLanguages: { app, tutor: app } });
        await Promise.resolve();
      });
    await answer(0, 'en');
    await answer(1, 'en');
    expect(shown()).toContain('uk');
    await answer(2, 'uk');
    expect(shown()).toContain('uk');
  });

  it('a failed save keeps the choice for this run', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = {
      on: () => () => undefined,
      invoke: () => Promise.reject(new Error('[config_error] x')),
    } as unknown as TutorApi;
    render(<LanguageProvider api={api} initialLanguage="uk" children={<Probe />} />);
    await choose('en');
    await waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(shown()).toContain('en');
  });
});

describe('the language in the menu «Я»', () => {
  function renderMenu(api: TutorApi) {
    render(
      <LanguageProvider api={api}>
        <MeMenu
          connection={{ provider: null, agent: 'unknown', moodleLogin: false }}
          onSettings={() => undefined}
        />
      </LanguageProvider>,
    );
  }
  const option = (name: string) => screen.getByRole('menuitemradio', { name });

  it('shows the current one, each in its own words, and saves only the language of the app', async () => {
    const { api } = fakeMain('uk-UA');
    const invoke = vi.spyOn(api, 'invoke');
    renderMenu(api);
    await userEvent.click(await screen.findByRole('button', { name: 'Я' }));
    expect(screen.getByRole('group', { name: 'Мова застосунку' })).toBeTruthy();
    expect(option('Українська').getAttribute('aria-checked')).toBe('true');
    expect(option('English').getAttribute('aria-checked')).toBe('false');
    expect(option('English').lang).toBe('en');
    // The name of the choice is not a choice.
    await userEvent.click(screen.getByText('Мова застосунку'));
    await userEvent.click(option('English'));
    expect(invoke).toHaveBeenLastCalledWith('config:update', { patch: { appLanguage: 'en' } });
    expect(screen.queryByRole('menu')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Me' }));
    expect(screen.getByRole('group', { name: 'App language' })).toBeTruthy();
    expect(option('Українська').getAttribute('aria-checked')).toBe('false');
    expect(option('English').getAttribute('aria-checked')).toBe('true');
  });

  it('is chosen from the keyboard, and the focus returns to the button', async () => {
    renderMenu(fakeMain('uk-UA').api);
    (await screen.findByRole('button', { name: 'Я' })).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Налаштування' }));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(option('Українська'));
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(option('English'));
    await userEvent.keyboard('{ArrowRight}{ArrowLeft}{Enter}');
    const button = screen.getByRole('button', { name: 'Me' });
    expect(document.activeElement).toBe(button);
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('changing the language during a lesson', () => {
  it('changes every caption, also lines already in the chat; the lesson and the draft stay', async () => {
    const { api, calls, push } = fakeMain('uk-UA');
    const boardMounts = vi.fn();
    const Board = () => {
      useEffect(boardMounts, []);
      return null;
    };
    const chatStore = new ChatStore(api);
    const lessonStore = new LessonStore(api, {
      onSession: (id) => chatStore.setSessionId(id),
      onNotice: (text) => chatStore.addNotice(text),
    });
    const connectionStore = new ConnectionStore(api);
    lessonStore.connect();
    connectionStore.connect();
    render(
      <ThemeProvider api={api}>
        <LanguageProvider api={api}>
          <Probe />
          <AppShell
            lessonStore={lessonStore}
            connectionStore={connectionStore}
            lessonControls={<LessonToolbar store={lessonStore} />}
            board={<Board />}
            chat={(reason) => <ChatPanel api={api} store={chatStore} inactiveReason={reason} />}
          />
        </LanguageProvider>
      </ThemeProvider>,
    );
    const { uk, en } = MESSAGES;
    const toolbar = within(screen.getByTestId('lesson-toolbar'));
    await waitFor(() =>
      expect(toolbar.getByRole('button', { name: uk.lesson.start })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    await userEvent.click(toolbar.getByRole('button', { name: uk.lesson.start }));
    await userEvent.type(screen.getByRole('textbox', { name: uk.chat.input }), 'чернетка');
    await act(async () => {
      await lessonStore.check({} as never);
      push('agent:event', { sessionId: 's1', event: { type: 'tool_call', callId: 'a' } });
    });
    expect(screen.getByText(uk.errors.codes.no_verdict)).toBeTruthy();
    const before = calls.length;

    await userEvent.click(screen.getByRole('button', { name: uk.me.label }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'English' }));
    expect(screen.getByText(en.errors.codes.no_verdict)).toBeTruthy();
    expect(screen.getByRole('log', { name: en.chat.log }).textContent).toContain('tool · waiting');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en.chat.input }).value).toBe(
      'чернетка',
    );
    expect(toolbar.getByRole('button', { name: en.lesson.stop })).toHaveProperty('disabled', false);
    expect(lessonStore.getState().phase).toBe('active');
    expect(boardMounts).toHaveBeenCalledTimes(1);
    expect(calls.slice(before)).toEqual(['config:update']);

    // What is left in Ukrainian is not a caption: the draft and the course title.
    const spoken = [...document.querySelectorAll('*')].flatMap((element) => [
      ...['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name) ?? ''),
      ...[...element.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? ''),
    ]);
    const cyrillic = spoken.filter((text) => /\p{Script=Cyrillic}/u.test(text));
    expect([...new Set(cyrillic)].filter((text) => text !== 'Перший курс')).toEqual(['чернетка']);
  });
});
