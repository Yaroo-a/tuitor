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
 * - Clamps to `[DEFAULT_LAYOUT_OPTIONS.minFrameWidth, DEFAULT_LAYOUT_OPTIONS.viewportWidth]` so
 *   narrow boards stay usable and wide boards preserve the existing 1280 side-by-side layout.
 */
export function resolveLayoutWidth(
  containerWidth: number | undefined,
  zoom: number | undefined,
  originX = 0,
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
  const usable = containerWidth / zoom - margin;
  const minWidth = DEFAULT_LAYOUT_OPTIONS.minFrameWidth;
  if (usable <= minWidth) return minWidth;
  return Math.min(fallback, Math.floor(usable));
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

  const visW = viewport.width / viewport.zoom;
  const visH = viewport.height / viewport.zoom;
  let chosen: Rect = target.primary;

  if (target.context && isValidRect(target.context)) {
    const combined = unionRect(target.context, target.primary);
    if (combined.w <= visW + SCROLL_EPS && combined.h <= visH + SCROLL_EPS) {
      chosen = combined;
    }
  }

  const scrollX = scrollAxis(
    viewport.scrollX,
    viewport.width,
    viewport.zoom,
    chosen.x,
    chosen.w,
    marginPx,
  );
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
