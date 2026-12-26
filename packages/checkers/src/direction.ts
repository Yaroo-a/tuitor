// Local checker for curve-shift direction tasks (`direction`).
// Handles `none` explicitly as its own valid shift outcome.
// Wrong verdicts do not reveal the expected direction (hint-ladder rule in docs/SPEC.md).
import { AnswerValue } from '@tutor/contracts';
import type { ShiftDirection, Verdict } from '@tutor/contracts';
import { verdictMessages } from './messages.js';
import { buildCodeVerdict, parseCheckableTask } from './types.js';
import type { CheckOptions, DirectionTask } from './types.js';

export type DirectionAnswer = Extract<AnswerValue, { check: 'direction' }>;

/** Evaluates an already-validated direction task and answer value. */
export function evaluateDirection(
  parsedTask: DirectionTask,
  actual: ShiftDirection,
  options?: CheckOptions,
): Verdict {
  const messages = verdictMessages(options?.language);
  if (!parsedTask.directions.includes(actual)) {
    return buildCodeVerdict({
      task: parsedTask,
      status: 'wrong',
      message: messages.directionNotOffered(actual),
      options,
    });
  }
  const correct = actual === parsedTask.expectedAnswer.value;
  return buildCodeVerdict({
    task: parsedTask,
    status: correct ? 'correct' : 'wrong',
    message: correct ? messages.directionCorrect(actual) : messages.directionWrong,
    options,
  });
}

/**
 * Checks a structured `AnswerValue` (`check: 'direction'`) against a direction task.
 * Both `task` and `answer` are validated with contract zod schemas at the boundary.
 */
export function checkDirection(
  task: DirectionTask,
  answer: DirectionAnswer,
  options?: CheckOptions,
): Verdict {
  const parsedTask = parseCheckableTask(task);
  if (parsedTask.check !== 'direction') {
    throw new TypeError(`Expected a "direction" task, received "${parsedTask.check}".`);
  }
  const parsedAnswer = AnswerValue.parse(answer);
  if (parsedAnswer.check !== 'direction') {
    throw new TypeError(`Expected a "direction" answer, received "${parsedAnswer.check}".`);
  }
  return evaluateDirection(parsedTask, parsedAnswer.value, options);
}
