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

/** Excalidraw roundness descriptor (types 1/2 proportional, type 3 adaptive). */
export interface RoundnessLike {
  readonly type: number;
  readonly value?: number | undefined;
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
  /** Corner roundness descriptor for closed shapes (`rectangle`, `diamond`). */
  readonly roundness?: RoundnessLike | null | undefined;
  /**
   * Freedraw / line / arrow points relative to `(x, y)`. `(x, y)` is where the stroke STARTED,
   * not the top-left corner: a stroke drawn leftwards or upwards has negative points.
   */
  readonly points?: readonly (readonly [number, number])[] | undefined;
  /** Text content for `text` elements. */
  readonly text?: string | undefined;
  /** Container element id for bound `text` elements (`null`/`undefined` for standalone text). */
  readonly containerId?: string | null | undefined;
  readonly strokeColor?: string | undefined;
  readonly backgroundColor?: string | undefined;
  /** Element opacity 0..100 (`undefined` counts as 100). */
  readonly opacity?: number | undefined;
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

const ELLIPSE_SEGMENTS = 32;
const ROUNDED_CORNER_SEGMENTS = 8;
const DEFAULT_PROPORTIONAL_RADIUS = 0.25;
const DEFAULT_ADAPTIVE_RADIUS = 32;
/** Excalidraw's `LINE_CONFIRM_THRESHOLD`: ends this close make a `line` a filled loop. */
const LINE_LOOP_DISTANCE = 8;

/**
 * Corner radius of a side of length `minSide`, as Excalidraw 0.18.1 `getCornerRadius`:
 * - type 1 (legacy) and type 2 (proportional): 25% of the smaller side.
 * - type 3 (adaptive): fixed radius (default 32) with cutoff `fixedRadius / 0.25` (128).
 */
export function getCornerRadius(
  minSide: number,
  el: Pick<SceneElementBounds, 'roundness'>,
): number {
  const roundness = el.roundness;
  if (!roundness || !Number.isFinite(minSide) || minSide <= 0) return 0;
  if (roundness.type === 1 || roundness.type === 2) {
    return minSide * DEFAULT_PROPORTIONAL_RADIUS;
  }
  if (roundness.type === 3) {
    const fixedRadius =
      roundness.value !== undefined && Number.isFinite(roundness.value) && roundness.value >= 0
        ? roundness.value
        : DEFAULT_ADAPTIVE_RADIUS;
    const cutoff = fixedRadius / DEFAULT_PROPORTIONAL_RADIUS;
    if (minSide <= cutoff) {
      return minSide * DEFAULT_PROPORTIONAL_RADIUS;
    }
    return fixedRadius;
  }
  return 0;
}

/** True when `type` is a closed geometric shape (`rectangle`, `ellipse`, `diamond`). */
export function isClosedShapeType(type: string): boolean {
  return type === 'rectangle' || type === 'ellipse' || type === 'diamond';
}

/** True when an element has visible opacity (`undefined` counts as 100). */
function hasVisibleOpacity(el: Pick<SceneElementBounds, 'opacity'>): boolean {
  return (el.opacity ?? 100) > 0;
}

/**
 * True when a CSS colour string is non-empty and not transparent (also rejects 8-digit `#rrggbb00`
 * and 4-digit `#rgb0` hex colours with zero alpha).
 */
function isOpaqueColor(color: string): boolean {
  const len = color.length;
  if (len === 0 || color === 'transparent') return false;
  if (len === 7 && color.charCodeAt(0) === 35 /* # */) return true;
  const trimmed = color.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === 'transparent') return false;
  if (trimmed.charCodeAt(0) === 35 /* # */) {
    if (trimmed.length === 9 && trimmed.charCodeAt(7) === 48 && trimmed.charCodeAt(8) === 48) {
      return false;
    }
    if (trimmed.length === 5 && trimmed.charCodeAt(4) === 48) return false;
  }
  return true;
}

/** True when an element's stroke is visible (`undefined` opacity/colour count as visible). */
export function isStrokeVisible(el: Pick<SceneElementBounds, 'opacity' | 'strokeColor'>): boolean {
  if (!hasVisibleOpacity(el)) return false;
  return el.strokeColor === undefined || isOpaqueColor(el.strokeColor);
}

/** True when an element has a visible fill (`undefined` background means no fill). */
export function isFillVisible(
  el: Pick<SceneElementBounds, 'opacity' | 'backgroundColor'>,
): boolean {
  if (!hasVisibleOpacity(el)) return false;
  return el.backgroundColor !== undefined && isOpaqueColor(el.backgroundColor);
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

function edgeOrEndpointsInRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  if (ax >= left && ax <= right && ay >= top && ay <= bottom) return true;
  if (bx >= left && bx <= right && by >= top && by <= bottom) return true;
  return segmentCrossesRect(ax, ay, bx, by, left, top, right, bottom);
}

type Point = readonly [number, number];

/** Sample a Bézier curve (quadratic: 3 control points, cubic: 4) into `into`. */
function sampleBezier(into: Point[], controls: readonly Point[]): void {
  for (let i = 0; i <= ROUNDED_CORNER_SEGMENTS; i++) {
    const u = i / ROUNDED_CORNER_SEGMENTS;
    let level = controls;
    while (level.length > 1) {
      level = level.slice(1).map((b, k): Point => {
        const a = level[k] as Point;
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      });
    }
    into.push(level[0] as Point);
  }
}

/**
 * World-space outline of a rounded `rectangle` or `diamond`, or `null` when the shape has sharp
 * corners. Mirrors the paths Excalidraw 0.18.1 draws (`generateElementShape`):
 * - rectangle: one radius from the smaller side, each corner a quadratic curve through the corner;
 * - diamond: radii from the half-width and the half-height separately (`getDiamondPoints`), each
 *   corner a cubic curve with both control points in the vertex.
 */
function roundedOutline(
  type: string,
  hw: number,
  hh: number,
  el: Pick<SceneElementBounds, 'roundness'>,
  toWorld: (lx: number, ly: number) => Point,
): Point[] | null {
  const local: Point[] = [];
  if (type === 'rectangle') {
    const r = Math.min(getCornerRadius(2 * Math.min(hw, hh), el), hw, hh);
    if (r <= 0) return null;
    const corners: readonly (readonly [Point, Point, Point])[] = [
      [
        [hw - r, -hh],
        [hw, -hh],
        [hw, -hh + r],
      ],
      [
        [hw, hh - r],
        [hw, hh],
        [hw - r, hh],
      ],
      [
        [-hw + r, hh],
        [-hw, hh],
        [-hw, hh - r],
      ],
      [
        [-hw, -hh + r],
        [-hw, -hh],
        [-hw + r, -hh],
      ],
    ];
    for (const corner of corners) sampleBezier(local, corner);
  } else if (type === 'diamond') {
    // Excalidraw puts the side vertices at floor(size / 2) + 1.
    const midX = Math.floor(hw) + 1;
    const midY = Math.floor(hh) + 1;
    const rx = getCornerRadius(midX, el);
    const ry = getCornerRadius(midY, el);
    if (rx <= 0 && ry <= 0) return null;
    const x = midX - hw;
    const y = midY - hh;
    const top: Point = [x, -hh];
    const right: Point = [hw, y];
    const bottom: Point = [x, hh];
    const left: Point = [-hw, y];
    sampleBezier(local, [[hw - rx, y - ry], right, right, [hw - rx, y + ry]]);
    sampleBezier(local, [[x + rx, hh - ry], bottom, bottom, [x - rx, hh - ry]]);
    sampleBezier(local, [[-hw + rx, y + ry], left, left, [-hw + rx, y - ry]]);
    sampleBezier(local, [[x - rx, -hh + ry], top, top, [x + rx, -hh + ry]]);
  } else {
    return null;
  }
  return local.map(([lx, ly]) => toWorld(lx, ly));
}

function polygonOutlineInRect(
  poly: readonly (readonly [number, number])[],
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  const n = poly.length;
  if (n < 2) return false;
  for (let i = 0; i < n; i++) {
    const a = poly[i] as readonly [number, number];
    const b = poly[(i + 1) % n] as readonly [number, number];
    if (edgeOrEndpointsInRect(a[0], a[1], b[0], b[1], left, top, right, bottom)) return true;
  }
  return false;
}

/** Standard ray-casting point-in-polygon check (horizontal edges skipped to avoid /0). */
function pointInPolygon(
  px: number,
  py: number,
  poly: readonly (readonly [number, number])[],
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * True when the closed outline of a `rectangle`, `diamond`, or `ellipse` (32 segments) crosses
 * or lies inside `frame`, respecting rotation (`angle`) around the shape center and Excalidraw
 * corner roundness (types 1/2 proportional, type 3 adaptive) for `rectangle` and `diamond`.
 */
export function closedShapeOutlineInRect(
  el: Pick<SceneElementBounds, 'type' | 'x' | 'y' | 'width' | 'height' | 'angle' | 'roundness'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const w = Math.abs(el.width);
  const h = Math.abs(el.height);
  if (w === 0 || h === 0) return false;
  const hw = w / 2;
  const hh = h / 2;
  const cx = (el.width >= 0 ? el.x : el.x + el.width) + hw;
  const cy = (el.height >= 0 ? el.y : el.y + el.height) + hh;
  const left = frame.x;
  const top = frame.y;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const angle = el.angle ?? 0;

  if (angle === 0 && (cx + hw < left || cx - hw > right || cy + hh < top || cy - hh > bottom)) {
    return false;
  }

  const cos = angle === 0 ? 1 : Math.cos(angle);
  const sin = angle === 0 ? 0 : Math.sin(angle);
  const wx = (lx: number, ly: number) => cx + lx * cos - ly * sin;
  const wy = (lx: number, ly: number) => cy + lx * sin + ly * cos;

  const rounded = roundedOutline(el.type, hw, hh, el, (lx, ly) => [wx(lx, ly), wy(lx, ly)]);
  if (rounded !== null) return polygonOutlineInRect(rounded, left, top, right, bottom);

  if (el.type === 'rectangle') {
    const x0 = wx(-hw, -hh);
    const y0 = wy(-hw, -hh);
    const x1 = wx(hw, -hh);
    const y1 = wy(hw, -hh);
    const x2 = wx(hw, hh);
    const y2 = wy(hw, hh);
    const x3 = wx(-hw, hh);
    const y3 = wy(-hw, hh);
    return (
      edgeOrEndpointsInRect(x0, y0, x1, y1, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x1, y1, x2, y2, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x2, y2, x3, y3, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x3, y3, x0, y0, left, top, right, bottom)
    );
  }

  if (el.type === 'diamond') {
    const x0 = wx(0, -hh);
    const y0 = wy(0, -hh);
    const x1 = wx(hw, 0);
    const y1 = wy(hw, 0);
    const x2 = wx(0, hh);
    const y2 = wy(0, hh);
    const x3 = wx(-hw, 0);
    const y3 = wy(-hw, 0);
    return (
      edgeOrEndpointsInRect(x0, y0, x1, y1, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x1, y1, x2, y2, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x2, y2, x3, y3, left, top, right, bottom) ||
      edgeOrEndpointsInRect(x3, y3, x0, y0, left, top, right, bottom)
    );
  }

  const firstX = wx(hw, 0);
  const firstY = wy(hw, 0);
  let prevX = firstX;
  let prevY = firstY;
  for (let i = 1; i <= ELLIPSE_SEGMENTS; i++) {
    let bx: number;
    let by: number;
    if (i === ELLIPSE_SEGMENTS) {
      bx = firstX;
      by = firstY;
    } else {
      const t = (i * 2 * Math.PI) / ELLIPSE_SEGMENTS;
      const lx = hw * Math.cos(t);
      const ly = hh * Math.sin(t);
      bx = wx(lx, ly);
      by = wy(lx, ly);
    }
    if (edgeOrEndpointsInRect(prevX, prevY, bx, by, left, top, right, bottom)) return true;
    prevX = bx;
    prevY = by;
  }
  return false;
}

function pointInClosedShape(
  type: string,
  px: number,
  py: number,
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  cos: number,
  sin: number,
  rounded: readonly Point[] | null,
): boolean {
  if (rounded !== null) return pointInPolygon(px, py, rounded);
  const dx = px - cx;
  const dy = py - cy;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  if (type === 'rectangle') {
    return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
  }
  if (type === 'diamond') {
    return Math.abs(lx) / hw + Math.abs(ly) / hh <= 1;
  }
  const nx = lx / hw;
  const ny = ly / hh;
  return nx * nx + ny * ny <= 1;
}

function frameHitsClosedShapeInterior(
  el: Pick<SceneElementBounds, 'type' | 'x' | 'y' | 'width' | 'height' | 'angle' | 'roundness'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const w = Math.abs(el.width);
  const h = Math.abs(el.height);
  if (w === 0 || h === 0) return false;
  const hw = w / 2;
  const hh = h / 2;
  const cx = (el.width >= 0 ? el.x : el.x + el.width) + hw;
  const cy = (el.height >= 0 ? el.y : el.y + el.height) + hh;
  const left = frame.x;
  const top = frame.y;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const angle = el.angle ?? 0;
  if (angle === 0 && (cx + hw < left || cx - hw > right || cy + hh < top || cy - hh > bottom)) {
    return false;
  }
  const cos = angle === 0 ? 1 : Math.cos(angle);
  const sin = angle === 0 ? 0 : Math.sin(angle);
  const rounded = roundedOutline(el.type, hw, hh, el, (lx, ly) => [
    cx + lx * cos - ly * sin,
    cy + lx * sin + ly * cos,
  ]);
  const inside = (px: number, py: number) =>
    pointInClosedShape(el.type, px, py, cx, cy, hw, hh, cos, sin, rounded);
  return (
    inside((left + right) / 2, (top + bottom) / 2) ||
    inside(left, top) ||
    inside(right, top) ||
    inside(right, bottom) ||
    inside(left, bottom)
  );
}

/** True when a `line` is a loop Excalidraw fills (`isPathALoop` at zoom 1). */
export function isClosedLine(el: Pick<SceneElementBounds, 'type' | 'points'>): boolean {
  if (el.type !== 'line') return false;
  const points = el.points;
  if (!points || points.length < 3) return false;
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return false;
  return Math.hypot(last[0] - first[0], last[1] - first[1]) <= LINE_LOOP_DISTANCE;
}

/** Transform `line` points to world space (rotating around the unrotated point bbox center). */
function worldLinePolygon(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'angle' | 'points'>,
): [number, number][] {
  const points = el.points;
  if (!points || points.length < 3) return [];
  const count = points.length;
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
      const p = points[i];
      if (!p) continue;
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
  const poly: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const p = points[i];
    if (!p) continue;
    let px = el.x + p[0];
    let py = el.y + p[1];
    if (el.angle) {
      const dx = px - cx;
      const dy = py - cy;
      px = cx + dx * cos - dy * sin;
      py = cy + dx * sin + dy * cos;
    }
    poly.push([px, py]);
  }
  return poly;
}

function polygonHasArea(poly: readonly (readonly [number, number])[]): boolean {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as readonly [number, number];
    const b = poly[(i + 1) % poly.length] as readonly [number, number];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) > 1e-6;
}

/**
 * True when a closed filled `line` overlaps `frame` by area (frame center/corners inside the
 * polygon, or a non-degenerate filled polygon touching/inside the frame).
 */
export function frameHitsClosedLineInterior(
  el: Pick<SceneElementBounds, 'type' | 'x' | 'y' | 'width' | 'height' | 'angle' | 'points'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  if (!isClosedLine(el)) return false;
  const poly = worldLinePolygon(el);
  if (poly.length < 3 || !polygonHasArea(poly)) return false;
  const left = frame.x;
  const top = frame.y;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const fcx = (left + right) / 2;
  const fcy = (top + bottom) / 2;
  if (
    pointInPolygon(fcx, fcy, poly) ||
    pointInPolygon(left, top, poly) ||
    pointInPolygon(right, top, poly) ||
    pointInPolygon(right, bottom, poly) ||
    pointInPolygon(left, bottom, poly)
  ) {
    return true;
  }
  return polygonOutlineInRect(poly, left, top, right, bottom);
}

/**
 * Whether an element is a visibly rendered student answer mark inside `frame`, ignoring
 * `containerId`. Used by `InkIndex` so both container deduplication/fallback and stale tracking
 * for bound text stay exact.
 */
export function isStudentAnswerContentInFrame(el: SceneElementBounds, frame: FrameBounds): boolean {
  if (el.isDeleted || !STUDENT_ANSWER_ELEMENT_TYPES.has(el.type) || isTutor(el)) return false;
  // An element bound to another frame is excluded from this frame's PNG as well.
  if (el.frameId !== null && el.frameId !== frame.id) return false;
  if (isClosedShapeType(el.type)) {
    const strokeVisible = isStrokeVisible(el);
    const fillVisible = isFillVisible(el);
    if (!strokeVisible && !fillVisible) return false;
    if (el.width === 0 || el.height === 0) return false;
    if (closedShapeOutlineInRect(el, frame)) return true;
    return fillVisible && frameHitsClosedShapeInterior(el, frame);
  }
  if (el.type === 'line') {
    if (isZeroSizeLinear(el)) return false;
    const strokeVisible = isStrokeVisible(el);
    const fillVisible = isFillVisible(el) && isClosedLine(el);
    if (!strokeVisible && !fillVisible) return false;
    if (strokeVisible && strokeInkInRect(el, frame)) return true;
    return fillVisible && frameHitsClosedLineInterior(el, frame);
  }
  if (!isStrokeVisible(el)) return false;
  if (el.type === 'text') {
    if ((el.text ?? '').trim().length === 0) return false;
    return bboxOverlapsRect(el, frame);
  }
  if (el.type === 'freedraw') {
    return strokeInkInRect(el, frame);
  }
  // arrow
  if (isZeroSizeLinear(el)) return false;
  return strokeInkInRect(el, frame);
}

/**
 * Single-element predicate for whether an element counts as a student answer mark inside `frame`.
 * Bound text is excluded here because this helper cannot see whether its container is already
 * counted; `InkIndex` handles the fallback rule (count visible bound text when its container is
 * not counted in the same frame).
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
