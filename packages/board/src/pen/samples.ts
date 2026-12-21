// Pure part of the pen add-on (no Excalidraw import), unit-tested in Node. From SPIKE-05.

export type Sample = { x: number; y: number; p: number };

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
): { points: [number, number][]; pressures: number[]; added: number; backfilled: boolean } {
  const points = el.points.map(([x, y]) => [x, y] as [number, number]);
  let pressures = [...el.pressures];
  let added = 0;
  let backfilled = false;
  for (const s of samples) {
    const dx = s.x - el.x;
    const dy = s.y - el.y;
    const last = points.at(-1);
    if (last && last[0] === dx && last[1] === dy) continue;
    points.push([dx, dy]);
    added++;
    if (!el.simulatePressure) {
      if (s.p > 0 && pressures.length > 0 && pressures.every((v) => v === 0)) {
        pressures = pressures.map(() => s.p);
        backfilled = true;
      }
      pressures.push(s.p);
    }
  }
  return { points, pressures, added, backfilled };
}
