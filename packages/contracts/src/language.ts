// Languages of the app and of the tutor (CONTRACT-15, ADR 0020; QUESTIONS п.37). Two independent
// choices, both optional in the config: "not chosen" is stored as an absent field, so that the
// default keeps following what it is derived from.
import { z } from 'zod';

export const LANGUAGES = ['uk', 'en'] as const;
export const Language = z.enum(LANGUAGES);
export type Language = z.infer<typeof Language>;

export const EffectiveLanguages = z.strictObject({ app: Language, tutor: Language });
export type EffectiveLanguages = z.infer<typeof EffectiveLanguages>;

/** Language of a system locale (`uk-UA`, `uk_UA.UTF-8`, `en-US`, …): anything but Ukrainian is English. */
export function systemLanguage(locale: string | undefined): Language {
  return locale !== undefined && /^uk(?![a-z])/i.test(locale) ? 'uk' : 'en';
}

/** Defaults of п.37: the app takes the system language, the tutor takes the app language. */
export function resolveLanguages(
  chosen: {
    readonly appLanguage?: Language | undefined;
    readonly tutorLanguage?: Language | undefined;
  },
  systemLocale: string | undefined,
): EffectiveLanguages {
  const app = chosen.appLanguage ?? systemLanguage(systemLocale);
  return { app, tutor: chosen.tutorLanguage ?? app };
}
