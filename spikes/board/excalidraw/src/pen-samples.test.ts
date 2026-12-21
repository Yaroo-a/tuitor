import { describe, expect, it } from 'vitest';
import { appendSamples } from './pen-samples';

const el = (over: Partial<Parameters<typeof appendSamples>[0]> = {}) => ({
  x: 100,
  y: 50,
  points: [[0, 0]] as [number, number][],
  pressures: [0.4],
  simulatePressure: false,
  ...over,
});

describe('appendSamples (coalesced samples into a live freedraw element)', () => {
  it('appends samples as element-relative points with their pressures', () => {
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

  it('skips a sample equal to the last point (Excalidraw already appended it)', () => {
    const r = appendSamples(
      el({
        points: [
          [0, 0],
          [1, 1],
        ],
        pressures: [0.4, 0.5],
      }),
      [{ x: 101, y: 51, p: 0.5 }],
    );
    expect(r.added).toBe(0);
    expect(r.points).toHaveLength(2);
  });

  it('back-fills leading zero pressure (pen reporting 0 on pointerdown)', () => {
    const r = appendSamples(el({ pressures: [0] }), [
      { x: 101, y: 50, p: 0 },
      { x: 102, y: 50, p: 0.3 },
    ]);
    expect(r.backfilled).toBe(true);
    expect(r.pressures).toEqual([0.3, 0.3, 0.3]);
  });

  it('does not record pressures for a simulated stroke', () => {
    const r = appendSamples(el({ simulatePressure: true, pressures: [] }), [
      { x: 105, y: 55, p: 0.5 },
    ]);
    expect(r.pressures).toEqual([]);
    expect(r.points).toEqual([
      [0, 0],
      [5, 5],
    ]);
  });

  it('keeps points and pressures the same length', () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({ x: 100 + i + 1, y: 50, p: i / 20 }));
    const r = appendSamples(el(), samples);
    expect(r.points.length).toBe(r.pressures.length);
  });
});
