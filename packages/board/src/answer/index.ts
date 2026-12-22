export { AnswerFramesOverlay, type AnswerFramesOverlayProps } from './AnswerFramesOverlay';
export {
  bboxOverlapsRect,
  isElementInFrameSnapshot,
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
  buildNumberAnswerValue,
  parseNumberInput,
  type NumberParseErrorReason,
  type NumberParseResult,
} from './number';
export {
  EMPTY_ANSWER_STATE,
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
