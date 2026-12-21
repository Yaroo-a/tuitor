// Pure rectangle and sizing helpers for the layout engine (no DOM).
import type { Rect, Size } from './types';

/** Normalize an untrusted size into non-negative finite integers (rounding up fractional px). */
export function sanitizeSize(size: Size): Size {
  const w = Number.isFinite(size.w) && size.w > 0 ? Math.ceil(size.w) : 0;
  const h = Number.isFinite(size.h) && size.h > 0 ? Math.ceil(size.h) : 0;
  return { w, h };
}

/**
 * Scale an intrinsic size down to fit within `maxWidth` while preserving its aspect ratio.
 * Never enlarges items smaller than `maxWidth`, never divides by zero, and handles extreme
 * finite dimensions without overflowing to `Infinity`.
 */
export function fitToContentWidth(size: Size, maxWidth: number): Size {
  const s = sanitizeSize(size);
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? Math.floor(maxWidth) : 0;
  if (limit === 0) return { w: 0, h: 0 };
  if (s.w === 0 || s.w <= limit) return s;

  const product = s.h * limit;
  const scaledH = Number.isFinite(product)
    ? Math.ceil(product / s.w)
    : Math.ceil((s.h / s.w) * limit);
  return {
    w: limit,
    h: Number.isFinite(scaledH) && scaledH > 0 ? scaledH : 0,
  };
}

/** True when two rects have positive-area intersection (touching edges do not overlap). */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** True when `inner` lies completely within `outer` (inclusive of edges). */
export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

/** Shift a rect by `(dx, dy)` returning a new object. */
export function shiftRect(rect: Rect, dx: number, dy: number): Rect {
  if (dx === 0 && dy === 0) return rect;
  return { x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h };
}

/** Bounding box covering both rects. */
export function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.w, b.x + b.w);
  const bottom = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: right - x, h: bottom - y };
}
