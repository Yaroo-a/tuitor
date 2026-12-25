export { AnswerFramesOverlay, type AnswerFramesOverlayProps } from './AnswerFramesOverlay';
export { InkIndex, type InkElement, type InkUpdate } from './ink-index';
export {
  STUDENT_ANSWER_ELEMENT_TYPES,
  bboxOverlapsRect,
  strokeInkInRect,
  isBoundText,
  isElementInFrameSnapshot,
  isStudentAnswerContentInFrame,
  isStudentAnswerMarkInFrame,
  isStudentStrokeInFrame,
  sceneRectToContainerRect,
  type FrameBounds,
  type SceneElementBounds,
  type ViewportTransform,
} from './geometry';
export {
  DEFAULT_ANSWER_FRAME_LABELS,
  resolveAnswerFrameLabels,
  type AnswerFrameLabels,
  type PartialAnswerFrameLabels,
} from './labels';
export {
  NUMBER_RAW_MAX_LENGTH,
  buildNumberAnswerValue,
  parseAnswerNumber,
  type NumberParseErrorReason,
  type NumberParseResult,
} from './number';
export {
  EMPTY_ANSWER_STATE,
  answerPrimitiveKey,
  asAnswerPrimitive,
  buildCheckPayload,
  canSubmitAnswer,
  createEmptyAnswerState,
  reconcileAnswerStates,
  type AnswerCheckPayload,
  type AnswerFrameState,
  type OnCheckCallback,
  type SubmitCheckContext,
} from './state';
