import { systemLanguage, type Language } from '@tutor/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getTutorApi, type TutorApi } from '../theme/bridge';
import { MESSAGES, type Messages } from './messages';

export interface LanguageState {
  /** Language of the interface; the tutor's own one is chosen apart from it (QUESTIONS п.37). */
  language: Language;
  t: Messages;
  /** `null`: the language of the system again. */
  setLanguage: (language: Language | null) => void;
  /** The last choice was not saved, and the saved language is back. */
  saveFailed: boolean;
  dismissSaveFailed: () => void;
}

const LanguageContext = createContext<LanguageState>({
  language: 'uk',
  t: MESSAGES.uk,
  setLanguage: () => undefined,
  saveFailed: false,
  dismissSaveFailed: () => undefined,
});

export interface LanguageProviderProps {
  children: ReactNode;
  /** Preload bridge; defaults to `window.tutor`. Without it a choice lives in memory only. */
  api?: TutorApi | undefined;
  /** Language before `config:get` answers. */
  initialLanguage?: Language;
}

/** What main has confirmed; `id` is the request it answered. */
interface Saved {
  id: number;
  language: Language;
  /** `undefined`: not chosen, or not known yet. */
  chosen: Language | undefined;
}

/**
 * Follows `config.effectiveLanguages.app`. A choice changes the words at once and is saved with
 * `config:update`; if main refuses, the last saved language comes back with `saveFailed`. Nothing
 * is remounted, so a running lesson goes on.
 */
export function LanguageProvider({ children, api, initialLanguage }: LanguageProviderProps) {
  const bridge = api ?? getTutorApi();
  const [language, setLanguageState] = useState<Language>(
    () => initialLanguage ?? systemLanguage(navigator.language),
  );
  const [saveFailed, setSaveFailed] = useState(false);
  const saved = useRef<Saved>({ id: 0, language, chosen: undefined });
  const lastRequest = useRef(0);
  /**
   * The request that decides what is shown: only the last one, so that an answer or a refusal of
   * an older one does not undo a later choice. `null`: it is settled, what is saved is shown.
   */
  const awaited = useRef<number | null>(null);
  /** The choice asked for last, saved or on its way. */
  const wanted = useRef<Language | null | undefined>(undefined);

  const request = useCallback((tutor: TutorApi, choice?: Language | null) => {
    const id = ++lastRequest.current;
    awaited.current = id;
    const channel = choice === undefined ? 'config:get' : 'config:update';
    const answer =
      choice === undefined
        ? tutor.invoke('config:get', {})
        : tutor.invoke('config:update', { patch: { appLanguage: choice } });
    const showSaved = () => {
      awaited.current = null;
      wanted.current = saved.current.chosen;
      setLanguageState(saved.current.language);
    };
    answer
      .then((config) => {
        if (id > saved.current.id) {
          const next = config.effectiveLanguages?.app ?? choice ?? saved.current.language;
          saved.current = { id, language: next, chosen: config.appLanguage };
        }
        if (awaited.current === null || awaited.current === id) showSaved();
      })
      .catch((error: unknown) => {
        console.error(`${channel} failed`, error);
        if (awaited.current !== id) return;
        showSaved();
        if (choice !== undefined) setSaveFailed(true);
      });
  }, []);

  useEffect(() => {
    if (bridge) request(bridge);
  }, [bridge, request]);

  const t = MESSAGES[language];
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = t.app.title;
  }, [language, t]);

  const setLanguage = useCallback(
    (next: Language | null) => {
      setSaveFailed(false);
      if (next !== null) setLanguageState(next);
      // Already saved or being saved. A language taken from the system can still be chosen.
      if (next !== null && next === wanted.current) return;
      wanted.current = next;
      if (bridge) request(bridge, next);
    },
    [bridge, request],
  );
  const dismissSaveFailed = useCallback(() => setSaveFailed(false), []);

  const value = useMemo(
    () => ({ language, t, setLanguage, saveFailed, dismissSaveFailed }),
    [language, t, setLanguage, saveFailed, dismissSaveFailed],
  );
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

const BOARD_LANGUAGE_DELAY_MS = 300;

/**
 * The language for the board editor, once it has stopped changing. Excalidraw loads a dictionary
 * for every change and keeps the one that arrives last, not the one asked for last: a choice taken
 * back at once would leave the editor in the wrong language.
 */
export function useSettledLanguage(): Language {
  const { language } = useLanguage();
  const [settled, setSettled] = useState(language);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(language), BOARD_LANGUAGE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [language]);
  return settled;
}

/** Ukrainian outside a `LanguageProvider`. */
export function useLanguage(): LanguageState {
  return useContext(LanguageContext);
}
