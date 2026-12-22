// Pure part of the pen add-on (no Excalidraw import), unit-tested in Node.
// Extends SPIKE-05 with ADR 0001 pressure normalisation, clamping, mid-stroke dropout hold,
// zoom-adjusted distance merging, and promotion/fallback for edge-case `pointerdown` pressures.
import { clampPressure, isFakePressure, type StrokeInputKind } from './config';

export type Sample = { x: number; y: number; p: number };

export type PressureReason = 'real' | 'not-a-pen' | 'all-zero' | 'constant-0.5' | 'constant';

export interface AppendSamplesOptions {
  /** Minimum distance between consecutive points in scene px (0 = skip exact duplicates only). */
  readonly minDistance?: number | undefined;
  /** Allow promoting a `simulatePressure: true` stroke to real pressure on a non-fake sample. */
  readonly allowPromote?: boolean | undefined;
  /** Pressure reported on `pointerdown` (used to backfill when promoting to real pressure). */
  readonly initialPressure?: number | undefined;
}

export interface AppendSamplesResult {
  points: [number, number][];
  pressures: number[];
  simulatePressure: boolean;
  added: number;
  backfilled: boolean;
  promoted: boolean;
  pressureUpdated: boolean;
}

export interface FinalizedStrokePressure {
  pressures: number[];
  simulatePressure: boolean;
  reason: PressureReason;
  tailFixed: boolean;
}

function lastPositive(pressures: readonly number[]): number | null {
  for (let i = pressures.length - 1; i >= 0; i--) {
    const v = pressures[i]!;
    if (v > 0) return v;
  }
  return null;
}

/**
 * Pressures of a finished pen stroke with the trailing zero fixed: Excalidraw appends the
 * `pointerup` point with the event's pressure, which is 0 for a pen leaving the surface, so
 * every stroke would end in a thin tail. Trailing zeros take the last real pressure.
 * Returns null when nothing has to change (simulated pressure, no zero tail, all zeros).
 */
export function fixTailPressure(el: {
  pressures: readonly number[];
  simulatePressure: boolean;
}): number[] | null {
  const p = el.pressures;
  if (el.simulatePressure || p.length < 2 || p.at(-1) !== 0) return null;
  let i = p.length - 2;
  while (i >= 0 && p[i] === 0) i--;
  if (i < 0) return null;
  const real = p[i]!;
  return p.map((v, j) => (j > i ? real : v));
}

/**
 * Normalise and validate the pressures of a finished stroke (after Excalidraw's `pointerup`).
 * - Non-pen strokes → `simulatePressure: true`, empty `pressures`.
 * - Pen strokes with no pressure sensor data (all zero, constant `0.5`, constant `1`) →
 *   `simulatePressure: true`, empty `pressures`.
 * - Pen strokes with real pressure → leading zeros take the first real value, mid-stroke zero
 *   dropouts hold the previous real value, trailing zeros (lift-off) take the last real value,
 *   and out-of-range values are clamped to `[0, 1]`.
 * Returns `null` when the element already matches the normalised state.
 */
export function finalizeStrokePressure(
  el: { pressures: readonly number[]; simulatePressure: boolean },
  kind: StrokeInputKind = 'pen',
): FinalizedStrokePressure | null {
  if (el.simulatePressure) return null;
  if (kind !== 'pen') {
    return { pressures: [], simulatePressure: true, reason: 'not-a-pen', tailFixed: false };
  }
  if (el.pressures.length === 0) return null;
  const clamped = el.pressures.map(clampPressure);
  const first = clamped.findIndex((p) => p > 0);
  if (first === -1) {
    return { pressures: [], simulatePressure: true, reason: 'all-zero', tailFixed: false };
  }
  let last = clamped.length - 1;
  while (last > first && clamped[last] === 0) last--;
  const realSlice = clamped.slice(first, last + 1);
  if (
    realSlice.length >= 2 &&
    realSlice.every((p) => p === realSlice[0]) &&
    isFakePressure(realSlice[0]!)
  ) {
    return {
      pressures: [],
      simulatePressure: true,
      reason: realSlice[0] === 0.5 ? 'constant-0.5' : 'constant',
      tailFixed: false,
    };
  }
  const tailFixed = clamped.length >= 2 && clamped.at(-1) === 0;
  const leadingFixed = first > 0;
  const out = clamped.map((p, i) => {
    if (i < first) return clamped[first]!;
    if (i > last) return clamped[last]!;
    return p;
  });
  let midFixed = false;
  for (let i = first + 1; i <= last; i++) {
    if (out[i] === 0) {
      out[i] = out[i - 1]!;
      midFixed = true;
    }
  }
  const clampedChanged = clamped.some((v, i) => v !== el.pressures[i]);
  if (!tailFixed && !leadingFixed && !midFixed && !clampedChanged) return null;
  return { pressures: out, simulatePressure: false, reason: 'real', tailFixed };
}

/** Append samples to points/pressures (pure; exported for unit tests). */
export function appendSamples(
  el: {
    x: number;
    y: number;
    points: readonly (readonly [number, number])[];
    pressures: readonly number[];
    simulatePressure: boolean;
  },
  samples: readonly Sample[],
  options?: AppendSamplesOptions,
): AppendSamplesResult {
  const minDistance =
    options?.minDistance !== undefined && options.minDistance > 0 ? options.minDistance : 0;
  const allowPromote = options?.allowPromote === true;
  const points = el.points.map(([x, y]) => [x, y] as [number, number]);
  let pressures = el.pressures.map(clampPressure);
  let simulatePressure = el.simulatePressure;
  let added = 0;
  let backfilled = false;
  let promoted = false;
  let pressureUpdated = false;

  const promote = (fallback: number, priorCount: number) => {
    simulatePressure = false;
    promoted = true;
    const init =
      options?.initialPressure !== undefined ? clampPressure(options.initialPressure) : 0;
    const fill = init > 0 ? init : fallback;
    pressures = Array.from({ length: priorCount }, () => fill);
  };

  for (const s of samples) {
    const p = clampPressure(s.p);
    const dx = s.x - el.x;
    const dy = s.y - el.y;
    const last = points.at(-1);
    const tooClose =
      last !== undefined &&
      (minDistance > 0
        ? Math.hypot(dx - last[0], dy - last[1]) < minDistance
        : last[0] === dx && last[1] === dy);

    if (tooClose) {
      if (simulatePressure && allowPromote && !isFakePressure(p)) {
        promote(p, Math.max(0, points.length - 1));
        pressures.push(p);
        pressureUpdated = true;
        continue;
      }
      if (!simulatePressure && p > 0 && pressures.length > 0) {
        if (pressures.every((v) => v === 0)) {
          pressures = pressures.map(() => p);
          backfilled = true;
        } else if (p > pressures.at(-1)!) {
          // Keep the stronger pressure of merged samples (a pen pressed in place).
          pressures[pressures.length - 1] = p;
          pressureUpdated = true;
        }
      }
      continue;
    }

    points.push([dx, dy]);
    added++;
    if (simulatePressure && allowPromote && !isFakePressure(p)) {
      promote(p, points.length - 1);
    }
    if (!simulatePressure) {
      if (p > 0) {
        if (pressures.length > 0 && pressures.every((v) => v === 0)) {
          pressures = pressures.map(() => p);
          backfilled = true;
        }
        pressures.push(p);
      } else {
        // Hold the last real pressure on a mid-stroke zero dropout; keep leading zeros until real
        // pressure arrives so they can be back-filled.
        const held = lastPositive(pressures);
        pressures.push(held ?? 0);
      }
    }
  }
  return { points, pressures, simulatePressure, added, backfilled, promoted, pressureUpdated };
}
