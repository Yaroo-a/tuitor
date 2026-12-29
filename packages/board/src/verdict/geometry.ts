// Pure region-to-scene/screen geometry helpers for the verdict overlay (BOARD-07).
// No DOM, no Excalidraw imports — unit-tested in Node.
//
// `VerdictRegion` (QUESTIONS п.18) is normalized `[0..1]` on the exact answer-frame rectangle
// without padding, matching `snapshotFrame(id)` PNGs.
import type { VerdictRegion } from '@tutor/contracts';
import { sceneRectToContainerRect, type ViewportTransform } from '../answer/geometry';
import type { Rect } from '../layout';

/** Minimum rendered width/height (CSS px) so tiny regions stay visible without hiding the frame. */
export const MIN_VERDICT_REGION_PX = 14;
/** Badge diameter hint (CSS px) used to keep index labels inside frame edges. */
export const VERDICT_BADGE_PX = 18;
/** Vertical gap (CSS px) between the answer frame bottom edge and the verdict panel. */
export const VERDICT_PANEL_GAP_PX = 6;
/** Maximum panel width (CSS px) so long comments never sprawl across the whole board. */
export const VERDICT_PANEL_MAX_WIDTH_PX = 440;
/** Minimum panel width (CSS px) so narrow frames at low zoom stay readable. */
export const VERDICT_PANEL_MIN_WIDTH_PX = 240;
/** Maximum rendered panel height (CSS px) so even 20 long comments stay compact. */
export const VERDICT_PANEL_MAX_HEIGHT_PX = 220;
/**
 * Maximum number of comments displayed visually in the compact panel. All comments stay in the
 * DOM `<ol>` in order so assistive technology can read every comment in full.
 */
export const VERDICT_PANEL_VISIBLE_COMMENTS = 3;
/** Room (CSS px) between the panel and the next frame, whose title stands above its edge. */
export const VERDICT_PANEL_CLEARANCE_PX = 28;
/** The least height of the panel: its header with the status and the button. */
export const VERDICT_PANEL_MIN_HEIGHT_PX = 30;
/** Panel height kept free before the next step if the verdict has not come yet. */
export const VERDICT_PANEL_EXPECTED_HEIGHT_PX = 130;
/** Maximum share of a 1280×860 visible board the compact verdict panel may cover (`440×220`). */
export const VERDICT_PANEL_MAX_BOARD_SHARE = 0.1;

export interface ClampedNormalizedRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface VerdictBadgeAnchor {
  /** Horizontal offset relative to the display box (CSS px). */
  readonly left: number;
  /** Vertical offset relative to the display box (CSS px). */
  readonly top: number;
}

export interface VerdictRegionLayout {
  /** Exact normalized region clamped to `[0..1]`. */
  readonly normalized: ClampedNormalizedRegion;
  /** Exact region rectangle in scene coordinates. */
  readonly sceneRect: Rect;
  /** Exact region rectangle in container-local CSS pixels (with optional canvas offset). */
  readonly exactRect: Rect;
  /**
   * Rendered highlight rectangle in container-local CSS pixels. Matches `exactRect` whenever the
   * region is at least `MIN_VERDICT_REGION_PX`; enlarged symmetrically and clamped inside the
   * frame bounds for tiny regions so it stays visible without covering the whole answer.
   */
  readonly displayRect: Rect;
  /** Whether `displayRect` was enlarged beyond `exactRect`. */
  readonly clampedMinSize: boolean;
  /** Position of the compact numbered badge inside the frame bounds, relative to `displayRect`. */
  readonly badge: VerdictBadgeAnchor;
}

export interface VerdictPanelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

export interface VerdictPanelSize {
  readonly width: number;
  readonly height: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Clamp a contract `VerdictRegion` strictly into `[0..1]` (absorbs the schema's `1.0001` float
 * tolerance so rendered highlights never extend past the frame edge).
 */
export function normalizeVerdictRegion(region: VerdictRegion): ClampedNormalizedRegion {
  const x = clamp(region.x, 0, 1);
  const y = clamp(region.y, 0, 1);
  const maxW = Math.max(0, 1 - x);
  const maxH = Math.max(0, 1 - y);
  return {
    x,
    y,
    width: clamp(region.width, 0, maxW),
    height: clamp(region.height, 0, maxH),
  };
}

/** Map a normalized `[0..1]` verdict region onto the exact scene rectangle of an answer frame. */
export function verdictRegionToSceneRect(frameSceneRect: Rect, region: VerdictRegion): Rect {
  const norm = normalizeVerdictRegion(region);
  return {
    x: frameSceneRect.x + norm.x * frameSceneRect.w,
    y: frameSceneRect.y + norm.y * frameSceneRect.h,
    w: norm.width * frameSceneRect.w,
    h: norm.height * frameSceneRect.h,
  };
}

/**
 * Map a normalized `[0..1]` verdict region onto container-local CSS pixels at the current pan,
 * zoom, and canvas offset (zero padding).
 */
export function verdictRegionToContainerRect(
  frameSceneRect: Rect,
  region: VerdictRegion,
  viewport: ViewportTransform,
  offset: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
): Rect {
  const scene = verdictRegionToSceneRect(frameSceneRect, region);
  return {
    x: (scene.x + viewport.scrollX) * viewport.zoom + offset.x,
    y: (scene.y + viewport.scrollY) * viewport.zoom + offset.y,
    w: scene.w * viewport.zoom,
    h: scene.h * viewport.zoom,
  };
}

function expandAxis(
  start: number,
  size: number,
  frameStart: number,
  frameSize: number,
  minPx: number,
): { start: number; size: number; enlarged: boolean } {
  const safeFrameSize = Math.max(0, frameSize);
  const target = Math.min(safeFrameSize, Math.max(size, minPx));
  const enlarged = target > size + 1e-6;
  const center = start + size / 2;
  const rawStart = center - target / 2;
  const clampedStart = clamp(rawStart, frameStart, frameStart + safeFrameSize - target);
  return { start: clampedStart, size: target, enlarged };
}

/**
 * Compute exact and rendered rectangles plus an edge-safe badge anchor for one verdict region.
 * Everything stays within `frameContainerRect` so edge and tiny regions never spill outside the
 * frame or cover the whole answer.
 */
export function computeVerdictRegionLayout(
  frameSceneRect: Rect,
  frameContainerRect: Rect,
  region: VerdictRegion,
  viewport: ViewportTransform,
  offset: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
): VerdictRegionLayout {
  const normalized = normalizeVerdictRegion(region);
  const sceneRect = verdictRegionToSceneRect(frameSceneRect, normalized);
  const exactRect = verdictRegionToContainerRect(frameSceneRect, normalized, viewport, offset);

  const hx = expandAxis(
    exactRect.x,
    exactRect.w,
    frameContainerRect.x,
    frameContainerRect.w,
    MIN_VERDICT_REGION_PX,
  );
  const vy = expandAxis(
    exactRect.y,
    exactRect.h,
    frameContainerRect.y,
    frameContainerRect.h,
    MIN_VERDICT_REGION_PX,
  );
  const displayRect: Rect = { x: hx.start, y: vy.start, w: hx.size, h: vy.size };

  // Prefer placing the badge at the top-right corner; flip inward when near frame edges.
  const frameRight = frameContainerRect.x + frameContainerRect.w;
  const frameBottom = frameContainerRect.y + frameContainerRect.h;
  const preferredLeft = displayRect.x + displayRect.w - VERDICT_BADGE_PX / 2;
  const maxLeft = frameRight - VERDICT_BADGE_PX;
  const absBadgeLeft = clamp(
    preferredLeft,
    frameContainerRect.x,
    Math.max(frameContainerRect.x, maxLeft),
  );

  const aboveTop = displayRect.y - VERDICT_BADGE_PX - 2;
  const belowTop = displayRect.y + 2;
  const rawBadgeTop = aboveTop >= frameContainerRect.y ? aboveTop : belowTop;
  const maxTop = frameBottom - VERDICT_BADGE_PX;
  const absBadgeTop = clamp(
    rawBadgeTop,
    frameContainerRect.y,
    Math.max(frameContainerRect.y, maxTop),
  );

  return {
    normalized,
    sceneRect,
    exactRect,
    displayRect,
    clampedMinSize: hx.enlarged || vy.enlarged,
    badge: {
      left: absBadgeLeft - displayRect.x,
      top: absBadgeTop - displayRect.y,
    },
  };
}

/**
 * Position the verdict summary & ordered comments panel directly below the answer frame so it
 * never covers handwriting, widgets, the footer, or the frame title.
 */
export function computeVerdictPanelRect(frameContainerRect: Rect): VerdictPanelRect {
  return {
    x: frameContainerRect.x,
    y: frameContainerRect.y + frameContainerRect.h + VERDICT_PANEL_GAP_PX,
    width: clamp(frameContainerRect.w, VERDICT_PANEL_MIN_WIDTH_PX, VERDICT_PANEL_MAX_WIDTH_PX),
  };
}

/**
 * Map a rendered verdict panel (gap and measured size in CSS px) into scene coordinates directly
 * below `frameSceneRect`, reusing `computeVerdictPanelRect` geometry.
 */
export function verdictPanelToSceneRect(
  frameSceneRect: Rect,
  zoom: number,
  panelSize: VerdictPanelSize,
): Rect {
  const frameAtOrigin = sceneRectToContainerRect(frameSceneRect, { scrollX: 0, scrollY: 0, zoom });
  const panelCss = computeVerdictPanelRect(frameAtOrigin);
  return {
    x: panelCss.x / zoom,
    y: panelCss.y / zoom,
    w: panelSize.width / zoom,
    h: panelSize.height / zoom,
  };
}

/**
 * Distance (scene px) to keep between an answer frame and the next thing below it, so that a
 * panel of `heightPx` fits at this zoom. Zooming in needs no less room later at zoom 1.
 */
export function verdictSpaceBelow(heightPx: number, zoom: number): number {
  const scale = clamp(Number.isFinite(zoom) ? zoom : 1, 0.5, 1);
  return Math.ceil((VERDICT_PANEL_GAP_PX + heightPx + VERDICT_PANEL_CLEARANCE_PX) / scale);
}

/**
 * Height (CSS px) the panel of `frameId` may take without covering a frame below it. Frames are
 * never moved to make room: a longer verdict is folded and opens with its button.
 */
export function verdictPanelMaxHeight(
  frames: Readonly<Record<string, Rect>>,
  frameId: string,
  zoom: number,
): number {
  const frame = frames[frameId];
  if (!frame) return VERDICT_PANEL_MAX_HEIGHT_PX;
  const left = frame.x;
  const right = frame.x + computeVerdictPanelRect({ ...frame, w: frame.w * zoom }).width / zoom;
  const bottom = frame.y + frame.h;
  let room = Infinity;
  for (const [id, other] of Object.entries(frames)) {
    if (id === frameId || other.y < bottom || other.x >= right || other.x + other.w <= left) {
      continue;
    }
    room = Math.min(room, other.y - bottom);
  }
  return clamp(
    Math.floor(room * zoom - VERDICT_PANEL_GAP_PX - VERDICT_PANEL_CLEARANCE_PX),
    VERDICT_PANEL_MIN_HEIGHT_PX,
    VERDICT_PANEL_MAX_HEIGHT_PX,
  );
}
