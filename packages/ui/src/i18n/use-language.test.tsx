// @vitest-environment jsdom
import { DEFAULT_APP_CONFIG, redactConfigSecrets, type Language } from '@tutor/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { LanguageProvider, useLanguage, useSettledLanguage } from './use-language';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
  const { language, t, setLanguage, saveFailed } = useLanguage();
  return (
    <>
      <output>
        {language} {t.lesson.start}
      </output>
      {saveFailed && <p>not saved</p>}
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
    // The page is told by an effect, a moment after the text.
    await waitFor(() => expect(document.documentElement.lang).toBe('uk'));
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

  describe('when main refuses to save', () => {
    /** Every request waits until the test settles it. */
    function heldMain() {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const requests: { resolve: (config: unknown) => void; reject: (e: Error) => void }[] = [];
      const api = {
        on: () => () => undefined,
        invoke: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
      } as unknown as TutorApi;
      render(<LanguageProvider api={api} initialLanguage="uk" children={<Probe />} />);
      const settle = (run: () => void) =>
        act(async () => {
          run();
          await Promise.resolve();
        });
      return {
        requests,
        save: (index: number, app: Language) =>
          settle(() =>
            requests[index]!.resolve({
              appLanguage: app,
              effectiveLanguages: { app, tutor: app },
            }),
          ),
        refuse: (index: number) =>
          settle(() => requests[index]!.reject(new Error('[config_error] x'))),
      };
    }
    const failed = () => screen.queryByText('not saved') !== null;

    it('the saved language comes back and the refusal is told until the next choice', async () => {
      const main = heldMain();
      await main.save(0, 'uk');
      await choose('en');
      expect(shown()).toContain('en');
      await main.refuse(1);
      expect(shown()).toContain('uk');
      expect(failed()).toBe(true);
      await choose('en');
      expect(failed()).toBe(false);
      await main.save(2, 'en');
      expect(shown()).toContain('en');
      expect(failed()).toBe(false);
    });

    it('a late refusal of an older choice does not undo the later one', async () => {
      const main = heldMain();
      await main.save(0, 'en');
      await choose('uk');
      await choose('en');
      await main.refuse(1);
      expect([shown()?.slice(0, 2), failed()]).toEqual(['en', false]);
      await main.save(2, 'en');
      expect([shown()?.slice(0, 2), failed()]).toEqual(['en', false]);
    });

    it('a refused later choice gives back the older one, also if that is saved after', async () => {
      const main = heldMain();
      await main.save(0, 'uk');
      await choose('en');
      await choose('uk');
      await main.refuse(2);
      expect([shown()?.slice(0, 2), failed()]).toEqual(['uk', true]);
      await main.save(1, 'en');
      expect([shown()?.slice(0, 2), failed()]).toEqual(['en', true]);
    });

    it('a failed `config:get` keeps the language and is not told', async () => {
      const main = heldMain();
      await main.refuse(0);
      expect([shown()?.slice(0, 2), failed()]).toEqual(['uk', false]);
    });
  });

  it('a chosen language is not saved again; one taken from the system can be chosen', async () => {
    const { api, calls } = fakeMain('uk-UA');
    render(<LanguageProvider api={api} children={<Probe />} />);
    await waitFor(() => expect(shown()).toContain('uk'));
    await choose('uk');
    await choose('uk');
    expect(calls).toEqual(['config:get', 'config:update']);
    cleanup();

    const chosen = fakeMain('de-DE', 'uk');
    render(<LanguageProvider api={chosen.api} children={<Probe />} />);
    await waitFor(() => expect(shown()).toContain('uk'));
    await choose('uk');
    expect(chosen.calls).toEqual(['config:get']);
  });
});

describe('useSettledLanguage', () => {
  it('does not follow a choice that is taken back at once', () => {
    vi.useFakeTimers();
    const seen = new Set<Language>();
    const Follower = () => {
      seen.add(useSettledLanguage());
      return null;
    };
    render(
      <LanguageProvider initialLanguage="uk">
        <Probe />
        <Follower />
      </LanguageProvider>,
    );
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    const wait = (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    };
    press('en');
    wait(100);
    press('uk');
    wait(1000);
    expect([...seen]).toEqual(['uk']);
    press('en');
    wait(1000);
    expect([...seen]).toEqual(['uk', 'en']);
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

  it('tells a refusal by the button and in the menu, in the language that is back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = fakeMain('uk-UA');
    const invoke = vi.spyOn(api, 'invoke');
    renderMenu(api);
    await screen.findByRole('button', { name: 'Я' });
    invoke.mockRejectedValue(new Error('[config_error] x'));
    const me = () => screen.getByRole('button', { name: 'Я' });
    await userEvent.click(me());
    await userEvent.click(option('English'));
    const text = MESSAGES.uk.errors.language;
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(text));
    await userEvent.click(me());
    expect(option('Українська').getAttribute('aria-checked')).toBe('true');
    expect(within(screen.getByRole('group')).getByText(text)).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(document.activeElement).toBe(me());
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
            chat={(slot) => <ChatPanel api={api} store={chatStore} {...slot} />}
          />
        </LanguageProvider>
      </ThemeProvider>,
    );
    const { uk, en } = MESSAGES;
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: uk.lesson.openBoard }));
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
      push('agent:turn', { sessionId: 's1', turnId: 't1', kind: 'stage', state: 'started' });
      push('agent:event', {
        sessionId: 's1',
        event: {
          type: 'tool_call',
          callId: 'a',
          identity: { serverName: 'tutor', toolName: 'board_add_text' },
        },
      });
    });
    expect(screen.getByText(uk.errors.codes.no_verdict)).toBeTruthy();
    const before = calls.length;

    await userEvent.click(screen.getByRole('button', { name: uk.me.label }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'English' }));
    expect(screen.getByText(en.errors.codes.no_verdict)).toBeTruthy();
    expect(screen.getByRole('log', { name: en.chat.log })).toBeTruthy();
    expect(screen.getByText(en.chat.activity.board)).toBeTruthy();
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
