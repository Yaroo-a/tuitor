// Refusals of main (`[code] diagnostic`, ADR 0020) as lines for the student. The diagnostic, with
// its channel names and paths, is never shown. A code that is not ours (`unknown_channel` and
// `not_invoke_channel` of the preload, or one of a newer main) gets the fallback of its context.
import {
  LESSON_CHECK_ERROR_CODES,
  LESSON_LIFECYCLE_ERROR_CODES,
  ipcErrorCodeOf,
  type IpcErrorCode,
} from '@tutor/contracts';
import type { Text } from './messages';

const LIFECYCLE = new Set<IpcErrorCode>(LESSON_LIFECYCLE_ERROR_CODES);
const CHECK = new Set<IpcErrorCode>(['no_lesson', ...LESSON_CHECK_ERROR_CODES]);
/** Codes `agent:prompt` can refuse with, besides the two "session is gone" ones. */
const PROMPT = new Set<IpcErrorCode>([
  'invalid_request',
  'invalid_response',
  'untrusted_sender',
  'internal',
]);

type Lines = { readonly unknown: string } & Partial<Readonly<Record<IpcErrorCode, string>>>;

/** The line of the context, then of the code if the context expects it, then the fallback. */
function line(context: 'start' | 'stop' | 'check' | 'prompt', error: unknown, codes: Set<string>) {
  const code = ipcErrorCodeOf(error);
  const text: Text = (t) => {
    const own: Lines = t.errors[context];
    if (code === null || !codes.has(code)) return own.unknown;
    return own[code] ?? t.errors.codes[code];
  };
  return text;
}

/** For a request with no wording of its own. */
export function formatIpcError(error: unknown): Text {
  const code = ipcErrorCodeOf(error);
  return (t) => (code === null ? t.errors.unknown : t.errors.codes[code]);
}

export const formatLessonStartError = (error: unknown): Text => line('start', error, LIFECYCLE);
export const formatLessonStopError = (error: unknown): Text => line('stop', error, LIFECYCLE);
export const formatLessonCheckError = (error: unknown): Text => line('check', error, CHECK);

/** True when main rejected a prompt because the ACP session is gone or no longer active. */
function isSessionEnded(error: unknown): boolean {
  const code = ipcErrorCodeOf(error);
  if (code === 'session_ended' || code === 'invalid_session') return true;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /\bsession_ended\b/.test(message);
}

export const PROMPT_SESSION_ENDED: Text = (t) => t.errors.prompt.sessionEnded;

export function formatPromptError(error: unknown): Text {
  return isSessionEnded(error) ? PROMPT_SESSION_ENDED : line('prompt', error, PROMPT);
}

export function formatCancelError(error: unknown): Text {
  const ended = isSessionEnded(error);
  return ({ errors: { cancel } }) => (ended ? cancel.sessionEnded : cancel.unknown);
}
