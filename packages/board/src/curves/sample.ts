// Pure curve sampling, coordinate mapping, clipping, and shift easing (BOARD-05).
// No DOM, no Excalidraw imports.
import type { Rect } from '../layout';
import { DEFAULT_SAMPLE_COUNT } from './catalog';
import type { CurveDef, CurveFormula, CurveSeriesDef, CurveStyle } from './types';

export type Point2D = readonly [number, number];

export interface PlotArea {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Plot area inside a curve item box (reserves room for title and axis labels). */
export function plotArea(box: Rect): PlotArea {
  const left = 30;
  const right = 28;
  const top = 26;
  const bottom = 28;
  return {
    x: box.x + left,
    y: box.y + top,
    w: Math.max(20, box.w - left - right),
    h: Math.max(20, box.h - top - bottom),
  };
}

/** Resolve merged style for a series entry. */
export function resolveSeriesStyle(def: CurveDef, series: CurveSeriesDef): CurveStyle {
  return {
    strokeColor: series.style?.strokeColor ?? def.defaultStyle.strokeColor,
    strokeWidth: series.style?.strokeWidth ?? def.defaultStyle.strokeWidth,
    strokeStyle: series.style?.strokeStyle ?? def.defaultStyle.strokeStyle,
  };
}

/** Whether a formula actually depends on `shift`. Static reference series can skip animation frames. */
export function formulaShifts(formula: CurveFormula): boolean {
  switch (formula.kind) {
    case 'linear':
    case 'vertical':
    case 'polynomial':
    case 'hyperbola':
      return (formula.shiftAxis ?? 'none') !== 'none' && (formula.shiftScale ?? 1) !== 0;
    case 'average-polynomial':
    case 'frontier':
    case 'budget-line':
      return (formula.shiftScale ?? 1) !== 0;
  }
}

function evalPolynomial(coeffs: readonly number[], u: number): number {
  let acc = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = acc * u + (coeffs[i] ?? 0);
  }
  return acc;
}

/** Evaluate a series formula at sample parameter `t ∈ [0, 1]` in data coordinates `(x, y)`. */
export function evaluateSeriesDataPoint(
  formula: CurveFormula,
  t: number,
  shift: number,
  domain: readonly [number, number],
  range: readonly [number, number],
): Point2D | null {
  const [x0, x1] = domain;
  const [y0, y1] = range;
  const scale = formula.shiftScale ?? 1;
  const s = shift * scale;

  let x: number;
  let y: number;

  switch (formula.kind) {
    case 'linear': {
      const axis = formula.shiftAxis ?? 'none';
      x = x0 + (x1 - x0) * t;
      const sx = axis === 'horizontal' ? s : 0;
      const sy = axis === 'vertical' || axis === 'intercept' ? s : 0;
      y = formula.intercept + formula.slope * (x - sx) + sy;
      break;
    }
    case 'vertical': {
      const axis = formula.shiftAxis ?? 'none';
      x = formula.at + (axis === 'horizontal' ? s : 0);
      y = y0 + (y1 - y0) * t;
      break;
    }
    case 'polynomial': {
      const axis = formula.shiftAxis ?? 'none';
      x = x0 + (x1 - x0) * t;
      const u = x - (axis === 'horizontal' ? s : 0);
      y = evalPolynomial(formula.coeffs, u) + (axis === 'vertical' ? s : 0);
      break;
    }
    case 'hyperbola': {
      const axis = formula.shiftAxis ?? 'none';
      const power = formula.power ?? 1;
      x = x0 + (x1 - x0) * t;
      if (x <= 0 && !Number.isInteger(power)) return null;
      const denom = Math.pow(x, power);
      if (denom === 0 || !Number.isFinite(denom)) return null;
      let k = formula.numerator;
      if (axis === 'numerator-sq') {
        const root = Math.sqrt(Math.max(0, formula.numerator)) + s;
        k = root > 0 ? root * root : 0;
      }
      const off = (formula.offset ?? 0) + (axis === 'vertical' ? s : 0);
      y = off + k / denom;
      break;
    }
    case 'average-polynomial': {
      x = x0 + (x1 - x0) * t;
      if (x === 0) return null;
      y = (formula.fixed + s) / x + evalPolynomial(formula.coeffs, x);
      break;
    }
    case 'frontier': {
      const rx = Math.max(0, formula.rx + s);
      const ry = Math.max(0, formula.ry + s);
      const theta = t * (Math.PI / 2);
      x = rx * Math.cos(theta);
      y = ry * Math.sin(theta);
      break;
    }
    case 'budget-line': {
      const m = Math.max(0, formula.income + s);
      x = (m / formula.priceX) * t;
      y = (m / formula.priceY) * (1 - t);
      break;
    }
  }

  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

/**
 * Sample a series in data space `(x, y)` across `samples + 1` points.
 * Every returned point has finite `x` and `y`.
 */
export function sampleSeriesDataPoints(
  def: CurveDef,
  series: CurveSeriesDef,
  shift: number,
  samples = series.samples ?? DEFAULT_SAMPLE_COUNT,
): Point2D[] {
  const domain = series.domain ?? def.domain;
  const count = Math.max(2, samples);
  const pts: Point2D[] = [];
  for (let i = 0; i <= count; i++) {
    const pt = evaluateSeriesDataPoint(series.formula, i / count, shift, domain, def.range);
    if (pt) pts.push(pt);
  }
  return pts;
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

export interface LinearGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly points: [number, number][];
}

/**
 * Convert item-local polyline points into Excalidraw linear element geometry:
 * element `(x, y)` sits at the first point, `points` are relative to it (`points[0] = [0, 0]`),
 * and `width`/`height` are the point bounding-box extents.
 */
export function linearElementGeometry(
  pts: readonly Point2D[],
  originX: number,
  originY: number,
): LinearGeometry {
  const first = pts[0]!;
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  const points: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const dx = p[0] - first[0];
    const dy = p[1] - first[1];
    if (dx < minX) minX = dx;
    if (dx > maxX) maxX = dx;
    if (dy < minY) minY = dy;
    if (dy > maxY) maxY = dy;
    points.push([dx, dy]);
  }
  return {
    x: originX + first[0],
    y: originY + first[1],
    width: maxX - minX,
    height: maxY - minY,
    points,
  };
}

/** Liang–Barsky clipping of segment `a → b` against axis-aligned box `[x0, x1] × [y0, y1]`. */
function clipSegment(
  a: Point2D,
  b: Point2D,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): readonly [Point2D, Point2D] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;

  const edges: readonly (readonly [number, number])[] = [
    [-dx, a[0] - x0],
    [dx, x1 - a[0]],
    [-dy, a[1] - y0],
    [dy, y1 - a[1]],
  ];

  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }

  const clampX = (x: number) => Math.min(x1, Math.max(x0, x));
  const clampY = (y: number) => Math.min(y1, Math.max(y0, y));
  return [
    [clampX(a[0] + t0 * dx), clampY(a[1] + t0 * dy)],
    [clampX(a[0] + t1 * dx), clampY(a[1] + t1 * dy)],
  ];
}

/**
 * Project a series into plot-local px coordinates, clipping line segments at the curve's
 * `[domain, range]` bounds instead of dropping out-of-range points.
 * Coordinates are relative to the curve item's top-left corner (matching `plotArea`).
 */
export function seriesPointsInPlot(
  def: CurveDef,
  series: CurveSeriesDef,
  shift: number,
  plot: PlotArea,
  samples = series.samples ?? DEFAULT_SAMPLE_COUNT,
): Point2D[] {
  const [x0, x1] = def.domain;
  const [y0, y1] = def.range;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const sx = (x: number) => plot.x + ((x - x0) / dx) * plot.w;
  const sy = (y: number) => plot.y + plot.h - ((y - y0) / dy) * plot.h;

  const dataPts = sampleSeriesDataPoints(def, series, shift, samples);
  const out: Point2D[] = [];
  const pushPoint = (x: number, y: number) => {
    const rx = round1(sx(x));
    const ry = round1(sy(y));
    const prev = out[out.length - 1];
    if (prev && prev[0] === rx && prev[1] === ry) return;
    out.push([rx, ry]);
  };

  for (let i = 1; i < dataPts.length; i++) {
    const clipped = clipSegment(dataPts[i - 1]!, dataPts[i]!, x0, x1, y0, y1);
    if (!clipped) continue;
    pushPoint(clipped[0][0], clipped[0][1]);
    pushPoint(clipped[1][0], clipped[1][1]);
  }
  return out;
}

/** Axes L-polyline points (top of y-axis → origin → end of x-axis) in item-local px. */
export function axesPolylinePoints(plot: PlotArea): readonly [Point2D, Point2D, Point2D] {
  return [
    [round1(plot.x), round1(plot.y)],
    [round1(plot.x), round1(plot.y + plot.h)],
    [round1(plot.x + plot.w), round1(plot.y + plot.h)],
  ];
}

/** Arrowhead polylines for y-axis (pointing up) and x-axis (pointing right). */
export function axesArrowheads(plot: PlotArea): {
  yHead: readonly [Point2D, Point2D, Point2D];
  xHead: readonly [Point2D, Point2D, Point2D];
} {
  const tip = 5;
  return {
    yHead: [
      [round1(plot.x - tip), round1(plot.y + tip + 2)],
      [round1(plot.x), round1(plot.y)],
      [round1(plot.x + tip), round1(plot.y + tip + 2)],
    ],
    xHead: [
      [round1(plot.x + plot.w - tip - 2), round1(plot.y + plot.h - tip)],
      [round1(plot.x + plot.w), round1(plot.y + plot.h)],
      [round1(plot.x + plot.w - tip - 2), round1(plot.y + plot.h + tip)],
    ],
  };
}

/** Place a series label slightly offset from its rightmost plotted point, clamped inside the item. */
export function seriesLabelOffset(
  pts: readonly Point2D[],
  plot: PlotArea,
  index: number,
): { x: number; y: number } {
  if (pts.length === 0) {
    return { x: round1(plot.x + plot.w - 22), y: round1(plot.y + 8 + index * 16) };
  }
  const anchor = pts[pts.length - 1]!;
  const maxX = plot.x + plot.w - 4;
  const x = Math.min(maxX, anchor[0] + 4);
  const y = Math.max(plot.y, Math.min(plot.y + plot.h - 14, anchor[1] - 10));
  return { x: round1(x), y: round1(y) };
}

/** Ease-in-out quadratic shift interpolation for `t ∈ [0, 1]`. Exact at `t <= 0` and `t >= 1`. */
export function shiftAt(from: number, to: number, t: number): number {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  return from + (to - from) * e;
}

/** Deterministic Excalidraw element ids derived from a contract curve element id. */
export const curveElementIds = {
  axes: (curveId: string): string => `${curveId}-axes`,
  yHead: (curveId: string): string => `${curveId}-yhead`,
  xHead: (curveId: string): string => `${curveId}-xhead`,
  title: (curveId: string): string => `${curveId}-title`,
  yLabel: (curveId: string): string => `${curveId}-ylab`,
  xLabel: (curveId: string): string => `${curveId}-xlab`,
  seriesLine: (curveId: string, seriesId: string): string => `${curveId}-series-${seriesId}`,
  seriesLabel: (curveId: string, seriesId: string): string => `${curveId}-label-${seriesId}`,
} as const;
