// Local checker for single-choice tasks (`choice`).
// Rule: current `@tutor/contracts` supports only a single `expectedAnswer.optionId` and a single
// `AnswerValue.optionId`, with no multi-select or partial credit flag. Therefore:
// - matching option id -> `correct`;
// - unknown option id (not in `task.options`) -> `wrong` with an explicit comment;
// - any other offered option id -> `wrong` (without leaking the expected option).
// Multi-correct / partial credit requires a follow-up `contract-change` (see CHECK-01 report).
import { AnswerValue } from '@tutor/contracts';
import type { Verdict } from '@tutor/contracts';
import { verdictMessages } from './messages.js';
import { buildCodeVerdict, parseCheckableTask } from './types.js';
import type { CheckOptions, ChoiceTask } from './types.js';

export type ChoiceAnswer = Extract<AnswerValue, { check: 'choice' }>;

/** Evaluates an already-validated choice task and chosen option id. */
export function evaluateChoice(
  parsedTask: ChoiceTask,
  chosenId: string,
  options?: CheckOptions,
): Verdict {
  const messages = verdictMessages(options?.language);
  const knownOption = parsedTask.options.some((option) => option.id === chosenId);
  if (!knownOption) {
    return buildCodeVerdict({
      task: parsedTask,
      status: 'wrong',
      message: messages.choiceUnknownOption,
      options,
    });
  }
  const correct = chosenId === parsedTask.expectedAnswer.optionId;
  return buildCodeVerdict({
    task: parsedTask,
    status: correct ? 'correct' : 'wrong',
    message: correct ? messages.choiceCorrect : messages.choiceWrong,
    options,
  });
}

/**
 * Checks a structured `AnswerValue` (`check: 'choice'`) against a choice task.
 * Both `task` and `answer` are validated with contract zod schemas at the boundary.
 */
export function checkChoice(
  task: ChoiceTask,
  answer: ChoiceAnswer,
  options?: CheckOptions,
): Verdict {
  const parsedTask = parseCheckableTask(task);
  if (parsedTask.check !== 'choice') {
    throw new TypeError(`Expected a "choice" task, received "${parsedTask.check}".`);
  }
  const parsedAnswer = AnswerValue.parse(answer);
  if (parsedAnswer.check !== 'choice') {
    throw new TypeError(`Expected a "choice" answer, received "${parsedAnswer.check}".`);
  }
  return evaluateChoice(parsedTask, parsedAnswer.optionId, options);
}
