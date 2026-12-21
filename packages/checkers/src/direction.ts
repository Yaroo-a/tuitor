// Local checker for curve-shift direction tasks (`direction`).
// Handles `none` explicitly as its own valid shift outcome.
// Wrong verdicts do not reveal the expected direction (hint-ladder rule in docs/SPEC.md).
import { AnswerValue } from '@tutor/contracts';
import type { ShiftDirection, Verdict } from '@tutor/contracts';
import { buildCodeVerdict, parseCheckableTask } from './types.js';
import type { CheckOptions, DirectionTask } from './types.js';

export type DirectionAnswer = Extract<AnswerValue, { check: 'direction' }>;

const NEUTRAL_WRONG_SUMMARY = 'Напрямок неправильний. Спробуй ще раз або візьми підказку.';

const DIRECTION_LABELS_UK: Record<ShiftDirection, string> = {
  left: 'ліворуч',
  right: 'праворуч',
  up: 'вгору',
  down: 'вниз',
  none: 'без зміщення',
};

/** Evaluates an already-validated direction task and answer value. */
export function evaluateDirection(
  parsedTask: DirectionTask,
  actual: ShiftDirection,
  options?: CheckOptions,
): Verdict {
  const expected = parsedTask.expectedAnswer.value;

  if (!parsedTask.directions.includes(actual)) {
    return buildCodeVerdict({
      task: parsedTask,
      status: 'wrong',
      summary: 'Обраний напрямок відсутній серед запропонованих.',
      comments: [
        {
          text: `Напрямок «${DIRECTION_LABELS_UK[actual]}» не входить до варіантів цієї задачі.`,
        },
      ],
      frameId: options?.frameId,
      hintLevel: options?.hintLevel,
    });
  }

  if (actual === expected) {
    return buildCodeVerdict({
      task: parsedTask,
      status: 'correct',
      summary:
        expected === 'none'
          ? 'Правильно: крива не зміщується.'
          : `Правильно: напрямок «${DIRECTION_LABELS_UK[expected]}».`,
      frameId: options?.frameId,
      hintLevel: options?.hintLevel,
    });
  }

  return buildCodeVerdict({
    task: parsedTask,
    status: 'wrong',
    summary: NEUTRAL_WRONG_SUMMARY,
    frameId: options?.frameId,
    hintLevel: options?.hintLevel,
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
