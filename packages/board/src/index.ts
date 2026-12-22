// @tutor/board — board-engine: Excalidraw board, tutor layer, pen add-on, BoardApi facade.
// asset-path must be evaluated before Excalidraw registers its fonts (ESM evaluation order).
import './asset-path';
// Zod without eval-based JIT: hosts run the board under a CSP without 'unsafe-eval'.
import './csp';

export {
  Board,
  BoardMainMenu,
  UI_OPTIONS,
  type BoardHandle,
  type BoardProps,
  type BoardTheme,
} from './Board';
export { createBoardApi, type BoardEngine, type ExtendedBoardApi } from './api';
export {
  BoardController,
  SNAPSHOT_SCALE,
  type BoardControllerOptions,
  type ExcalidrawHost,
  type GuardStats,
} from './controller';
export {
  BUILTIN_CURVES,
  CURVE_AXIS_FONT_SIZE,
  CURVE_COLORS,
  CURVE_LABEL_FONT_SIZE,
  CURVE_TITLE_FONT_SIZE,
  CurveAnimator,
  CurveRegistry,
  DEFAULT_CURVE_ANIMATION_MS,
  DEFAULT_CURVE_SIZE,
  axesArrowheads,
  axesPolylinePoints,
  buildCurveSkeletons,
  createBrowserScheduler,
  createCurveRegistry,
  curveElementIds,
  defaultCurveCatalog,
  evaluateSeriesDataPoint,
  formulaShifts,
  linearElementGeometry,
  plotArea,
  resolveSeriesStyle,
  sampleSeriesDataPoints,
  seriesLabelOffset,
  seriesPointsInPlot,
  shiftAt,
  validateCurveDef,
  type AnimationScheduler,
  type BuildCurveSkeletonsOptions,
  type CatalogValidationIssue,
  type CurveAnimationSpec,
  type CurveAnimatorCallbacks,
  type CurveCatalog,
  type CurveDef,
  type CurveFormula,
  type CurveSeriesDef,
  type CurveStrokeStyle,
  type CurveStyle,
  type CurveTutorPart,
  type LinearGeometry,
  type PlotArea,
  type Point2D,
  type ShiftMode,
} from './curves';
export {
  BOARD_API_ERROR_CODES,
  BoardApiError,
  isBoardApiError,
  type BoardApiErrorCode,
} from './errors';
export { installPenAddon, type PenAddon, type PenStats } from './pen/addon';
export {
  ADR_0001_SMOOTHING_PARAMS,
  EXCALIDRAW_FREEDRAW_PARAMS,
  FAKE_PRESSURES,
  MIN_SAMPLE_DISTANCE_PX,
  clampPressure,
  detectStrokeInput,
  isFakePressure,
  minDistanceInScene,
  type StrokeInputKind,
} from './pen/config';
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
