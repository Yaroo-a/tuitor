import { describe, expect, it } from 'vitest';
import {
  AppConfig,
  AppConfigPatch,
  DEFAULT_APP_CONFIG,
  RedactedAppConfig,
  redactConfigSecrets,
} from './config.js';
import { resolveLanguages, systemLanguage } from './language.js';

describe('languages (п.37)', () => {
  it.each([
    ['uk', 'uk'],
    ['uk-UA', 'uk'],
    ['uk_UA.UTF-8', 'uk'],
    ['UK-ua', 'uk'],
    ['en-US', 'en'],
    ['de-DE', 'en'],
    ['ukr', 'en'],
    ['C', 'en'],
    ['', 'en'],
    [undefined, 'en'],
  ])('system locale %s gives %s', (locale, expected) => {
    expect(systemLanguage(locale)).toBe(expected);
  });

  it('derives what was not chosen', () => {
    expect(resolveLanguages({}, 'uk-UA')).toEqual({ app: 'uk', tutor: 'uk' });
    expect(resolveLanguages({ appLanguage: 'en' }, 'uk-UA')).toEqual({ app: 'en', tutor: 'en' });
    expect(resolveLanguages({ tutorLanguage: 'en' }, 'uk-UA')).toEqual({ app: 'uk', tutor: 'en' });
    expect(resolveLanguages({ appLanguage: 'en', tutorLanguage: 'uk' }, 'de-DE')).toEqual({
      app: 'en',
      tutor: 'uk',
    });
  });

  it('reads a config without the fields and keeps them absent', () => {
    const old = AppConfig.parse({ schemaVersion: 1, theme: 'dark' });
    expect(old).not.toHaveProperty('appLanguage');
    expect(old).not.toHaveProperty('tutorLanguage');
  });

  it('gives the renderer the chosen and the effective languages', () => {
    const view = redactConfigSecrets({ ...DEFAULT_APP_CONFIG, appLanguage: 'en' }, 'uk-UA');
    expect(RedactedAppConfig.parse(view)).toMatchObject({
      appLanguage: 'en',
      effectiveLanguages: { app: 'en', tutor: 'en' },
    });
    expect(view).not.toHaveProperty('tutorLanguage');
  });

  it('accepts a choice and its reset in a patch, and no other language', () => {
    expect(AppConfigPatch.parse({ appLanguage: 'uk', tutorLanguage: null })).toEqual({
      appLanguage: 'uk',
      tutorLanguage: null,
    });
    expect(AppConfigPatch.safeParse({ appLanguage: 'de' }).success).toBe(false);
  });
});
