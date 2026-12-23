// Pure viewport-width and auto-scroll calculations for the tutor board (BOARD-14).
// No DOM, no Excalidraw runtime imports — unit-tested in Node.
import { DEFAULT_LAYOUT_OPTIONS } from './defaults';
import { unionRect } from './geometry';
import type { Rect } from './types';

/** Default margin (CSS px) kept around a frame when scrolling it into view. */
export const DEFAULT_SCROLL_MARGIN_PX = 24;

/** Minimum floating-point delta treated as a real scroll mismatch. */
const SCROLL_EPS = 1e-6;

/** Current Excalidraw viewport transform and visible container size (CSS px). */
export interface ScrollViewport {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoom: number;
  /** Visible board width in CSS px. */
  readonly width: number;
  /** Visible board height in CSS px. */
  readonly height: number;
  /** Left part of the board covered by the properties panel (CSS px); `0` when there is none. */
  readonly insetLeft?: number | undefined;
}

/** Scene-space rectangles to bring into view. */
export interface ScrollTarget {
  /** Primary frame rect that must be visible (newly added tutor or answer frame). */
  readonly primary: Rect;
  /** Optional paired rect (parent tutor frame when a new answer frame is added). */
  readonly context?: Rect | undefined;
}

/** Target Excalidraw scroll offsets (zoom is never changed). */
export interface ScrollPosition {
  readonly scrollX: number;
  readonly scrollY: number;
}

/**
 * Compute the layout viewport width (scene units) from the visible board container width and zoom.
 *
 * - Missing, non-finite, or non-positive width/zoom falls back to `DEFAULT_LAYOUT_OPTIONS.viewportWidth` (1280).
 * - Reserves `2 * originX` scene units so frames starting at `originX` keep symmetric margins and
 *   fit within narrow viewports (e.g. 530 px → 450 px usable with 40 px margin on both sides).
 * - `insetLeft` (CSS px) is the left part of the board covered by the properties panel; it is
 *   subtracted only below the 1280 scene-unit width, so wide boards keep their frame layout.
 * - Clamps to `[DEFAULT_LAYOUT_OPTIONS.minFrameWidth, DEFAULT_LAYOUT_OPTIONS.viewportWidth]` so
 *   narrow boards stay usable and wide boards preserve the existing 1280 side-by-side layout.
 */
export function resolveLayoutWidth(
  containerWidth: number | undefined,
  zoom: number | undefined,
  originX = 0,
  insetLeft = 0,
): number {
  const fallback = DEFAULT_LAYOUT_OPTIONS.viewportWidth;
  if (
    containerWidth === undefined ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0 ||
    zoom === undefined ||
    !Number.isFinite(zoom) ||
    zoom <= 0
  ) {
    return fallback;
  }
  const margin = Number.isFinite(originX) && originX > 0 ? 2 * originX : 0;
  const covered = containerWidth / zoom < fallback ? coveredWidth(insetLeft, containerWidth) : 0;
  const usable = (containerWidth - covered) / zoom - margin;
  const minWidth = DEFAULT_LAYOUT_OPTIONS.minFrameWidth;
  if (usable <= minWidth) return minWidth;
  return Math.min(fallback, Math.floor(usable));
}

/** A usable left inset: finite, positive and leaving some board; anything else counts as none. */
function coveredWidth(insetLeft: number | undefined, width: number): number {
  return insetLeft !== undefined && insetLeft > 0 && insetLeft < width ? insetLeft : 0;
}

function isValidRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h) &&
    rect.w > 0 &&
    rect.h > 0
  );
}

function isValidViewport(vp: ScrollViewport): boolean {
  return (
    Number.isFinite(vp.scrollX) &&
    Number.isFinite(vp.scrollY) &&
    Number.isFinite(vp.zoom) &&
    Number.isFinite(vp.width) &&
    Number.isFinite(vp.height) &&
    vp.zoom > 0 &&
    vp.width > 0 &&
    vp.height > 0
  );
}

function scrollAxis(
  currentScroll: number,
  viewportPx: number,
  zoom: number,
  start: number,
  size: number,
  marginPx: number,
): number {
  const visSize = viewportPx / zoom;
  const visStart = -currentScroll;
  const visEnd = visStart + visSize;
  const end = start + size;

  // Already fully visible inside the viewport: do not move.
  if (start >= visStart - SCROLL_EPS && end <= visEnd + SCROLL_EPS) {
    return currentScroll;
  }

  const marginScene = Math.max(0, Number.isFinite(marginPx) ? marginPx : 0) / zoom;

  // Larger than the viewport: align top/left edge with a small margin.
  if (size > visSize) {
    const effectiveMargin = Math.min(marginScene, visSize / 2);
    return effectiveMargin - start;
  }

  // Fits within the viewport: shift minimally while keeping balanced margin when tight.
  const pad = Math.min(marginScene, (visSize - size) / 2);
  if (start < visStart + pad) {
    return pad - start;
  }
  if (end > visEnd - pad) {
    return visSize - pad - end;
  }
  return currentScroll;
}

/**
 * Compute the new `{ scrollX, scrollY }` needed to bring `target` into `viewport` without changing
 * zoom. Returns `null` when no move is needed or inputs are invalid.
 *
 * - If `target.context` is provided and the union of `context` and `primary` fits in the viewport,
 *   both rects are shown together.
 * - "Visible" means right of `viewport.insetLeft`: the area under the properties panel is not.
 * - If the chosen rect is already fully visible, returns `null`.
 * - If the chosen rect is larger than the viewport on an axis, aligns its top/left edge with margin.
 */
export function computeScrollToShow(
  viewport: ScrollViewport,
  target: ScrollTarget,
  marginPx: number = DEFAULT_SCROLL_MARGIN_PX,
): ScrollPosition | null {
  if (!isValidViewport(viewport) || !isValidRect(target.primary)) {
    return null;
  }

  const inset = coveredWidth(viewport.insetLeft, viewport.width);
  const freeWidth = viewport.width - inset;
  const visW = freeWidth / viewport.zoom;
  const visH = viewport.height / viewport.zoom;
  let chosen: Rect = target.primary;

  if (target.context && isValidRect(target.context)) {
    const combined = unionRect(target.context, target.primary);
    if (combined.w <= visW + SCROLL_EPS && combined.h <= visH + SCROLL_EPS) {
      chosen = combined;
    }
  }

  // Horizontally, work in the coordinates of the free area (shifted right by the inset).
  const insetScene = inset / viewport.zoom;
  const scrollX =
    scrollAxis(
      viewport.scrollX - insetScene,
      freeWidth,
      viewport.zoom,
      chosen.x,
      chosen.w,
      marginPx,
    ) + insetScene;
  const scrollY = scrollAxis(
    viewport.scrollY,
    viewport.height,
    viewport.zoom,
    chosen.y,
    chosen.h,
    marginPx,
  );

  if (
    Math.abs(scrollX - viewport.scrollX) <= SCROLL_EPS &&
    Math.abs(scrollY - viewport.scrollY) <= SCROLL_EPS
  ) {
    return null;
  }

  return { scrollX, scrollY };
}

/**
 * Horizontal-only correction for a panel that appeared (or grew) over a frame that was fully clear
 * of the left edge: returns the scroll that puts its left edge right of the panel, or `null` when
 * the panel does not newly cover it (frame off-screen, or panned past the left edge by the student).
 */
export function computeScrollPastInset(
  viewport: ScrollViewport,
  target: ScrollTarget,
  marginPx: number = DEFAULT_SCROLL_MARGIN_PX,
): ScrollPosition | null {
  if (!isValidViewport(viewport) || !isValidRect(target.primary)) return null;
  const { scrollX, scrollY, zoom, width, height } = viewport;
  const inset = coveredWidth(viewport.insetLeft, width);
  let rect = target.primary;
  if (target.context && isValidRect(target.context)) {
    const combined = unionRect(target.context, target.primary);
    if (combined.w * zoom <= width - inset) rect = combined;
  }
  const left = (rect.x + scrollX) * zoom;
  const top = (rect.y + scrollY) * zoom;
  if (left < -SCROLL_EPS || left >= inset - SCROLL_EPS) return null;
  if (top >= height || top + rect.h * zoom <= 0) return null;
  const pad = Math.min(Math.max(0, marginPx), Math.max(0, (width - inset - rect.w * zoom) / 2));
  return { scrollX: (inset + pad) / zoom - rect.x, scrollY };
}
