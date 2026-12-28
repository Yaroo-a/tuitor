// Pen pressure detection and smoothing parameters (BOARD-02, ADR 0001, ADR 0005).
// Pure (no Excalidraw import), unit-tested in Node.
//
// Excalidraw 0.18.1 hard-codes perfect-freehand's `getStroke` options inside its freedraw
// renderer (`getFreeDrawSvgPath`). Without patching `node_modules` (which ADR 0005 forbids),
// only `simulatePressure`, per-point `pressures`, coalesced sample ingestion, point distance
// merging, start/dropout/tail pressure repair, and foreign-pointer rejection are configurable.

/** Input device kind decided on pointerdown. */
export type StrokeInputKind = 'pen' | 'mouse' | 'touch';

/**
 * Pressures that do not carry sensor information:
 * - `0`: hover / missing initial pressure on pointerdown or lift-off on pointerup;
 * - `0.5`: mouse or pen without a pressure sensor;
 * - `1`: binary button / uncalibrated constant full pressure.
 */
export const FAKE_PRESSURES: ReadonlySet<number> = new Set([0, 0.5, 1]);

/**
 * Minimum spacing between consecutive samples in CSS px (zoom-adjusted), matching ADR 0001
 * ("Точки ближче 1 px (з урахуванням зуму) tldraw зливає").
 */
export const MIN_SAMPLE_DISTANCE_PX = 1;

/**
 * Starting perfect-freehand parameters from `docs/adr/0001-pen.md` (tldraw 5.7 reference).
 * Stored here as the documented target; Excalidraw 0.18.1 does not let us pass most of them.
 */
export const ADR_0001_SMOOTHING_PARAMS = {
  pen: {
    sizeFormula: '1 + strokeWidth * 1.2',
    thinning: 0.62,
    streamline: 0.62,
    smoothing: 0.62,
    easing: 't * 0.65 + sin(t * pi / 2) * 0.35',
    pressureScale: 1.25,
    simulatePressure: false,
  },
  mouse: {
    sizeFormula: 'strokeWidth',
    thinning: 0.5,
    streamlineRange: [0.64, 0.74] as const,
    smoothing: 0.62,
    easing: 'easeOutSine',
    pressureScale: 1,
    simulatePressure: true,
  },
  minSampleDistancePx: MIN_SAMPLE_DISTANCE_PX,
} as const;

/**
 * Effective freedraw parameters actually executed by Excalidraw 0.18.1 (`getFreeDrawSvgPath`).
 * `configurable: false` fields are hard-coded inside Excalidraw and cannot be changed without
 * patching `node_modules`.
 *
 * We intentionally keep `pressureScale: 1` (raw `[0, 1]` pressures) instead of pre-multiplying
 * by ADR 0001's `1.25`: scaling stored element pressures would saturate values >= 0.8 and lose
 * the student's real pressure curve in serialized strokes.
 */
export const EXCALIDRAW_FREEDRAW_PARAMS = {
  excalidrawVersion: '0.18.1',
  sizeMultiplier: { value: 4.25, configurable: false },
  strokeWidthInput: {
    value: '0.25 | 0.5 | 1 (default 0.5, see stroke-width.ts)',
    configurable: true,
  },
  thinning: { value: 0.6, configurable: false },
  streamline: { value: 0.5, configurable: false },
  smoothing: { value: 0.5, configurable: false },
  easing: { value: 'easeOutSine', configurable: false },
  pressureScale: { value: 1, configurable: false },
  simulatePressure: { value: 'controlled by pen add-on', configurable: true },
  coalescedEvents: { value: 'ingested by pen add-on', configurable: true },
  minSampleDistancePx: { value: MIN_SAMPLE_DISTANCE_PX, configurable: true },
  foreignPointerFilter: { value: 'enforced by pen add-on', configurable: true },
} as const;

/** Clamp a raw PointerEvent pressure to `[0, 1]`; non-finite values become `0`. */
export function clampPressure(p: number): number {
  if (!Number.isFinite(p) || p <= 0) return 0;
  if (p >= 1) return 1;
  return p;
}

/** True for non-informative pressure values (`0`, `0.5`, `1`). */
export function isFakePressure(p: number): boolean {
  return FAKE_PRESSURES.has(clampPressure(p));
}

/**
 * Decide stroke input kind on `pointerdown` (ADR 0001, SPIKE-04).
 * - `pointerType: "pen"` stays `"pen"` even when `pressure === 0` on `pointerdown`.
 * - `"mouse"` with a non-fake pressure (e.g. `0.37`) is treated as `"pen"` (some X11 tablet
 *   drivers report as mouse).
 * - `"touch"` stays `"touch"`.
 */
export function detectStrokeInput(pointerType: string, pressure: number): StrokeInputKind {
  if (pointerType === 'pen') return 'pen';
  if (pointerType === 'touch') return 'touch';
  return isFakePressure(pressure) ? 'mouse' : 'pen';
}

/** Convert `MIN_SAMPLE_DISTANCE_PX` (CSS px) to scene px at the given canvas zoom. */
export function minDistanceInScene(zoom: number): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return MIN_SAMPLE_DISTANCE_PX / z;
}
