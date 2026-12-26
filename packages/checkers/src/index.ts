// @tutor/checkers — learning-engine: local pure, deterministic answer checkers (CHECK-01).
export { checkAnswer, routeFreehand } from './check.js';
export { checkChoice } from './choice.js';
export type { ChoiceAnswer } from './choice.js';
export { checkDirection } from './direction.js';
export type { DirectionAnswer } from './direction.js';
export { DEFAULT_VERDICT_LANGUAGE, VERDICT_MESSAGES } from './messages.js';
export type { VerdictMessage, VerdictMessages } from './messages.js';
export {
  checkNumber,
  checkNumberInput,
  isWithinTolerance,
  normalizeUnit,
  parseNumberInput,
  resolveNumberTolerance,
} from './number.js';
export type {
  NumberAnswer,
  NumberParseFailureReason,
  NumberParseResult,
  ResolvedTolerance,
} from './number.js';
export {
  DEFAULT_ABSOLUTE_TOLERANCE,
  DEFAULT_RELATIVE_TOLERANCE,
  isNeedsModel,
  parseCheckableTask,
} from './types.js';
export type {
  CheckOptions,
  CheckResult,
  CheckableTask,
  ChoiceTask,
  CodeVerdictResult,
  DirectionTask,
  FreehandTask,
  NeedsModelResult,
  NumberTask,
} from './types.js';
