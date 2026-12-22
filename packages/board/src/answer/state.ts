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
  /** Number of student ink strokes inside the answer frame. */
  readonly strokeCount: number;
  /** Host-controlled pending flag. */
  readonly pending: boolean;
  /** Internal in-flight guard while an async `onCheck` promise has not settled. */
  readonly inFlight?: boolean | undefined;
}

/**
 * Enabled rule for the «Перевір» button and hotkey submit:
 * - Blocked while `pending` or `inFlight`.
 * - Requires an explicit confidence level (`confident` | `unsure` | `guessing`).
 * - For `freehand`: requires at least one student stroke inside the frame.
 * - For structured checks (`number`, `direction`, `choice`): requires a valid matching value
 *   (and for `number`, `numberStatus === 'valid'`).
 */
export function canSubmitAnswer(ctx: SubmitCheckContext): boolean {
  if (ctx.pending || ctx.inFlight) return false;
  if (ctx.state.confidence === null) return false;
  const { primitive, state, strokeCount } = ctx;
  if (primitive.check === 'freehand') {
    return strokeCount > 0;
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

/** Build the `onCheck` payload when `canSubmitAnswer(ctx)` is true; otherwise return `null`. */
export function buildCheckPayload(
  frameId: string,
  ctx: SubmitCheckContext,
): AnswerCheckPayload | null {
  if (!canSubmitAnswer(ctx) || ctx.state.confidence === null) return null;
  return {
    frameId,
    taskId: ctx.primitive.answer,
    confidence: ctx.state.confidence,
    answer: ctx.primitive.check === 'freehand' ? null : ctx.state.value,
  };
}

/** Narrow a tutor `BoardElement` to an `AnswerFramePrimitive`. */
export function asAnswerPrimitive(el: BoardElement | undefined): AnswerFramePrimitive | null {
  if (!el || !('answer' in el.primitive)) return null;
  return el.primitive;
}

/**
 * Reconcile stored answer states with the current tutor document:
 * - Deletes state for any answer frame no longer present in the document.
 * - Keeps state unchanged for surviving frames whose check type and selected value remain valid.
 * - Clears incompatible value fields (preserving `confidence`) when `update` changes a frame's
 *   check type or removes a previously selected direction/choice option.
 */
export function reconcileAnswerStates(
  states: Map<string, AnswerFrameState>,
  elements: readonly BoardElement[],
): boolean {
  const current = new Map<string, AnswerFramePrimitive>();
  for (const el of elements) {
    const p = asAnswerPrimitive(el);
    if (p) current.set(el.id, p);
  }

  let changed = false;
  for (const id of [...states.keys()]) {
    const primitive = current.get(id);
    if (!primitive) {
      states.delete(id);
      changed = true;
      continue;
    }
    const state = states.get(id)!;
    if (primitive.check === 'freehand') {
      if (state.value !== null || state.rawNumber !== '' || state.numberStatus !== 'empty') {
        states.set(id, {
          ...createEmptyAnswerState(),
          confidence: state.confidence,
        });
        changed = true;
      }
      continue;
    }
    if (primitive.check === 'number') {
      if (state.value !== null && state.value.check !== 'number') {
        states.set(id, {
          ...createEmptyAnswerState(),
          confidence: state.confidence,
        });
        changed = true;
      }
      continue;
    }
    if (primitive.check === 'direction') {
      const stillValid =
        state.value === null ||
        (state.value.check === 'direction' && primitive.directions.includes(state.value.value));
      if (!stillValid || state.rawNumber !== '' || state.numberStatus !== 'empty') {
        states.set(id, {
          ...createEmptyAnswerState(),
          confidence: state.confidence,
          value: stillValid ? state.value : null,
        });
        changed = true;
      }
      continue;
    }
    // choice
    const value = state.value;
    let stillValid = false;
    if (value === null) {
      stillValid = true;
    } else if (value.check === 'choice') {
      const optionId = value.optionId;
      stillValid = primitive.options.some((o) => o.id === optionId);
    }
    if (!stillValid || state.rawNumber !== '' || state.numberStatus !== 'empty') {
      states.set(id, {
        ...createEmptyAnswerState(),
        confidence: state.confidence,
        value: stillValid ? value : null,
      });
      changed = true;
    }
  }
  return changed;
}
