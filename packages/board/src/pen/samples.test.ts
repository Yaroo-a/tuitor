import { describe, expect, it } from 'vitest';
import { appendSamples, fixTailPressure } from './samples';

const el = (over: Partial<Parameters<typeof appendSamples>[0]> = {}) => ({
  x: 100,
  y: 50,
  points: [[0, 0]] as [number, number][],
  pressures: [0.4],
  simulatePressure: false,
  ...over,
});

describe('appendSamples (coalesced pen samples)', () => {
  it('appends every sample relative to the element origin with its pressure', () => {
    const r = appendSamples(el(), [
      { x: 101, y: 51, p: 0.5 },
      { x: 103, y: 52, p: 0.6 },
    ]);
    expect(r.points).toEqual([
      [0, 0],
      [1, 1],
      [3, 2],
    ]);
    expect(r.pressures).toEqual([0.4, 0.5, 0.6]);
    expect(r.added).toBe(2);
  });

  it('skips a sample identical to the previous point', () => {
    const r = appendSamples(el(), [{ x: 100, y: 50, p: 0.9 }]);
    expect(r.added).toBe(0);
  });

  it('back-fills leading zero pressures with the first real value', () => {
    const r = appendSamples(el({ pressures: [0] }), [
      { x: 101, y: 50, p: 0 },
      { x: 102, y: 50, p: 0.35 },
    ]);
    expect(r.backfilled).toBe(true);
    expect(r.pressures).toEqual([0.35, 0.35, 0.35]);
  });

  it('does not record pressures for simulated strokes (mouse, constant 0.5)', () => {
    const r = appendSamples(el({ simulatePressure: true, pressures: [] }), [
      { x: 105, y: 50, p: 0.5 },
    ]);
    expect(r.pressures).toEqual([]);
    expect(r.points).toHaveLength(2);
  });
});

describe('fixTailPressure (pointerup appends pressure 0)', () => {
  it('replaces the trailing zero with the last real pressure', () => {
    expect(fixTailPressure({ pressures: [0.3, 0.6, 0.7, 0], simulatePressure: false })).toEqual([
      0.3, 0.6, 0.7, 0.7,
    ]);
  });

  it('replaces several trailing zeros', () => {
    expect(fixTailPressure({ pressures: [0.5, 0, 0], simulatePressure: false })).toEqual([
      0.5, 0.5, 0.5,
    ]);
  });

  it('leaves strokes without a zero tail, simulated strokes and all-zero strokes alone', () => {
    expect(fixTailPressure({ pressures: [0.3, 0.6], simulatePressure: false })).toBeNull();
    expect(fixTailPressure({ pressures: [0.5, 0], simulatePressure: true })).toBeNull();
    expect(fixTailPressure({ pressures: [0, 0], simulatePressure: false })).toBeNull();
  });
});
