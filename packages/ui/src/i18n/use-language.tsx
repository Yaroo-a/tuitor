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
}

const LanguageContext = createContext<LanguageState>({
  language: 'uk',
  t: MESSAGES.uk,
  setLanguage: () => undefined,
});

export interface LanguageProviderProps {
  children: ReactNode;
  /** Preload bridge; defaults to `window.tutor`. Without it a choice lives in memory only. */
  api?: TutorApi | undefined;
  /** Language before `config:get` answers. */
  initialLanguage?: Language;
}

/**
 * Follows `config.effectiveLanguages.app`. A choice changes the words at once and is saved with
 * `config:update`; nothing is remounted, so a running lesson goes on.
 */
export function LanguageProvider({ children, api, initialLanguage }: LanguageProviderProps) {
  const bridge = api ?? getTutorApi();
  const [language, setLanguageState] = useState<Language>(
    () => initialLanguage ?? systemLanguage(navigator.language),
  );
  /** Only the last request may set the language: answers of older ones are out of date. */
  const lastRequest = useRef(0);

  const follow = useCallback(
    (
      request: 'config:get' | 'config:update',
      send: (bridge: TutorApi) => Promise<{ effectiveLanguages?: { app: Language } | undefined }>,
    ) => {
      if (!bridge) return;
      const id = ++lastRequest.current;
      send(bridge)
        .then((config) => {
          const next = config.effectiveLanguages?.app;
          if (id === lastRequest.current && next !== undefined) setLanguageState(next);
        })
        .catch((error: unknown) => console.error(`${request} failed`, error));
    },
    [bridge],
  );

  useEffect(() => {
    follow('config:get', (tutor) => tutor.invoke('config:get', {}));
    return () => {
      lastRequest.current += 1;
    };
  }, [follow]);

  const t = MESSAGES[language];
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = t.app.title;
  }, [language, t]);

  const setLanguage = useCallback(
    (next: Language | null) => {
      if (next !== null) setLanguageState(next);
      follow('config:update', (tutor) =>
        tutor.invoke('config:update', { patch: { appLanguage: next } }),
      );
    },
    [follow],
  );

  const value = useMemo(() => ({ language, t, setLanguage }), [language, t, setLanguage]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

/** Ukrainian outside a `LanguageProvider`. */
export function useLanguage(): LanguageState {
  return useContext(LanguageContext);
}
