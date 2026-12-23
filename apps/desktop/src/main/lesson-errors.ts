// Errors and refusals of the lesson flow (ADR 0015). Codes and fixed texts only: never task
// content, the reference answer, the rubric or paths.
import type { HostToolResult } from '@tutor/mcp-server';

/** Codes of `lesson:start` / `lesson:stop`. */
export type LessonLifecycleErrorCode =
  | 'lesson_active'
  | 'no_lesson'
  | 'unknown_course'
  | 'template_error'
  | 'start_cancelled'
  | 'session_failed';

/** Codes of `lesson:check` (plus `no_lesson`). None of them counts as an attempt. */
export type LessonCheckErrorCode =
  /** The stage has no task with an answer frame. */
  | 'no_task'
  | 'task_mismatch'
  | 'frame_mismatch'
  | 'check_in_progress'
  | 'task_already_correct'
  /** The answer does not fit the type of the task. */
  | 'invalid_answer'
  | 'snapshot_timeout'
  | 'snapshot_failed'
  | 'images_not_supported'
  /** The agent process is gone: `freehand` needs a new lesson, code checks still work. */
  | 'session_ended'
  /** The model finished its turn without `submit_verdict`. */
  | 'no_verdict'
  /** The student stopped the turn. */
  | 'check_cancelled'
  | 'check_timeout'
  | 'limit_reached'
  | 'check_failed'
  /** The lesson ended (stop, reload, closed window) during the check. */
  | 'lesson_stopped';

export type LessonHostErrorCode = LessonLifecycleErrorCode | LessonCheckErrorCode;

/** Safe-to-show error (no paths, no lesson content). */
export class LessonHostError extends Error {
  constructor(
    readonly code: LessonHostErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LessonHostError';
  }
}

/** Why a tool call of the model was refused. */
export interface Refusal {
  readonly code: string;
  readonly message: string;
}

export function toolRefusal({ code, message }: Refusal): HostToolResult {
  return { ok: false, error: { code, message } };
}

export function invalidInput(toolName: string): Refusal {
  return { code: 'invalid_input', message: `Invalid input for ${toolName}.` };
}
