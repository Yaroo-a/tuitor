export {
  CurveAnimator,
  DEFAULT_CURVE_ANIMATION_MS,
  createBrowserScheduler,
  type AnimationScheduler,
  type CurveAnimationSpec,
  type CurveAnimatorCallbacks,
} from './animator';
export {
  BUILTIN_CURVES,
  CURVE_COLORS,
  CurveRegistry,
  createCurveRegistry,
  defaultCurveCatalog,
  validateCurveDef,
} from './catalog';
export {
  CURVE_AXIS_FONT_SIZE,
  CURVE_LABEL_FONT_SIZE,
  CURVE_TITLE_FONT_SIZE,
  DEFAULT_CURVE_SIZE,
  buildCurveSkeletons,
  type BuildCurveSkeletonsOptions,
  type CurveTutorPart,
} from './render';
export {
  axesArrowheads,
  axesPolylinePoints,
  curveElementIds,
  evaluateSeriesDataPoint,
  formulaShifts,
  linearElementGeometry,
  plotArea,
  resolveSeriesStyle,
  sampleSeriesDataPoints,
  seriesLabelOffset,
  seriesPointsInPlot,
  shiftAt,
  type LinearGeometry,
  type PlotArea,
  type Point2D,
} from './sample';
export type {
  CatalogValidationIssue,
  CurveCatalog,
  CurveDef,
  CurveFormula,
  CurveSeriesDef,
  CurveStrokeStyle,
  CurveStyle,
  ShiftMode,
} from './types';
