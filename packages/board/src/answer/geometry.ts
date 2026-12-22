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

/**
 * True when an element's axis-aligned bounding box (normalizing negative width/height) intersects
 * a frame rectangle. Degenerate horizontal, vertical, or single-point strokes are handled cleanly.
 */
export function bboxOverlapsRect(
  el: Pick<SceneElementBounds, 'x' | 'y' | 'width' | 'height'>,
  frame: Pick<FrameBounds, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const x1 = el.x + Math.min(0, el.width);
  const y1 = el.y + Math.min(0, el.height);
  const x2 = x1 + Math.abs(el.width);
  const y2 = y1 + Math.abs(el.height);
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
