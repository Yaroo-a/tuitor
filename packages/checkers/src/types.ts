// Shared types, defaults, and boundary helpers for local code checkers (CHECK-01).
// Pure ES2023 module: no Node/DOM globals, no model calls.
import { HintLevel, MicroTask, ReviewItem, Verdict } from '@tutor/contracts';
import type {
  BoardElementId,
  ChoiceMicroTask,
  ChoiceReviewItem,
  DirectionMicroTask,
  DirectionReviewItem,
  FreehandMicroTask,
  FreehandReviewItem,
  Language,
  NumberMicroTask,
  NumberReviewItem,
  VerdictStatus,
} from '@tutor/contracts';
import type { VerdictMessage } from './messages.js';

/**
 * Fallback relative tolerance used only when a numeric task does not provide `tolerance` (0.1%).
 * Task authors must always set an explicit `tolerance` on numeric tasks.
 */
export const DEFAULT_RELATIVE_TOLERANCE = 1e-3;

/**
 * Fallback absolute tolerance floor used only when a numeric task does not provide `tolerance`
 * and `expectedAnswer.value === 0`.
 * Task authors must always set an explicit `tolerance` on numeric tasks.
 */
export const DEFAULT_ABSOLUTE_TOLERANCE = 1e-9;

export type NumberTask = NumberMicroTask | NumberReviewItem;
export type DirectionTask = DirectionMicroTask | DirectionReviewItem;
export type ChoiceTask = ChoiceMicroTask | ChoiceReviewItem;
export type FreehandTask = FreehandMicroTask | FreehandReviewItem;

/** Any task accepted by local checkers: a lesson `MicroTask` or a spaced-review `ReviewItem`. */
export type CheckableTask = MicroTask | ReviewItem;

/** Optional metadata passed to local checkers. */
export interface CheckOptions {
  /** Answer frame id copied onto the resulting `Verdict` or `NeedsModelResult`. */
  readonly frameId?: BoardElementId;
  /** Hint depth already shown to the student, used to compute `nextHintAvailable`. */
  readonly hintLevel?: HintLevel;
  /**
   * Language of the verdict text: the tutor language of the lesson. Defaults to
   * `DEFAULT_VERDICT_LANGUAGE`. It never affects grading or number parsing.
   */
  readonly language?: Language;
  /**
   * Override fallback relative tolerance (used only when the task has no explicit `tolerance`).
   * Task authors must always set `tolerance` explicitly. Must be finite and >= 0.
   * Defaults to `DEFAULT_RELATIVE_TOLERANCE`.
   */
  readonly defaultRelativeTolerance?: number;
  /**
   * Override fallback absolute tolerance floor for `expectedAnswer.value === 0`
   * (used only when the task has no explicit `tolerance`).
   * Task authors must always set `tolerance` explicitly. Must be finite and >= 0.
   * Defaults to `DEFAULT_ABSOLUTE_TOLERANCE`.
   */
  readonly defaultAbsoluteTolerance?: number;
}

/** Returned by `checkAnswer` for code-checked tasks (`number`, `direction`, `choice`). */
export interface CodeVerdictResult {
  readonly kind: 'verdict';
  readonly verdict: Verdict;
}

/**
 * Returned by `checkAnswer` for `freehand` tasks instead of a `Verdict`, so callers route
 * the answer-frame snapshot to the model (`submit_verdict`).
 */
export interface NeedsModelResult {
  readonly kind: 'needs_model';
  readonly taskId: CheckableTask['id'];
  readonly frameId?: BoardElementId;
  readonly check: 'freehand';
  readonly reason: 'freehand_requires_model';
  readonly rubric?: string;
}

/** Result of dispatching any `MicroTask` or `ReviewItem` through `checkAnswer`. */
export type CheckResult = CodeVerdictResult | NeedsModelResult;

const HINT_RANK: Record<HintLevel, number> = {
  none: 0,
  hint: 1,
  direction: 2,
  solved_step: 3,
};

/** Validates a task against `MicroTask` or `ReviewItem` contract zod schemas using `safeParse`. */
export function parseCheckableTask(task: unknown): CheckableTask {
  const microResult = MicroTask.safeParse(task);
  if (microResult.success) {
    return microResult.data;
  }
  const reviewResult = ReviewItem.safeParse(task);
  if (reviewResult.success) {
    return reviewResult.data;
  }
  const reviewOnlyUnrecognized =
    reviewResult.error.issues.length > 0 &&
    reviewResult.error.issues.every((issue) => issue.code === 'unrecognized_keys');
  throw reviewOnlyUnrecognized ? reviewResult.error : microResult.error;
}

/** Type guard narrowing a `CheckResult` to `NeedsModelResult`. */
export function isNeedsModel(result: CheckResult): result is NeedsModelResult {
  return result.kind === 'needs_model';
}

function computeNextHintAvailable(
  task: CheckableTask,
  status: VerdictStatus,
  currentHintLevel?: HintLevel,
): boolean | undefined {
  if (ReviewItem.safeParse(task).success) {
    return undefined;
  }
  if (status === 'correct') {
    return false;
  }
  const hints = 'hints' in task ? (task.hints ?? []) : [];
  if (hints.length === 0) {
    return false;
  }
  const currentRank = currentHintLevel !== undefined ? HINT_RANK[currentHintLevel] : 0;
  return hints.some((step) => HINT_RANK[step.level] > currentRank);
}

/**
 * Builds and validates a code-checked contract `Verdict`.
 * Local checkers never attach `region` coordinates and always set `checkedBy: 'code'`.
 */
export function buildCodeVerdict(params: {
  task: CheckableTask;
  status: VerdictStatus;
  message: VerdictMessage;
  options?: CheckOptions | undefined;
}): Verdict {
  const { message, options } = params;
  const hintLevel =
    options?.hintLevel !== undefined ? HintLevel.parse(options.hintLevel) : undefined;
  const nextHintAvailable = computeNextHintAvailable(params.task, params.status, hintLevel);
  const candidate: Verdict = {
    taskId: params.task.id,
    status: params.status,
    summary: message.summary,
    checkedBy: 'code',
    ...(options?.frameId !== undefined ? { frameId: options.frameId } : {}),
    ...(message.comment !== undefined ? { comments: [{ text: message.comment }] } : {}),
    ...(nextHintAvailable !== undefined ? { nextHintAvailable } : {}),
  };
  return Verdict.parse(candidate);
}
