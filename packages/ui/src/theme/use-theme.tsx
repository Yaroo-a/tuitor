import {
  DEFAULT_APP_CONFIG,
  type AppConfigPatch,
  type Backdrop,
  type MotionPreference,
  type RedactedAppConfig,
  type ThemeMode,
  type ThemeSchedule,
} from '@tutor/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { Mood } from '../pixel/palettes';
import { getTutorApi, type TutorApi } from './bridge';
import { EVENING_FROM, moodOf, themeByClock, useLastMoment } from './sky';
import {
  applyTheme,
  resolveTheme,
  systemPrefersDark,
  THEME_QUERY,
  type ResolvedTheme,
} from './theme';

/** What the config says about the look. */
interface Look {
  theme: ThemeMode;
  /** The theme follows `themeSchedule` instead of `theme`. */
  themeClock: boolean;
  themeSchedule: ThemeSchedule;
  eveningSky: boolean;
  backdrop: Backdrop;
  motion: MotionPreference;
}

export interface ThemeState {
  mode: ThemeMode;
  /** The theme changes by the clock; `mode` is what it goes back to. */
  byClock: boolean;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  setByClock: () => void;
  /** The sky of the landscape. */
  mood: Mood;
  eveningSky: boolean;
  setEveningSky: (on: boolean) => void;
  backdrop: Backdrop;
  setBackdrop: (backdrop: Backdrop) => void;
  /** The last choice was not saved: it is seen only until the app is closed. */
  saveFailed: boolean;
  retrySave: () => void;
  dismissSaveFailed: () => void;
  /** Less motion was asked for, here or in the system. */
  reducedMotion: boolean;
}

const ThemeContext = createContext<ThemeState | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  /** Preload bridge; defaults to `window.tutor`. Without it the theme lives in memory only. */
  api?: TutorApi | undefined;
  /** Mode before `config:get` answers. */
  initialMode?: ThemeMode;
}

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function useMedia(query: string, initial: () => boolean): boolean {
  const [matches, setMatches] = useState(initial);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia(query);
    const onChange = () => setMatches(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}
const systemReducesMotion = () =>
  typeof matchMedia === 'function' && matchMedia(MOTION_QUERY).matches;

/** Main always sends the new fields; the contract lets them be absent. */
function lookOf(config: Pick<RedactedAppConfig, keyof Look>): Look {
  const { theme, themeClock, themeSchedule, eveningSky, backdrop, motion } = {
    ...DEFAULT_APP_CONFIG,
    ...config,
  };
  return { theme, themeClock, themeSchedule, eveningSky, backdrop, motion };
}

/**
 * Keeps the look from the config (via `config:get`), follows the OS in `system` mode and the clock
 * where it was asked for, and applies the theme to <html>. A change is seen immediately and is
 * saved with `config:update`; nothing needs a restart.
 */
export function ThemeProvider({ children, api, initialMode = 'system' }: ThemeProviderProps) {
  const bridge = api ?? getTutorApi();
  const [look, setLook] = useState<Look>(() => ({
    ...lookOf(DEFAULT_APP_CONFIG),
    theme: initialMode,
  }));
  const systemDark = useMedia(THEME_QUERY, systemPrefersDark);
  const systemReduced = useMedia(MOTION_QUERY, systemReducesMotion);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    bridge
      .invoke('config:get', {})
      .then((config) => {
        if (!cancelled) setLook(lookOf(config));
      })
      .catch((error: unknown) => console.error('config:get failed', error));
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const { theme, themeClock, themeSchedule, eveningSky, backdrop, motion } = look;
  const { darkFrom, lightFrom } = themeSchedule;
  const minute = useLastMoment([lightFrom, EVENING_FROM, darkFrom]);
  const resolved = themeClock
    ? themeByClock({ darkFrom, lightFrom }, minute)
    : resolveTheme(theme, systemDark);
  useEffect(() => {
    applyTheme(document.documentElement, resolved);
  }, [resolved]);

  const [saveFailed, setSaveFailed] = useState(false);
  /** Chosen but not saved yet, and the number of the last request. */
  const unsaved = useRef<{ patch: Partial<Look> & AppConfigPatch; id: number }>({
    patch: {},
    id: 0,
  });
  const save = useCallback(
    (patch: Partial<Look> & AppConfigPatch) => {
      setLook((old) => ({ ...old, ...patch }));
      const id = unsaved.current.id + 1;
      unsaved.current = { patch: { ...unsaved.current.patch, ...patch }, id };
      bridge
        ?.invoke('config:update', { patch: unsaved.current.patch })
        .then(() => {
          if (id !== unsaved.current.id) return;
          unsaved.current = { patch: {}, id };
          setSaveFailed(false);
        })
        .catch((error: unknown) => {
          console.error('config:update failed', error);
          if (id === unsaved.current.id) setSaveFailed(true);
        });
    },
    [bridge],
  );

  const value = useMemo<ThemeState>(
    () => ({
      mode: theme,
      byClock: themeClock,
      resolved,
      setMode: (mode) => save({ theme: mode, themeClock: false }),
      setByClock: () => save({ themeClock: true }),
      mood: moodOf(resolved, eveningSky, minute),
      eveningSky,
      setEveningSky: (on) => save({ eveningSky: on }),
      backdrop,
      setBackdrop: (next) => save({ backdrop: next }),
      saveFailed,
      retrySave: () => save({}),
      dismissSaveFailed: () => setSaveFailed(false),
      reducedMotion: motion === 'reduced' || (motion === 'system' && systemReduced),
    }),
    [
      theme,
      themeClock,
      resolved,
      eveningSky,
      minute,
      backdrop,
      motion,
      systemReduced,
      save,
      saveFailed,
    ],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
