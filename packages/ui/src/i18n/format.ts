// Numbers, dates and plural forms of the interface language. Everything goes through `Intl`: no
// screen builds a date or picks a word ending by hand.
import type { Language } from '@tutor/contracts';

/** Day before month and a 24-hour clock in both languages. */
const LOCALES: Record<Language, string> = { uk: 'uk-UA', en: 'en-GB' };

export function formatNumber(
  language: Language,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(LOCALES[language], options).format(value);
}

/** By default «25 грудня» / “25 December”. */
export function formatDate(
  language: Language,
  date: Date,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' },
): string {
  return new Intl.DateTimeFormat(LOCALES[language], options).format(date);
}

/** Days from today in words: «сьогодні», «завтра», «через 9 днів» / “today”, “in 9 days”. */
export function formatDays(language: Language, days: number): string {
  return new Intl.RelativeTimeFormat(LOCALES[language], { numeric: 'auto' }).format(days, 'day');
}

/** Forms by CLDR category: Ukrainian has `one`, `few`, `many`, English has `one`. */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

export function plural(language: Language, count: number, forms: PluralForms): string {
  return forms[new Intl.PluralRules(LOCALES[language]).select(count)] ?? forms.other;
}
