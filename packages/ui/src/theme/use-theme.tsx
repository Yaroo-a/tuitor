import type { ThemeMode } from '@tutor/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { getTutorApi, type TutorApi } from './bridge';
import {
  applyTheme,
  resolveTheme,
  systemPrefersDark,
  THEME_QUERY,
  type ResolvedTheme,
} from './theme';

export interface ThemeState {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeState | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  /** Preload bridge; defaults to `window.tutor`. Without it the theme lives in memory only. */
  api?: TutorApi | undefined;
  /** Mode before `config:get` answers. */
  initialMode?: ThemeMode;
}

/**
 * Keeps the theme mode from `config.theme` (via `config:get`), follows the OS in `system` mode
 * and applies the result to <html>. A change updates the DOM immediately and is saved with
 * `config:update`; nothing needs a restart.
 */
export function ThemeProvider({ children, api, initialMode = 'system' }: ThemeProviderProps) {
  const bridge = api ?? getTutorApi();
  const [mode, setModeState] = useState<ThemeMode>(initialMode);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(THEME_QUERY);
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    bridge
      .invoke('config:get', {})
      .then((config) => {
        if (!cancelled) setModeState(config.theme);
      })
      .catch((error: unknown) => console.error('config:get failed', error));
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const resolved = resolveTheme(mode, systemDark);
  useEffect(() => {
    applyTheme(document.documentElement, resolved);
  }, [resolved]);

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);
      bridge
        ?.invoke('config:update', { patch: { theme: next } })
        .catch((error: unknown) => console.error('config:update failed', error));
    },
    [bridge],
  );

  const value = useMemo(() => ({ mode, resolved, setMode }), [mode, resolved, setMode]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
