// Codes of every refused IPC call (ADR 0020). Main sends a code, never a text for the student:
// Electron serialises only `Error.message`, so it is `[code] <diagnostic in English>`. The renderer
// shows its own text for the code and drops the rest.
import { z } from 'zod';
import { CHAT_ERROR_CODES } from './chat.js';
import { COURSE_ERROR_CODES } from './course.js';
import { HINT_ERROR_CODES } from './hint.js';

/** Refusals that any channel can give. */
export const APP_ERROR_CODES = [
  'untrusted_sender',
  'invalid_request',
  'invalid_response',
  'invalid_session',
  'invalid_path',
  'config_error',
  'not_implemented',
  'internal',
] as const;

/** Codes of `lesson:start` / `lesson:stop`. */
export const LESSON_LIFECYCLE_ERROR_CODES = [
  'lesson_active',
  'no_lesson',
  'unknown_course',
  'template_error',
  'start_cancelled',
  'session_failed',
] as const;
export type LessonLifecycleErrorCode = (typeof LESSON_LIFECYCLE_ERROR_CODES)[number];

/** Codes of `lesson:check` (plus `no_lesson`). None of them counts as an attempt. */
export const LESSON_CHECK_ERROR_CODES = [
  /** The stage has no task with an answer frame. */
  'no_task',
  'task_mismatch',
  'frame_mismatch',
  'check_in_progress',
  'task_already_correct',
  /** The answer does not fit the type of the task. */
  'invalid_answer',
  'snapshot_timeout',
  'snapshot_failed',
  'images_not_supported',
  /** The agent process is gone: `freehand` needs a new lesson, code checks still work. */
  'session_ended',
  /** The model finished its turn without `submit_verdict`. */
  'no_verdict',
  /** The student stopped the turn. */
  'check_cancelled',
  'check_timeout',
  'limit_reached',
  'check_failed',
  /** The lesson ended (stop, reload, closed window) during the check. */
  'lesson_stopped',
] as const;
export type LessonCheckErrorCode = (typeof LESSON_CHECK_ERROR_CODES)[number];

/** All codes (repeated ones count once): a dictionary of the renderer covers exactly these. */
export const IpcErrorCode = z.enum([
  ...APP_ERROR_CODES,
  ...LESSON_LIFECYCLE_ERROR_CODES,
  ...LESSON_CHECK_ERROR_CODES,
  ...CHAT_ERROR_CODES,
  ...HINT_ERROR_CODES,
  ...COURSE_ERROR_CODES,
]);
export type IpcErrorCode = z.infer<typeof IpcErrorCode>;

const CODE_RE = /\[([a-z][a-z0-9_]*)\]/;

/** The code of an error thrown by `window.tutor.invoke`; `null` if it carries none of ours. */
export function ipcErrorCodeOf(error: unknown): IpcErrorCode | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const parsed = IpcErrorCode.safeParse(CODE_RE.exec(message)?.[1]);
  return parsed.success ? parsed.data : null;
}
