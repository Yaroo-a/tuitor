// Pure viewport-width and auto-scroll calculations for the tutor board (BOARD-14).
// No DOM, no Excalidraw runtime imports — unit-tested in Node.
import { DEFAULT_LAYOUT_OPTIONS } from './defaults';
import { unionRect } from './geometry';
import type { Rect } from './types';

/** Default margin (CSS px) kept around a frame when scrolling it into view. */
export const DEFAULT_SCROLL_MARGIN_PX = 24;

/** Gap under an answer frame put at the bottom: small, so more of the condition shows above. */
export const ANSWER_BOTTOM_PAD_PX = 8;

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
  /** Board edges covered by Excalidraw's own UI (CSS px). */
  readonly insets?: Partial<ViewInsets> | undefined;
}

/** How far Excalidraw's panels and bars reach in from each edge of the board (CSS px). */
export interface ViewInsets {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Scene-space rectangles to bring into view. */
export interface ScrollTarget {
  /** Primary frame rect that must be visible (newly added tutor or answer frame). */
  readonly primary: Rect;
  /** Optional paired rect (parent tutor frame when a new answer frame is added). */
  readonly context?: Rect | undefined;
  /**
   * `primary` is an answer frame: its bottom («Перевір») must stay reachable, so when it does not
   * fit together with `context` it goes to the bottom of the free area.
   */
  readonly answer?: boolean | undefined;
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

/** The free span of one axis: scroll as if the board started after `before` px. */
function freeSpan(size: number, before: number | undefined, after: number | undefined) {
  const start = coveredWidth(before, size);
  const end = coveredWidth(after, size - start);
  return { start, free: size - start - end };
}

/**
 * Compute the new `{ scrollX, scrollY }` needed to bring `target` into `viewport` without changing
 * zoom. Returns `null` when no move is needed or inputs are invalid.
 *
 * "Visible" means inside `viewport.insets`: what Excalidraw's panels cover is not. On each axis:
 * - `context` and `primary` are shown together if their union fits;
 * - otherwise an answer frame is put at the bottom edge, leaving as much of the bottom of the
 *   condition above it as fits (also when the frame alone is taller: «Перевір» stays reachable);
 * - a context beside the primary and cut on the left is brought out as far as the primary allows;
 * - anything else larger than the free area aligns its top/left edge with a margin.
 */
export function computeScrollToShow(
  viewport: ScrollViewport,
  target: ScrollTarget,
  marginPx: number = DEFAULT_SCROLL_MARGIN_PX,
): ScrollPosition | null {
  if (!isValidViewport(viewport) || !isValidRect(target.primary)) {
    return null;
  }
  const { zoom } = viewport;
  const { primary } = target;
  const context = target.context && isValidRect(target.context) ? target.context : undefined;
  const union = context ? unionRect(context, primary) : primary;
  const margin = Math.max(0, Number.isFinite(marginPx) ? marginPx : 0);
  const x = freeSpan(viewport.width, viewport.insets?.left, viewport.insets?.right);
  const y = freeSpan(viewport.height, viewport.insets?.top, viewport.insets?.bottom);

  const fitsX = union.w * zoom <= x.free + SCROLL_EPS;
  const shownX = fitsX ? union : primary;
  let scrollX =
    scrollAxis(viewport.scrollX - x.start / zoom, x.free, zoom, shownX.x, shownX.w, margin) +
    x.start / zoom;
  if (!fitsX && context && context.x < primary.x) {
    const missing = x.start + margin - (context.x + scrollX) * zoom;
    const room = x.start + x.free - (primary.x + primary.w + scrollX) * zoom;
    scrollX += Math.max(0, Math.min(missing, room)) / zoom;
  }

  let scrollY: number;
  if (union.h * zoom <= y.free + SCROLL_EPS || !target.answer) {
    const shownY = union.h * zoom <= y.free + SCROLL_EPS ? union : primary;
    scrollY =
      scrollAxis(viewport.scrollY - y.start / zoom, y.free, zoom, shownY.y, shownY.h, margin) +
      y.start / zoom;
  } else {
    const pad = Math.min(margin, ANSWER_BOTTOM_PAD_PX, Math.max(0, y.free - primary.h * zoom));
    scrollY = (y.start + y.free - pad) / zoom - (primary.y + primary.h);
  }

  if (
    Math.abs(scrollX - viewport.scrollX) <= SCROLL_EPS &&
    Math.abs(scrollY - viewport.scrollY) <= SCROLL_EPS
  ) {
    return null;
  }

  return { scrollX, scrollY };
}

/** Whether a panel on one of `sides` lies over part of `rect` in the current view. */
export function isUnderInset(
  viewport: ScrollViewport,
  rect: Rect,
  sides: readonly (keyof ViewInsets)[],
): boolean {
  if (!isValidViewport(viewport) || !isValidRect(rect)) return false;
  const { scrollX, scrollY, zoom, width, height } = viewport;
  const left = (rect.x + scrollX) * zoom;
  const top = (rect.y + scrollY) * zoom;
  const right = left + rect.w * zoom;
  const bottom = top + rect.h * zoom;
  if (right <= 0 || bottom <= 0 || left >= width || top >= height) return false;
  return sides.some((side) => {
    const inset = viewport.insets?.[side] ?? 0;
    if (inset <= 0) return false;
    if (side === 'left') return left < inset;
    if (side === 'top') return top < inset;
    if (side === 'right') return right > width - inset;
    return bottom > height - inset;
  });
}
