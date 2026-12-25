// Errors and refusals of the lesson flow (ADR 0015). Codes and fixed texts only: never task
// content, the reference answer, the rubric or paths.
import type { LessonCheckErrorCode, LessonLifecycleErrorCode } from '@tutor/contracts';
import type { HostToolResult } from '@tutor/mcp-server';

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
