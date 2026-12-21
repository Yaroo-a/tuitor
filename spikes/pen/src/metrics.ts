// Pure statistics over recorded pointer samples. No DOM access, so it is unit-tested
// in Node (metrics.test.ts) and reused by the overlay, the JSON export and the self-test.

/** 'mouse' | 'pen' | 'touch', or whatever else the engine reports. */
export type PointerKind = string;

/** One pointer sample. `source` tells whether it is the dispatched event itself,
 *  one of its coalesced samples, or a `pointerrawupdate` event. */
export interface PointerSample {
  t: number; // event.timeStamp, ms
  type: string; // pointerdown | pointermove | pointerup | pointerrawupdate
  source: 'event' | 'coalesced' | 'raw';
  pointerType: PointerKind;
  pointerId: number;
  pressure: number;
  tangentialPressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  /** altitudeAngle / azimuthAngle (radians) when the engine provides them. */
  altitude?: number;
  azimuth?: number;
  width: number;
  height: number;
  x: number;
  y: number;
  button: number;
  buttons: number;
  /** For `event` samples: number of coalesced samples carried by that event. */
  coalesced?: number;
}

export interface Range {
  min: number;
  max: number;
  /** Count of distinct values, rounded to 3 decimals. 1 means "constant". */
  distinct: number;
}

export interface KindSummary {
  pointerType: PointerKind;
  events: number;
  coalescedSamples: number;
  rawUpdates: number;
  /** Median dispatched pointermove rate while a button is pressed, Hz. */
  moveHz: number | null;
  /** Median coalesced (device-level) sample rate while pressed, Hz. */
  coalescedHz: number | null;
  /** Median pointerrawupdate rate while pressed, Hz. */
  rawHz: number | null;
  /** Mean coalesced samples per pointermove. */
  coalescedPerEvent: number | null;
  pressure: Range | null;
  pressedPressure: Range | null;
  tiltX: Range | null;
  tiltY: Range | null;
  twist: Range | null;
  /** True when pressure varies while pressed (real pressure, not the 0.5 constant). */
  pressureVaries: boolean;
  /** True when tilt is reported (any non-zero tilt). */
  tiltReported: boolean;
}

export function range(values: readonly number[]): Range | null {
  if (values.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  const seen = new Set<number>();
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    seen.add(Math.round(v * 1000) / 1000);
  }
  return { min, max, distinct: seen.size };
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Rate in Hz from timestamps: median of 1000 / interval over consecutive samples.
 * Zero intervals (several coalesced samples with one timestamp) are dropped; gaps longer
 * than `maxGapMs` (pen lifted, pause) are treated as stroke breaks, not as slow samples.
 */
export function rateHz(timestamps: readonly number[], maxGapMs = 100): number | null {
  const rates: number[] = [];
  for (let i = 1; i < timestamps.length; i++) {
    const dt = timestamps[i]! - timestamps[i - 1]!;
    if (dt > 0 && dt <= maxGapMs) rates.push(1000 / dt);
  }
  const m = median(rates);
  return m === null ? null : Math.round(m * 10) / 10;
}

export function summarize(samples: readonly PointerSample[]): KindSummary[] {
  const kinds = [...new Set(samples.map((s) => s.pointerType))];
  return kinds.map((pointerType) => {
    const own = samples.filter((s) => s.pointerType === pointerType);
    const events = own.filter((s) => s.source === 'event');
    const moves = events.filter((s) => s.type === 'pointermove');
    const pressed = (s: PointerSample) => s.buttons !== 0;
    const coalesced = own.filter((s) => s.source === 'coalesced');
    const raw = own.filter((s) => s.source === 'raw');
    const pressedEvents = events.filter(pressed);
    const pressedPressure = range(pressedEvents.map((s) => s.pressure));
    const tiltValues = events.flatMap((s) => [s.tiltX, s.tiltY]);
    const perEvent = moves.map((s) => s.coalesced ?? 0);
    return {
      pointerType,
      events: events.length,
      coalescedSamples: coalesced.length,
      rawUpdates: raw.length,
      moveHz: rateHz(moves.filter(pressed).map((s) => s.t)),
      coalescedHz: rateHz(coalesced.filter(pressed).map((s) => s.t)),
      rawHz: rateHz(raw.filter(pressed).map((s) => s.t)),
      coalescedPerEvent:
        perEvent.length === 0
          ? null
          : Math.round((perEvent.reduce((a, b) => a + b, 0) / perEvent.length) * 100) / 100,
      pressure: range(events.map((s) => s.pressure)),
      pressedPressure,
      tiltX: range(events.map((s) => s.tiltX)),
      tiltY: range(events.map((s) => s.tiltY)),
      twist: range(events.map((s) => s.twist)),
      pressureVaries: pressedPressure !== null && pressedPressure.distinct > 1,
      tiltReported: tiltValues.some((v) => v !== 0),
    };
  });
}
