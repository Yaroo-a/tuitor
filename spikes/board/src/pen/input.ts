// Pen input: device detection, pressure normalisation, palm/mouse rejection. Pure: takes
// plain objects shaped like PointerEvent fields, so it is unit-tested without a DOM.
//
// Findings carried over from SPIKE-01 (docs/adr/0001-pen.md):
// - pointermove is frame-aligned (~60 Hz); the device rate is only in getCoalescedEvents().
// - mouse reports a constant pressure 0.5 while a button is pressed (0 in hover).
// - a pen may report pressure 0 on pointerdown; tldraw's heuristic then calls it a mouse.
// - a mouse/touchpad moving during a pen stroke must not break the stroke.

export type InputKind = 'pen' | 'mouse' | 'touch';

/** The PointerEvent fields we use. */
export interface PointerSample {
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
  pressure: number;
  buttons: number;
  t: number;
}

/** Pressure that does not carry information: hover/none (0), "no sensor" (0.5), binary (1). */
export const FAKE_PRESSURES: ReadonlySet<number> = new Set([0, 0.5, 1]);

/**
 * Device of a stroke, decided on pointerdown.
 * Unlike tldraw, `pointerType: "pen"` is a pen even with pressure 0 on pointerdown (pressure
 * often arrives one sample later). A "mouse" with a non-trivial pressure is a tablet whose
 * driver reports as mouse (some X11 setups), so it is treated as a pen.
 */
export function detectKind(down: Pick<PointerSample, 'pointerType' | 'pressure'>): InputKind {
  if (down.pointerType === 'pen') return 'pen';
  if (down.pointerType === 'touch') return 'touch';
  return FAKE_PRESSURES.has(down.pressure) ? 'mouse' : 'pen';
}

/** Pen eraser end / barrel eraser button (PointerEvent `buttons` bit 32). */
export function isEraserButton(e: Pick<PointerSample, 'buttons'>): boolean {
  return (e.buttons & 32) !== 0;
}

export interface NormalisedPressure {
  pressures: number[];
  /** true → the renderer simulates pressure from speed (perfect-freehand simulatePressure). */
  simulate: boolean;
  /** Why pressure is simulated, for logs/tests. */
  reason: 'real' | 'not-a-pen' | 'all-zero' | 'constant-0.5' | 'constant';
}

/**
 * Turns raw per-sample pressures into usable ones.
 * - mouse/touch → simulated;
 * - pen: leading zeros (pressure 0 on pointerdown) take the first real value, trailing zeros
 *   (lift-off) take the last real value; a pen stroke that never reports anything but 0, or only
 *   a constant 0.5 / constant value, has no pressure sensor data → simulated.
 */
export function normalisePressure(raw: readonly number[], kind: InputKind): NormalisedPressure {
  if (kind !== 'pen') return { pressures: raw.map(() => 0.5), simulate: true, reason: 'not-a-pen' };
  const first = raw.findIndex((p) => p > 0);
  if (first === -1) return { pressures: raw.map(() => 0.5), simulate: true, reason: 'all-zero' };
  let last = raw.length - 1;
  while (last > first && !(raw[last]! > 0)) last--;
  const out = raw.map((p, i) => (i < first ? raw[first]! : i > last ? raw[last]! : p));
  const real = raw.slice(first, last + 1);
  if (real.length > 2 && real.every((p) => p === real[0])) {
    return {
      pressures: out.map(() => 0.5),
      simulate: true,
      reason: real[0] === 0.5 ? 'constant-0.5' : 'constant',
    };
  }
  // Zeros in the middle of a pen stroke are dropouts, not lifts: hold the previous value.
  for (let i = first + 1; i <= last; i++) if (!(out[i]! > 0)) out[i] = out[i - 1]!;
  return { pressures: out, simulate: false, reason: 'real' };
}

/** Accumulates one stroke from the pointer that started it; foreign pointers are rejected. */
export class StrokeCapture {
  readonly kind: InputKind;
  readonly pointerId: number;
  readonly xs: number[] = [];
  readonly ys: number[] = [];
  readonly pressures: number[] = [];
  /** Samples from other pointers (mouse/touchpad/palm) that arrived during the stroke. */
  rejected = 0;
  /** Samples closer than `minDistance` to the previous one, merged away. */
  merged = 0;

  constructor(
    down: PointerSample,
    private readonly minDistance = 1,
  ) {
    this.kind = detectKind(down);
    this.pointerId = down.pointerId;
    this.add(down, true);
  }

  /** True if the sample belongs to this stroke. */
  accepts(e: Pick<PointerSample, 'pointerId'>): boolean {
    return e.pointerId === this.pointerId;
  }

  /** Adds coalesced samples of one pointermove. Returns how many were taken. */
  push(samples: readonly PointerSample[]): number {
    let taken = 0;
    for (const s of samples) {
      if (!this.accepts(s)) {
        this.rejected++;
        continue;
      }
      if (this.add(s, false)) taken++;
    }
    return taken;
  }

  get length(): number {
    return this.xs.length;
  }

  points(): { points: [number, number, number][]; pressure: NormalisedPressure } {
    const pressure = normalisePressure(this.pressures, this.kind);
    return {
      points: this.xs.map((x, i) => [x, this.ys[i]!, pressure.pressures[i]!]),
      pressure,
    };
  }

  private add(s: PointerSample, force: boolean): boolean {
    const n = this.xs.length;
    if (!force && n > 0) {
      const d = Math.hypot(s.x - this.xs[n - 1]!, s.y - this.ys[n - 1]!);
      if (d < this.minDistance) {
        // Keep the stronger pressure of merged samples (a pen pressed in place).
        if (s.pressure > this.pressures[n - 1]!) this.pressures[n - 1] = s.pressure;
        this.merged++;
        return false;
      }
    }
    this.xs.push(s.x);
    this.ys.push(s.y);
    this.pressures.push(s.pressure);
    return true;
  }
}
