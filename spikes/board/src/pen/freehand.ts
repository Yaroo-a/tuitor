// perfect-freehand options. Starting values are tldraw 5.7's (docs/adr/0001-pen.md,
// «Згладжування»), so the feel matches what SPIKE-01 measured.
import { getStroke, type StrokeOptions } from 'perfect-freehand';
import type { StrokePoint } from '../model/document';
import type { InputKind } from './input';

/** tldraw multiplies pen pressure by 1.25 before perfect-freehand. */
export const PEN_PRESSURE_SCALE = 1.25;

const penEasing = (t: number) => t * 0.65 + Math.sin((t * Math.PI) / 2) * 0.35;
const easeOutSine = (t: number) => Math.sin((t * Math.PI) / 2);

export function strokeOptions(
  kind: InputKind,
  simulatePressure: boolean,
  width: number,
  last: boolean,
): StrokeOptions {
  if (kind === 'pen' && !simulatePressure) {
    return {
      size: 1 + width * 1.2,
      thinning: 0.62,
      streamline: 0.62,
      smoothing: 0.62,
      easing: penEasing,
      simulatePressure: false,
      last,
    };
  }
  // Mouse / touch / pen without pressure data: speed-simulated pressure.
  const streamline = Math.min(0.74, Math.max(0.64, 0.64 + ((width - 9) / 7) * 0.1));
  return {
    size: width,
    thinning: 0.5,
    streamline,
    smoothing: 0.62,
    easing: easeOutSine,
    simulatePressure: true,
    last,
  };
}

/** Outline polygon of a stroke. */
export function strokeOutline(
  points: readonly StrokePoint[],
  kind: InputKind,
  simulatePressure: boolean,
  width: number,
  last = true,
): number[][] {
  const scale = kind === 'pen' && !simulatePressure ? PEN_PRESSURE_SCALE : 1;
  const input = points.map(([x, y, p]) => [x, y, p * scale]);
  return getStroke(input, strokeOptions(kind, simulatePressure, width, last));
}

/** SVG path data of an outline (quadratic midpoints, perfect-freehand README recipe). */
export function outlineToSvgPath(outline: readonly number[][], dx = 0, dy = 0): string {
  const n = outline.length;
  if (n < 4) return '';
  const r = (v: number) => Math.round(v * 100) / 100;
  const p = (i: number) => outline[i % n]!;
  const avg = (a: number, b: number) => r((a + b) / 2);
  const a = p(0);
  const b = p(1);
  const c = p(2);
  let d =
    `M${r(a[0]! + dx)},${r(a[1]! + dy)} Q${r(b[0]! + dx)},${r(b[1]! + dy)} ` +
    `${avg(b[0]! + dx, c[0]! + dx)},${avg(b[1]! + dy, c[1]! + dy)} T`;
  for (let i = 2; i < n - 1; i++) {
    const s = p(i);
    const t = p(i + 1);
    d += `${avg(s[0]! + dx, t[0]! + dx)},${avg(s[1]! + dy, t[1]! + dy)} `;
  }
  return `${d}Z`;
}
