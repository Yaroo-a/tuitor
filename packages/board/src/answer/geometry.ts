// Pure geometry and frame-membership helpers for answer-frame overlays and frame snapshots.
// No DOM, no Excalidraw imports — unit-tested in Node.
import type { Rect } from '../layout';
import { isTutor } from '../tutor/guard';

export interface ViewportTransform {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoom: number;
}

export interface FrameBounds {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneElementBounds {
  readonly id: string;
  readonly type: string;
  readonly frameId: string | null;
  readonly isDeleted?: boolean | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Rotation in radians around the bbox center. */
  readonly angle?: number | undefined;
  /**
   * Freedraw / line / arrow points relative to `(x, y)`. `(x, y)` is where the stroke STARTED,
   * not the top-left corner: a stroke drawn leftwards or upwards has negative points.
   */
  readonly points?: readonly (readonly [number, number])[] | undefined;
  /** Text content for `text` elements. */
  readonly text?: string | undefined;
  /** Container element id for bound `text` elements (`null`/`undefined` for standalone text). */
  readonly containerId?: string | null | undefined;
  readonly customData?: Record<string, unknown> | undefined;
}

// Images, frames, embeds, and other element types do not count as freehand answer marks.
export const STUDENT_ANSWER_ELEMENT_TYPES: ReadonlySet<string> = new Set([
  'freedraw',
  'text',
  'line',
  'arrow',
  'rectangle',
  'ellipse',
  'diamond',
]);

/** True when a `line` or `arrow` has no length (e.g. a click without a drag). */
function isZeroSizeLinear(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'width' | 'height' | 'points'>,
): boolean {
  const points = el.points;
  if (!points || points.length === 0) {
    return el.width === 0 && el.height === 0;
  }
  const first = points[0];
  if (!first) return true;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p && (p[0] !== first[0] || p[1] !== first[1])) return false;
  }
  return true;
}

/** True when a `text` element is bound inside a container shape or linear element. */
export function isBoundText(el: Pick<SceneElementBounds, 'type' | 'containerId'>): boolean {
  return el.type === 'text' && el.containerId !== null && el.containerId !== undefined;
}

/** Convert a scene-space rectangle to container-local CSS pixels at the current scroll/zoom. */
export function sceneRectToContainerRect(rect: Rect, view: ViewportTransform): Rect {
  return {
    x: (rect.x + view.scrollX) * view.zoom,
    y: (rect.y + view.scrollY) * view.zoom,
    w: rect.w * view.zoom,
    h: rect.h * view.zoom,
  };
}

/** Scene-space axis-aligned bounding box of an element (points and rotation included). */
export function elementBounds(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'width' | 'height' | 'angle' | 'points'>,
): { x1: number; y1: number; x2: number; y2: number } {
  const corners: readonly (readonly [number, number])[] = el.points?.length
    ? el.points.map(([px, py]) => [el.x + px, el.y + py] as const)
    : [
        [el.x, el.y],
        [el.x + el.width, el.y],
        [el.x + el.width, el.y + el.height],
        [el.x, el.y + el.height],
      ];
  const box = boundsOf(corners);
  if (!el.angle) return box;

  const { x1, y1, x2, y2 } = box;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const cos = Math.cos(el.angle);
  const sin = Math.sin(el.angle);
  return boundsOf(
    corners.map(([px, py]) => [
      cx + (px - cx) * cos - (py - cy) * sin,
      cy + (px - cx) * sin + (py - cy) * cos,
    ]),
  );
}

// A loop, not `Math.min(...xs)`: a long stroke has too many points to spread.
function boundsOf(points: readonly (readonly [number, number])[]) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const [x, y] of points) {
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x);
    y2 = Math.max(y2, y);
  }
  return { x1, y1, x2, y2 };
}

/**
 * True when an element's axis-aligned bounding box intersects a frame rectangle. Degenerate
 * horizontal, vertical, or single-point strokes are handled cleanly.
 */
export function bboxOverlapsRect(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'width' | 'height' | 'angle' | 'points'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const { x1, y1, x2, y2 } = elementBounds(el);
  const fx1 = frame.x;
  const fy1 = frame.y;
  const fx2 = frame.x + frame.width;
  const fy2 = frame.y + frame.height;

  if (x1 === x2 && y1 === y2) {
    return x1 >= fx1 && x1 <= fx2 && y1 >= fy1 && y1 <= fy2;
  }
  if (x1 === x2) {
    return x1 >= fx1 && x1 <= fx2 && y1 < fy2 && fy1 < y2;
  }
  if (y1 === y2) {
    return x1 < fx2 && fx1 < x2 && y1 >= fy1 && y1 <= fy2;
  }
  return x1 < fx2 && fx1 < x2 && y1 < fy2 && fy1 < y2;
}

/**
 * Whether an element belongs in `snapshotFrame(frame.id)`:
 * - Deleted elements never appear.
 * - The frame itself and elements whose `frameId === frame.id` always appear.
 * - Tutor elements belong only to the frame named by their `frameId`.
 * - Student elements explicitly belonging to another frame (`frameId !== null`) never leak in,
 *   even if their bounding box crosses over this frame.
 * - Free-canvas student elements (`frameId === null`) appear only when they overlap the frame
 *   (and `exportToBlob` clips them at the exact frame edge).
 */
export function isElementInFrameSnapshot(el: SceneElementBounds, frame: FrameBounds): boolean {
  if (el.isDeleted) return false;
  if (el.id === frame.id) return true;
  if (el.frameId === frame.id) return true;
  if (isTutor(el)) return false;
  if (el.frameId !== null) return false;
  return bboxOverlapsRect(el, frame);
}

/**
 * True when some ink of a stroke lies inside the frame: a segment (or the single point) of its
 * polyline crosses the rectangle. A bounding box is not enough: an L-shaped stroke or a loop
 * around the frame overlaps it without drawing anything into the PNG. Allocation-free: it runs
 * while the student draws.
 */
export function strokeInkInRect(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'width' | 'height' | 'angle' | 'points'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const points = el.points;
  if (!points?.length) return bboxOverlapsRect(el, frame);

  // Rotation is around the center of the unrotated point box, as in `elementBounds`.
  let cx = 0;
  let cy = 0;
  let cos = 1;
  let sin = 0;
  if (el.angle) {
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      if (p[0] < x1) x1 = p[0];
      if (p[0] > x2) x2 = p[0];
      if (p[1] < y1) y1 = p[1];
      if (p[1] > y2) y2 = p[1];
    }
    cx = el.x + (x1 + x2) / 2;
    cy = el.y + (y1 + y2) / 2;
    cos = Math.cos(el.angle);
    sin = Math.sin(el.angle);
  }

  const left = frame.x;
  const top = frame.y;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  let ax = 0;
  let ay = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    let bx = el.x + p[0];
    let by = el.y + p[1];
    if (el.angle) {
      const dx = bx - cx;
      const dy = by - cy;
      bx = cx + dx * cos - dy * sin;
      by = cy + dx * sin + dy * cos;
    }
    if (bx >= left && bx <= right && by >= top && by <= bottom) return true;
    if (i > 0 && segmentCrossesRect(ax, ay, bx, by, left, top, right, bottom)) return true;
    ax = bx;
    ay = by;
  }
  return false;
}

/** For a segment whose endpoints are both outside: does it pass through the rectangle? */
function segmentCrossesRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  if ((ax < left && bx < left) || (ax > right && bx > right)) return false;
  if ((ay < top && by < top) || (ay > bottom && by > bottom)) return false;
  // The boxes overlap: it crosses unless all four corners are strictly on one side of the line.
  const dx = bx - ax;
  const dy = by - ay;
  const a = dx * (top - ay) - dy * (left - ax);
  const b = dx * (top - ay) - dy * (right - ax);
  const c = dx * (bottom - ay) - dy * (left - ax);
  const d = dx * (bottom - ay) - dy * (right - ax);
  return !((a > 0 && b > 0 && c > 0 && d > 0) || (a < 0 && b < 0 && c < 0 && d < 0));
}

/**
 * Whether an element is an eligible student answer mark inside `frame`, ignoring `containerId`.
 * Used by the index so edits to bound text inside a container still mark verdicts stale while
 * the container itself is counted once.
 */
export function isStudentAnswerContentInFrame(el: SceneElementBounds, frame: FrameBounds): boolean {
  if (el.isDeleted || !STUDENT_ANSWER_ELEMENT_TYPES.has(el.type) || isTutor(el)) return false;
  // An element bound to another frame is excluded from this frame's PNG as well.
  if (el.frameId !== null && el.frameId !== frame.id) return false;
  if (el.type === 'text') {
    if ((el.text ?? '').trim().length === 0) return false;
    return bboxOverlapsRect(el, frame);
  }
  if (el.type === 'freedraw') {
    return strokeInkInRect(el, frame);
  }
  if (el.type === 'line' || el.type === 'arrow') {
    if (isZeroSizeLinear(el)) return false;
    return strokeInkInRect(el, frame);
  }
  // Closed shapes: rectangle, ellipse, diamond.
  if (el.width === 0 || el.height === 0) return false;
  return bboxOverlapsRect(el, frame);
}

/**
 * Whether an element counts as a student answer mark inside `frame` (used for the `freehand`
 * check enabled rule). Bound text is not counted separately because its container represents the
 * visible content once. Stricter than `isElementInFrameSnapshot`: strokes, lines, and arrows
 * need real ink inside the frame, not only an overlapping bounding box.
 */
export function isStudentAnswerMarkInFrame(el: SceneElementBounds, frame: FrameBounds): boolean {
  if (isBoundText(el)) return false;
  return isStudentAnswerContentInFrame(el, frame);
}

/**
 * Whether an element counts as a student ink stroke inside `frame`.
 * Kept for backward compatibility; prefer `isStudentAnswerMarkInFrame` for freehand answers.
 */
export function isStudentStrokeInFrame(el: SceneElementBounds, frame: FrameBounds): boolean {
  return el.type === 'freedraw' && isStudentAnswerMarkInFrame(el, frame);
}
