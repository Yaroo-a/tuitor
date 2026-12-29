// Hint request from the chat (CONTRACT-13, ADR 0016; SPEC «Практика і перевірка»).
//
// - The request names the level it expects to open, so a second click or a stale card cannot open
//   the next level by accident.
// - The response carries the text of that one level and nothing else of the task: no reference
//   answer, tolerance, rubric or deeper hints.
import { z } from 'zod';
import { BoardElementId, MicroTaskId } from './board.js';
import { HintStep, HintStepLevel, LessonId } from './lesson.js';
import { LessonHintProgress, type LessonCurrentTask } from './lesson-view.js';

export const LessonHintRequest = z.strictObject({
  lessonId: LessonId,
  taskId: MicroTaskId,
  frameId: BoardElementId,
  level: HintStepLevel.describe('The next closed level: `hints.levels[hints.opened]`.'),
});
export type LessonHintRequest = z.infer<typeof LessonHintRequest>;

export const LessonHintResponse = z.strictObject({
  taskId: MicroTaskId,
  level: HintStepLevel,
  text: HintStep.shape.text,
  hints: LessonHintProgress.describe('Position on the ladder after this hint.'),
});
export type LessonHintResponse = z.infer<typeof LessonHintResponse>;

/** Refusals of `lesson:hint`; the IPC error message starts with `[code]`. */
export const HINT_ERROR_CODES = [
  'no_lesson',
  'no_task',
  'task_mismatch',
  'frame_mismatch',
  'hint_already_opened',
  'hint_out_of_order',
  'no_hints_left',
] as const;
export const HintErrorCode = z.enum(HINT_ERROR_CODES);
export type HintErrorCode = z.infer<typeof HintErrorCode>;

/**
 * Why a request about the current task of the active lesson must be refused; `null` when it opens
 * the next level. The caller checks `lessonId` (`no_lesson`).
 */
export function hintRefusal(
  task: LessonCurrentTask | null,
  request: LessonHintRequest,
): HintErrorCode | null {
  if (!task) return 'no_task';
  if (request.taskId !== task.taskId) return 'task_mismatch';
  if (request.frameId !== task.frameId) return 'frame_mismatch';
  const { levels, opened } = task.hints;
  const index = levels.indexOf(request.level);
  if (index !== -1 && index < opened) return 'hint_already_opened';
  if (opened >= levels.length) return 'no_hints_left';
  if (task.hints.waitsForAttempt) return 'hint_out_of_order';
  return index === opened ? null : 'hint_out_of_order';
}
