// Dispatcher for local answer checkers (CHECK-01).
// Validates tasks and structured answers against `@tutor/contracts` zod schemas at the boundary.
// `freehand` tasks are never graded locally and return a typed `NeedsModelResult` so callers
// route them to the model (`submit_verdict`).
import { AnswerValue, BoardElementId } from '@tutor/contracts';
import { evaluateChoice } from './choice.js';
import { evaluateDirection } from './direction.js';
import { evaluateNumber } from './number.js';
import { parseCheckableTask } from './types.js';
import type {
  CheckOptions,
  CheckResult,
  CheckableTask,
  FreehandTask,
  NeedsModelResult,
} from './types.js';

function buildNeedsModel(
  parsedTask: FreehandTask,
  options?: Pick<CheckOptions, 'frameId'>,
): NeedsModelResult {
  const frameId =
    options?.frameId !== undefined ? BoardElementId.parse(options.frameId) : undefined;
  const rubric = 'rubric' in parsedTask ? parsedTask.rubric : undefined;
  return {
    kind: 'needs_model',
    taskId: parsedTask.id,
    check: 'freehand',
    reason: 'freehand_requires_model',
    ...(frameId !== undefined ? { frameId } : {}),
    ...(rubric !== undefined ? { rubric } : {}),
  };
}

/** Produces the typed routing result indicating a `freehand` task must be graded by the model. */
export function routeFreehand(
  task: FreehandTask,
  options?: Pick<CheckOptions, 'frameId'>,
): NeedsModelResult {
  const parsedTask = parseCheckableTask(task);
  if (parsedTask.check !== 'freehand') {
    throw new TypeError(`Expected a "freehand" task, received "${parsedTask.check}".`);
  }
  return buildNeedsModel(parsedTask, options);
}

/**
 * Dispatches a `MicroTask` or `ReviewItem` to its local checker.
 * - For `freehand`: returns `{ kind: 'needs_model', ... }` (accepts `null`/`undefined` answer).
 * - For `number`, `direction`, `choice`: validates `answer` with `AnswerValue` and returns
 *   `{ kind: 'verdict', verdict }`.
 */
export function checkAnswer(
  task: CheckableTask,
  answer?: AnswerValue | null,
  options?: CheckOptions,
): CheckResult {
  const parsedTask = parseCheckableTask(task);

  if (parsedTask.check === 'freehand') {
    if (answer !== undefined && answer !== null) {
      throw new TypeError(
        `Freehand task "${parsedTask.id}" does not accept a structured AnswerValue.`,
      );
    }
    return buildNeedsModel(parsedTask, options);
  }

  const parsedAnswer = AnswerValue.parse(answer);
  if (parsedTask.check === 'number') {
    if (parsedAnswer.check !== 'number') {
      throw new TypeError(
        `Answer type "${parsedAnswer.check}" does not match task type "${parsedTask.check}".`,
      );
    }
    return {
      kind: 'verdict',
      verdict: evaluateNumber(parsedTask, parsedAnswer.value, options),
    };
  }

  if (parsedTask.check === 'direction') {
    if (parsedAnswer.check !== 'direction') {
      throw new TypeError(
        `Answer type "${parsedAnswer.check}" does not match task type "${parsedTask.check}".`,
      );
    }
    return {
      kind: 'verdict',
      verdict: evaluateDirection(parsedTask, parsedAnswer.value, options),
    };
  }

  if (parsedAnswer.check !== 'choice') {
    throw new TypeError(
      `Answer type "${parsedAnswer.check}" does not match task type "${parsedTask.check}".`,
    );
  }
  return {
    kind: 'verdict',
    verdict: evaluateChoice(parsedTask, parsedAnswer.optionId, options),
  };
}
