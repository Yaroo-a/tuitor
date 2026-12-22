// @tutor/board — board-engine: Excalidraw board, tutor layer, pen add-on, BoardApi facade.
// asset-path must be evaluated before Excalidraw registers its fonts (ESM evaluation order).
import './asset-path';

export {
  Board,
  BoardMainMenu,
  UI_OPTIONS,
  type BoardHandle,
  type BoardProps,
  type BoardTheme,
} from './Board';
export { createBoardApi, type BoardEngine } from './api';
export {
  BoardController,
  SNAPSHOT_SCALE,
  type ExcalidrawHost,
  type GuardStats,
} from './controller';
export {
  BOARD_API_ERROR_CODES,
  BoardApiError,
  isBoardApiError,
  type BoardApiErrorCode,
} from './errors';
export { installPenAddon, type PenAddon, type PenStats } from './pen/addon';
export {
  DEFAULT_LAYOUT_OPTIONS,
  contains,
  fitToContentWidth,
  groupBoardElements,
  layout,
  layoutFromBoardElements,
  overlaps,
  relayout,
  resolveLayoutOptions,
  sanitizeSize,
  shiftRect,
  unionRect,
  type AnswerPlacement,
  type LayoutAnswerFrameInput,
  type LayoutChange,
  type LayoutElement,
  type LayoutFrameInput,
  type LayoutOptions,
  type LayoutResult,
  type MeasureFn,
  type Point,
  type Rect,
  type ResolvedLayoutOptions,
  type RowMetrics,
  type Size,
} from './layout';
export { SUPPORTED_KINDS, TutorDocument } from './tutor/document';
export { guardTutor, isTutor, semanticKey } from './tutor/guard';
export {
  ANSWER_TITLE,
  LATEX_ERROR_PREFIX,
  buildTutorScene,
  type BuildTutorSceneOptions,
  type SceneWarning,
  type TutorSceneSpec,
} from './tutor/scene';
