// Minimal curve catalogue for the spike (the real one is data owned by board, QUESTIONS п.9).
// A curve is y = f(x, shift) in its own units; `shift` is what `{"curve":…,"shift":{from,to}}`
// animates. Rendering is pure: returns SVG path data in a given plot rectangle.

export interface CurveDef {
  id: string;
  label: string;
  axes: { x: string; y: string };
  domain: readonly [number, number];
  range: readonly [number, number];
  f: (x: number, shift: number) => number;
}

export const CURVES: Readonly<Record<string, CurveDef>> = {
  demand: {
    id: 'demand',
    label: 'D',
    axes: { x: 'Q', y: 'P' },
    domain: [0, 100],
    range: [0, 100],
    f: (q, s) => 85 - 0.75 * (q - s),
  },
  supply: {
    id: 'supply',
    label: 'S',
    axes: { x: 'Q', y: 'P' },
    domain: [0, 100],
    range: [0, 100],
    f: (q, s) => 10 + 0.75 * (q - s),
  },
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Plot area inside a curve element (room for axis labels). */
export function plotArea(r: Rect): Rect {
  return { x: r.x + 28, y: r.y + 8, w: r.w - 44, h: r.h - 30 };
}

/** Path data of the curve at a given shift, clipped to the curve's range. */
export function curvePath(def: CurveDef, shift: number, plot: Rect, samples = 48): string {
  const [x0, x1] = def.domain;
  const [y0, y1] = def.range;
  const sx = (x: number) => plot.x + ((x - x0) / (x1 - x0)) * plot.w;
  const sy = (y: number) => plot.y + plot.h - ((y - y0) / (y1 - y0)) * plot.h;
  const r = (v: number) => Math.round(v * 10) / 10;
  let d = '';
  let pen = false;
  for (let i = 0; i <= samples; i++) {
    const x = x0 + ((x1 - x0) * i) / samples;
    const y = def.f(x, shift);
    if (y < y0 || y > y1) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${r(sx(x))},${r(sy(y))}`;
    pen = true;
  }
  return d;
}

/** Axes as path data (L-shape with arrow ticks). */
export function axesPath(plot: Rect): string {
  const { x, y, w, h } = plot;
  return `M${x},${y} L${x},${y + h} L${x + w},${y + h} M${x - 4},${y + 6} L${x},${y} L${x + 4},${y + 6} M${x + w - 6},${y + h - 4} L${x + w},${y + h} L${x + w - 6},${y + h + 4}`;
}

/** Ease-in-out shift value at time t ∈ [0, 1]. */
export function shiftAt(from: number, to: number, t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const e = c < 0.5 ? 2 * c * c : 1 - (-2 * c + 2) ** 2 / 2;
  return from + (to - from) * e;
}
