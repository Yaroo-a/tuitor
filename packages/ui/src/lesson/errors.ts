// TEMPORARY (UI-14): pure mapping from main's `[code]` lesson IPC errors to short Ukrainian
// notice lines (ADR 0015). Never shows raw exception text, stack traces or paths.
// Codes match `apps/desktop/src/main/lesson-errors.ts`.

export const LESSON_START_ERROR_CODES = [
  'lesson_active',
  'no_lesson',
  'unknown_course',
  'template_error',
  'start_cancelled',
  'session_failed',
] as const;

export type LessonStartErrorCode = (typeof LESSON_START_ERROR_CODES)[number];

export const LESSON_CHECK_ERROR_CODES = [
  'no_lesson',
  'no_task',
  'task_mismatch',
  'frame_mismatch',
  'check_in_progress',
  'task_already_correct',
  'invalid_answer',
  'snapshot_timeout',
  'snapshot_failed',
  'images_not_supported',
  'session_ended',
  'no_verdict',
  'check_cancelled',
  'check_timeout',
  'limit_reached',
  'check_failed',
  'lesson_stopped',
] as const;

export type LessonCheckErrorCode = (typeof LESSON_CHECK_ERROR_CODES)[number];

export const LESSON_START_ERROR_MESSAGES = {
  lesson_active: 'Урок уже триває. Спочатку зупини поточний урок.',
  no_lesson: 'Активного уроку немає.',
  unknown_course: 'Обраний курс не знайдено в конфігурації.',
  template_error: 'Не вдалося використати шаблон уроку.',
  start_cancelled: 'Запуск уроку скасовано.',
  session_failed: 'Не вдалося запустити сесію тютора.',
} as const satisfies Record<LessonStartErrorCode, string>;

export const LESSON_CHECK_ERROR_MESSAGES = {
  no_lesson: 'Немає активного уроку. Спочатку натисни «Почати урок».',
  no_task: 'Зараз немає задачі для перевірки.',
  task_mismatch: 'Ця задача не є поточною.',
  frame_mismatch: 'Цей фрейм не належить до поточної задачі.',
  check_in_progress: 'Попередня перевірка ще триває.',
  task_already_correct: 'На цю задачу вже є правильна відповідь.',
  invalid_answer: 'Відповідь не відповідає типу задачі.',
  snapshot_timeout: 'Дошка не встигла зробити знімок відповіді. Спробуй ще раз.',
  snapshot_failed: 'Не вдалося зробити знімок відповіді.',
  images_not_supported: 'Поточний агент не підтримує перевірку зображень.',
  session_ended:
    'Сесію тютора завершено. Щоб перевірити рукопис, натисни „Стоп“ і почни новий урок.',
  no_verdict: 'Тютор не повернув вердикт. Натисни «Перевір» ще раз.',
  check_cancelled: 'Перевірку скасовано.',
  check_timeout: 'Перевірка тривала надто довго і не завершилась.',
  limit_reached: 'Досягнуто ліміт провайдера.',
  check_failed: 'Не вдалося перевірити відповідь.',
  lesson_stopped: 'Урок завершено під час перевірки.',
} as const satisfies Record<LessonCheckErrorCode, string>;

export const UNKNOWN_LESSON_START_ERROR = 'Не вдалося почати урок.';
export const UNKNOWN_LESSON_STOP_ERROR = 'Не вдалося зупинити урок.';
export const UNKNOWN_LESSON_CHECK_ERROR = 'Не вдалося перевірити відповідь.';

const IPC_CODE_RE = /\[([a-z][a-z0-9_]*)\]/;

/** Extracts the leading `[code]` prefix from an Electron IPC error message, if present. */
export function extractIpcErrorCode(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = IPC_CODE_RE.exec(message);
  return match?.[1] ?? null;
}

function lookupMessage(
  messages: Readonly<Record<string, string>>,
  code: string | null,
): string | undefined {
  if (code === null || !Object.prototype.hasOwnProperty.call(messages, code)) return undefined;
  return messages[code];
}

export function formatLessonStartError(error: unknown): string {
  return (
    lookupMessage(LESSON_START_ERROR_MESSAGES, extractIpcErrorCode(error)) ??
    UNKNOWN_LESSON_START_ERROR
  );
}

export function formatLessonStopError(error: unknown): string {
  return (
    lookupMessage(LESSON_START_ERROR_MESSAGES, extractIpcErrorCode(error)) ??
    UNKNOWN_LESSON_STOP_ERROR
  );
}

export function formatLessonCheckError(error: unknown): string {
  return (
    lookupMessage(LESSON_CHECK_ERROR_MESSAGES, extractIpcErrorCode(error)) ??
    UNKNOWN_LESSON_CHECK_ERROR
  );
}

/** True when main rejected a prompt because the ACP session is gone or no longer active. */
export function isSessionEndedError(error: unknown): boolean {
  const code = extractIpcErrorCode(error);
  if (code === 'session_ended' || code === 'invalid_session') return true;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /\bsession_ended\b/.test(message);
}
