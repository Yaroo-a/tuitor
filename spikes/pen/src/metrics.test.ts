import { describe, expect, it } from 'vitest';
import { median, range, rateHz, summarize, type PointerSample } from './metrics';

const base: PointerSample = {
  t: 0,
  type: 'pointermove',
  source: 'event',
  pointerType: 'mouse',
  pointerId: 1,
  pressure: 0.5,
  tangentialPressure: 0,
  tiltX: 0,
  tiltY: 0,
  twist: 0,
  width: 1,
  height: 1,
  x: 0,
  y: 0,
  button: -1,
  buttons: 1,
  coalesced: 1,
};

describe('metrics', () => {
  it('range counts distinct values', () => {
    expect(range([0.5, 0.5, 0.5])).toEqual({ min: 0.5, max: 0.5, distinct: 1 });
    expect(range([0.1, 0.9])).toEqual({ min: 0.1, max: 0.9, distinct: 2 });
    expect(range([])).toBeNull();
  });

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('rateHz ignores zero intervals and stroke gaps', () => {
    // 8 ms cadence = 125 Hz, a duplicate timestamp and a 500 ms pause.
    expect(rateHz([0, 8, 8, 16, 24, 524, 532])).toBe(125);
    expect(rateHz([0])).toBeNull();
  });

  it('mouse: constant 0.5 pressure is not "real" pressure', () => {
    const s = [0, 16, 32].map((t) => ({ ...base, t }));
    const [m] = summarize(s);
    expect(m?.pointerType).toBe('mouse');
    expect(m?.moveHz).toBe(62.5);
    expect(m?.pressureVaries).toBe(false);
    expect(m?.tiltReported).toBe(false);
  });

  it('pen: varying pressure and tilt, coalesced samples counted separately', () => {
    const pen: PointerSample[] = [0, 16, 32].flatMap((t, i) => [
      { ...base, t, pointerType: 'pen', pressure: 0.2 + i * 0.3, tiltX: 10 * i, coalesced: 2 },
      { ...base, t: t - 4, source: 'coalesced' as const, pointerType: 'pen', pressure: 0.2 },
      { ...base, t, source: 'coalesced' as const, pointerType: 'pen', pressure: 0.2 },
    ]);
    const [p] = summarize(pen);
    expect(p?.pressureVaries).toBe(true);
    expect(p?.tiltReported).toBe(true);
    expect(p?.coalescedSamples).toBe(6);
    expect(p?.coalescedPerEvent).toBe(2);
    expect(p?.coalescedHz).toBe(250);
  });
});
