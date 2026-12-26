import type { Language } from '@tutor/contracts';
import { en } from './en';
import { uk, type Messages } from './uk';

export type { Messages };

export const MESSAGES: Record<Language, Messages> = { uk, en };

/**
 * A line kept outside React (chat notices, errors): which one, not its words, so that lines
 * already on screen change with the language.
 */
export type Text = (t: Messages) => string;
