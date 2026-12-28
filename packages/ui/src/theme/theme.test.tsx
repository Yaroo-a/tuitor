// @vitest-environment jsdom
import { DEFAULT_APP_CONFIG, type RedactedAppConfig } from '@tutor/contracts';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from '../components/theme-toggle';
import type { TutorApi } from './bridge';
import { applyTheme, resolveTheme } from './theme';
import { ThemeProvider, useTheme } from './use-theme';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

function fakeApi(theme: RedactedAppConfig['theme']) {
  const invoke = vi.fn((channel: string, request: unknown) => {
    if (channel === 'config:get') return Promise.resolve({ ...DEFAULT_APP_CONFIG, theme });
    const patch = (request as { patch: { theme?: RedactedAppConfig['theme'] } }).patch;
    return Promise.resolve({ ...DEFAULT_APP_CONFIG, theme: patch.theme ?? theme });
  });
  return { api: { invoke, on: vi.fn() } as unknown as TutorApi, invoke };
}

function stubMatchMedia(dark: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    matches: dark,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
  vi.stubGlobal('matchMedia', () => mq);
  return {
    set(next: boolean) {
      mq.matches = next;
      listeners.forEach((l) => l());
    },
  };
}

describe('resolveTheme / applyTheme', () => {
  it('system follows the OS, explicit modes win', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('sets data-theme and color-scheme on the root', () => {
    applyTheme(document.documentElement, 'dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });
});

describe('ThemeProvider + ThemeToggle', () => {
  it('takes the initial theme from config:get', async () => {
    stubMatchMedia(false);
    const { api, invoke } = fakeApi('dark');
    render(
      <ThemeProvider api={api}>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(invoke).toHaveBeenCalledWith('config:get', {});
    expect(screen.getByRole('radio', { name: 'Темна' }).getAttribute('aria-checked')).toBe('true');
  });

  it('switches the theme without a reload and saves it with config:update', async () => {
    stubMatchMedia(false);
    const { api, invoke } = fakeApi('light');
    render(
      <ThemeProvider api={api}>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));

    await userEvent.click(screen.getByRole('radio', { name: 'Темна' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(invoke).toHaveBeenCalledWith('config:update', {
      patch: { theme: 'dark', themeClock: false },
    });

    await userEvent.click(screen.getByRole('radio', { name: 'Світла' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('keeps a theme selected when the active item is clicked again', async () => {
    stubMatchMedia(false);
    const { api } = fakeApi('light');
    render(
      <ThemeProvider api={api}>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Світла' }).getAttribute('aria-checked')).toBe(
        'true',
      ),
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Світла' }));
    expect(screen.getByRole('radio', { name: 'Світла' }).getAttribute('aria-checked')).toBe('true');
  });

  it('in system mode follows OS theme changes live', async () => {
    const media = stubMatchMedia(false);
    const { api } = fakeApi('system');
    render(
      <ThemeProvider api={api}>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    media.set(true);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  });

  it('works without a bridge (browser / tests): in-memory only', async () => {
    stubMatchMedia(true);
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(document.documentElement.dataset.theme).toBe('dark');
    await userEvent.click(screen.getByRole('radio', { name: 'Світла' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

describe('the look and the clock', () => {
  function Look() {
    const { mood, setBackdrop, setEveningSky, saveFailed, retrySave } = useTheme();
    return (
      <>
        <output>{mood}</output>
        <button onClick={() => setBackdrop('coast')}>coast</button>
        <button onClick={() => setEveningSky(false)}>sky</button>
        {saveFailed && <button onClick={retrySave}>retry</button>}
      </>
    );
  }
  const show = (api: TutorApi) =>
    render(
      <ThemeProvider api={api}>
        <Look />
      </ThemeProvider>,
    );

  it('changes at the hours of the schedule while the app is open', async () => {
    stubMatchMedia(false);
    vi.useFakeTimers({ now: new Date(2026, 11, 26, 16, 58) });
    try {
      const config = {
        ...DEFAULT_APP_CONFIG,
        theme: 'dark',
        themeClock: true,
        themeSchedule: { darkFrom: '20:00', lightFrom: '07:00' },
      };
      show({ invoke: () => Promise.resolve(config), on: vi.fn() } as unknown as TutorApi);
      const theme = () => document.documentElement.dataset.theme;
      const pass = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));
      await pass(0);
      // The clock wins over the saved dark theme.
      expect([theme(), screen.getByRole('status').textContent]).toEqual(['light', 'day']);
      await pass(3);
      expect([theme(), screen.getByRole('status').textContent]).toEqual(['light', 'evening']);
      await pass(3 * 60);
      expect([theme(), screen.getByRole('status').textContent]).toEqual(['dark', 'night']);
      await pass(11 * 60);
      expect([theme(), screen.getByRole('status').textContent]).toEqual(['light', 'day']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused save is told, and saving again sends everything that is not saved', async () => {
    stubMatchMedia(false);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let refuse = true;
    const invoke = vi.fn((channel: string) =>
      channel === 'config:update' && refuse
        ? Promise.reject(new Error('disk'))
        : Promise.resolve(DEFAULT_APP_CONFIG),
    );
    show({ invoke, on: vi.fn() } as unknown as TutorApi);
    await userEvent.click(screen.getByRole('button', { name: 'coast' }));
    await userEvent.click(screen.getByRole('button', { name: 'sky' }));
    refuse = false;
    await userEvent.click(await screen.findByRole('button', { name: 'retry' }));
    expect(invoke).toHaveBeenLastCalledWith('config:update', {
      patch: { backdrop: 'coast', eveningSky: false },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'retry' })).toBeNull());
  });
});
