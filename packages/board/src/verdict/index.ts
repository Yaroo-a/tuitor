export {
  VerdictFrameView,
  VerdictOverlay,
  type VerdictFrameViewProps,
  type VerdictOverlayProps,
} from './VerdictOverlay';
export {
  MIN_VERDICT_REGION_PX,
  VERDICT_BADGE_PX,
  VERDICT_PANEL_GAP_PX,
  VERDICT_PANEL_MAX_BOARD_SHARE,
  VERDICT_PANEL_MAX_HEIGHT_PX,
  VERDICT_PANEL_MAX_WIDTH_PX,
  VERDICT_PANEL_MIN_WIDTH_PX,
  VERDICT_PANEL_VISIBLE_COMMENTS,
  computeVerdictPanelRect,
  computeVerdictRegionLayout,
  normalizeVerdictRegion,
  verdictPanelToSceneRect,
  verdictRegionToContainerRect,
  verdictRegionToSceneRect,
  type ClampedNormalizedRegion,
  type VerdictBadgeAnchor,
  type VerdictPanelRect,
  type VerdictPanelSize,
  type VerdictRegionLayout,
} from './geometry';
export {
  DEFAULT_VERDICT_LABELS,
  resolveVerdictLabels,
  type PartialVerdictLabels,
  type VerdictLabels,
} from './labels';
export {
  computeAnswerFingerprint,
  parseVerdictInput,
  reconcileVerdicts,
  type FingerprintElement,
  type ParsedVerdictTarget,
  type VerdictEntry,
} from './state';
