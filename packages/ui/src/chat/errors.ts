// Pure mapping from main's `[code]` refusals of `agent:prompt` / `agent:cancel` to short
// Ukrainian lines. The raw exception text (channel names, paths, stacks) is never shown.
import { extractIpcErrorCode, isSessionEndedError } from '../lesson/errors';

export const PROMPT_SESSION_ENDED_ERROR =
  'Сесію тютора завершено: натисни „Стоп“ і почни новий урок.';
export const UNKNOWN_PROMPT_ERROR = 'Тютор не отримав повідомлення. Спробуй ще раз.';
export const CANCEL_SESSION_ENDED_ERROR = 'Не вдалося зупинити: сесію тютора вже завершено.';
export const UNKNOWN_CANCEL_ERROR = 'Не вдалося зупинити відповідь.';

/** Codes `agent:prompt` can refuse with, besides the two "session is gone" ones. */
export const PROMPT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  invalid_request: 'Тютор не прийняв повідомлення. Спробуй ще раз.',
  invalid_response: 'Застосунок отримав неочікувану відповідь. Спробуй ще раз.',
  untrusted_sender: 'Застосунок відхилив запит. Перезапусти застосунок.',
  internal: 'Помилка застосунку. Спробуй ще раз.',
};

export function formatPromptError(error: unknown): string {
  if (isSessionEndedError(error)) return PROMPT_SESSION_ENDED_ERROR;
  const code = extractIpcErrorCode(error);
  return code !== null && Object.prototype.hasOwnProperty.call(PROMPT_ERROR_MESSAGES, code)
    ? (PROMPT_ERROR_MESSAGES[code] ?? UNKNOWN_PROMPT_ERROR)
    : UNKNOWN_PROMPT_ERROR;
}

export function formatCancelError(error: unknown): string {
  return isSessionEndedError(error) ? CANCEL_SESSION_ENDED_ERROR : UNKNOWN_CANCEL_ERROR;
}
