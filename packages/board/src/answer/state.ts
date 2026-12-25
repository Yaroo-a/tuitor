// Pure state, enabled-rule, payload, and lifecycle helpers for answer frames (BOARD-06).
// No DOM, no Excalidraw imports — unit-tested in Node.
//
// Note: confidence is kept strictly in controller state and sent only in `onCheck` payloads.
// It is never placed on the canvas or included in `FrameSnapshot` PNGs.
import type {
  AnswerFramePrimitive,
  AnswerValue,
  BoardElement,
  Confidence,
  LessonCheckRequest,
} from '@tutor/contracts';
import type { NumberParseErrorReason, NumberParseResult } from './number';

/** Payload passed to `onCheck` (matches `LessonCheckRequest` minus `lessonId`). */
export type AnswerCheckPayload = Omit<LessonCheckRequest, 'lessonId'>;

/** Host callback invoked when the student submits an answer frame for checking. */
export type OnCheckCallback = (payload: AnswerCheckPayload) => void | Promise<void>;

/** Per-frame input state stored by `BoardController`, keyed by answer frame id. */
export interface AnswerFrameState {
  /** Self-reported confidence level; `null` until explicitly chosen (no default). */
  readonly confidence: Confidence | null;
  /** Raw text in the `number` input (kept verbatim even when empty, ambiguous, or invalid). */
  readonly rawNumber: string;
  /** Parse status of `rawNumber`. */
  readonly numberStatus: NumberParseResult['status'];
  /** Parse error reason when `numberStatus === 'invalid'`. */
  readonly numberError: NumberParseErrorReason | null;
  /** Validated structured answer value, or `null` when missing/invalid/freehand. */
  readonly value: AnswerValue | null;
}

export const EMPTY_ANSWER_STATE: AnswerFrameState = {
  confidence: null,
  rawNumber: '',
  numberStatus: 'empty',
  numberError: null,
  value: null,
};

export function createEmptyAnswerState(): AnswerFrameState {
  return { ...EMPTY_ANSWER_STATE };
}

export interface SubmitCheckContext {
  readonly primitive: AnswerFramePrimitive;
  readonly state: AnswerFrameState;
  /** Number of counted student answer marks inside the answer frame. */
  readonly answerMarkCount: number;
  /**
   * Whether Excalidraw is currently editing a text element (`appState.editingTextElement`).
   * While active, `freehand` submission stays disabled until text is committed to the scene so
   * snapshots and fingerprints never capture uncommitted or stale text.
   */
  readonly isEditingText?: boolean | undefined;
  /** Host-controlled pending flag. */
  readonly pending: boolean;
  /** Internal in-flight guard while an async `onCheck` promise has not settled. */
  readonly inFlight?: boolean | undefined;
}

/** Where the confidence selector and «Перевір» button are rendered (BOARD-15). */
export type CheckControlsMode = 'frame' | 'host';

/** Optional overrides passed to `submitCheck` (e.g. confidence chosen in the host chat UI). */
export interface SubmitCheckOptions {
  /**
   * Explicit confidence level for this submission. Does not mutate the frame's stored confidence.
   * When omitted, the frame's stored confidence is required (except in `checkControls: 'host'`
   * mode where `BoardHandle.submitCheck` always refuses calls without explicit confidence).
   */
  readonly confidence?: Confidence | undefined;
}

/** Stable snapshot describing the current answerable frame for host UI (`useSyncExternalStore`). */
export interface AnswerStatus {
  readonly frameId: string;
  /** True when the student has a valid answer and submission is not blocked by pending/editing. */
  readonly ready: boolean;
  /** True while a check request is pending or in flight for `frameId`. */
  readonly pending: boolean;
}

/**
 * Whether the student has entered an answer that can be submitted, ignoring confidence.
 * Blocked while `pending`, `inFlight`, or while editing text in a `freehand` frame.
 */
export function canSubmitAnswerWithoutConfidence(ctx: SubmitCheckContext): boolean {
  if (ctx.pending || ctx.inFlight) return false;
  const { primitive, state, answerMarkCount } = ctx;
  if (primitive.check === 'freehand') {
    if (ctx.isEditingText) return false;
    return answerMarkCount > 0;
  }
  const value = state.value;
  if (!value) return false;
  if (primitive.check === 'number') {
    return value.check === 'number' && state.numberStatus === 'valid';
  }
  if (primitive.check === 'direction') {
    return value.check === 'direction' && primitive.directions.includes(value.value);
  }
  if (value.check !== 'choice') return false;
  const optionId = value.optionId;
  return primitive.options.some((o) => o.id === optionId);
}

/**
 * Enabled rule for the «Перевір» button and hotkey submit:
 * - Blocked while `pending` or `inFlight`.
 * - Requires an explicit confidence level (`confident` | `unsure` | `guessing`).
 * - For `freehand`: blocked while `isEditingText` is true; otherwise requires at least one
 *   counted student answer mark (stroke, text, line, arrow, or shape) inside the frame.
 * - For structured checks (`number`, `direction`, `choice`): requires a valid matching value
 *   (and for `number`, `numberStatus === 'valid'`).
 */
export function canSubmitAnswer(ctx: SubmitCheckContext): boolean {
  if (ctx.state.confidence === null) return false;
  return canSubmitAnswerWithoutConfidence(ctx);
}

/**
 * Build the `onCheck` payload when submission is allowed; otherwise return `null`.
 * Confidence stays mandatory: either `options.confidence` or `ctx.state.confidence` must be set.
 */
export function buildCheckPayload(
  frameId: string,
  ctx: SubmitCheckContext,
  options?: SubmitCheckOptions,
): AnswerCheckPayload | null {
  const confidence = options?.confidence ?? ctx.state.confidence;
  if (confidence === null || !canSubmitAnswerWithoutConfidence(ctx)) return null;
  return {
    frameId,
    taskId: ctx.primitive.answer,
    confidence,
    answer: ctx.primitive.check === 'freehand' ? null : ctx.state.value,
  };
}

/** Narrow a tutor `BoardElement` to an `AnswerFramePrimitive`. */
export function asAnswerPrimitive(el: BoardElement | undefined): AnswerFramePrimitive | null {
  if (!el || !('answer' in el.primitive)) return null;
  return el.primitive;
}

/** Everything that defines the question of an answer frame: task, check type, unit, options. */
export function answerPrimitiveKey(primitive: AnswerFramePrimitive): string {
  return JSON.stringify([
    primitive.answer,
    primitive.check,
    primitive.check === 'number' ? (primitive.unit ?? null) : null,
    primitive.check === 'direction' ? primitive.directions : null,
    primitive.check === 'choice' ? primitive.options.map((o) => [o.id, o.label]) : null,
  ]);
}

/**
 * Reconcile stored answers with the current tutor document. `keys` is the caller's record of the
 * question each answer frame asked last time and is updated in place. A frame that now asks
 * something else (another `taskId`, check type, unit or options) loses its answer *and*
 * confidence: the student never gave them for this question. Removed frames lose their state.
 */
export function reconcileAnswerStates(
  states: Map<string, AnswerFrameState>,
  keys: Map<string, string>,
  elements: readonly BoardElement[],
): { readonly added: readonly string[]; readonly reset: readonly string[] } {
  const current = new Map<string, string>();
  for (const el of elements) {
    const p = asAnswerPrimitive(el);
    if (p) current.set(el.id, answerPrimitiveKey(p));
  }

  const added: string[] = [];
  const reset: string[] = [];
  for (const id of [...keys.keys()]) {
    if (!current.has(id)) keys.delete(id);
  }
  for (const id of [...states.keys()]) {
    if (!current.has(id)) states.delete(id);
  }
  for (const [id, key] of current) {
    const previous = keys.get(id);
    if (previous === undefined) added.push(id);
    else if (previous !== key) {
      states.delete(id);
      reset.push(id);
    }
    keys.set(id, key);
  }
  return { added, reset };
}
