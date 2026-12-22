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
  readonly customData?: Record<string, unknown> | undefined;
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
  let x1 = el.x + Math.min(0, el.width);
  let y1 = el.y + Math.min(0, el.height);
  let x2 = x1 + Math.abs(el.width);
  let y2 = y1 + Math.abs(el.height);
  let corners: readonly (readonly [number, number])[] | null = null;
  if (el.points && el.points.length > 0) {
    corners = el.points.map(([px, py]) => [el.x + px, el.y + py] as const);
    x1 = Math.min(...corners.map((c) => c[0]));
    y1 = Math.min(...corners.map((c) => c[1]));
    x2 = Math.max(...corners.map((c) => c[0]));
    y2 = Math.max(...corners.map((c) => c[1]));
  }
  if (!el.angle) return { x1, y1, x2, y2 };

  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const cos = Math.cos(el.angle);
  const sin = Math.sin(el.angle);
  const rotated = (
    corners ?? [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ]
  ).map(([px, py]) => [
    cx + (px - cx) * cos - (py - cy) * sin,
    cy + (px - cx) * sin + (py - cy) * cos,
  ]);
  return {
    x1: Math.min(...rotated.map((c) => c[0]!)),
    y1: Math.min(...rotated.map((c) => c[1]!)),
    x2: Math.max(...rotated.map((c) => c[0]!)),
    y2: Math.max(...rotated.map((c) => c[1]!)),
  };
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
 * Whether an element counts as a student ink stroke inside `frame` (used for the `freehand`
 * check enabled rule). Matches `isElementInFrameSnapshot` restricted to non-tutor `freedraw`.
 */
export function isStudentStrokeInFrame(el: SceneElementBounds, frame: FrameBounds): boolean {
  if (el.isDeleted || el.type !== 'freedraw' || isTutor(el)) return false;
  if (el.frameId === frame.id) return true;
  if (el.frameId !== null) return false;
  return bboxOverlapsRect(el, frame);
}
