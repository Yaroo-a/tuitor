import { describe, expect, it } from 'vitest';
import {
  ADR_0001_SMOOTHING_PARAMS,
  EXCALIDRAW_FREEDRAW_PARAMS,
  MIN_SAMPLE_DISTANCE_PX,
  clampPressure,
  detectStrokeInput,
  isFakePressure,
  minDistanceInScene,
} from './config';
import { appendSamples, finalizeStrokePressure, fixTailPressure } from './samples';

const el = (over: Partial<Parameters<typeof appendSamples>[0]> = {}) => ({
  x: 100,
  y: 50,
  points: [[0, 0]] as [number, number][],
  pressures: [0.4],
  simulatePressure: false,
  ...over,
});

describe('pen pressure config and mapping helpers', () => {
  it('clamps raw pressures to [0, 1] and maps non-finite values to 0', () => {
    expect(clampPressure(0.42)).toBe(0.42);
    expect(clampPressure(-0.2)).toBe(0);
    expect(clampPressure(1.5)).toBe(1);
    expect(clampPressure(Number.NaN)).toBe(0);
    expect(clampPressure(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampPressure(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('flags 0, 0.5 and 1 as non-informative fake pressures', () => {
    expect(isFakePressure(0)).toBe(true);
    expect(isFakePressure(0.5)).toBe(true);
    expect(isFakePressure(1)).toBe(true);
    expect(isFakePressure(-0.1)).toBe(true);
    expect(isFakePressure(1.2)).toBe(true);
    expect(isFakePressure(0.1)).toBe(false);
    expect(isFakePressure(0.37)).toBe(false);
    expect(isFakePressure(0.9)).toBe(false);
  });

  it('detects pen even with pressure 0 on pointerdown (ADR 0001)', () => {
    expect(detectStrokeInput('pen', 0)).toBe('pen');
    expect(detectStrokeInput('pen', 0.5)).toBe('pen');
    expect(detectStrokeInput('pen', 0.2)).toBe('pen');
  });

  it('detects mouse on fake pressures and treats mouse with real pressure as pen', () => {
    for (const p of [0, 0.5, 1]) expect(detectStrokeInput('mouse', p)).toBe('mouse');
    expect(detectStrokeInput('mouse', 0.37)).toBe('pen');
    expect(detectStrokeInput('touch', 0.2)).toBe('touch');
  });

  it('converts 1 CSS px minDistance to scene px at any zoom', () => {
    expect(minDistanceInScene(1)).toBe(MIN_SAMPLE_DISTANCE_PX);
    expect(minDistanceInScene(2)).toBe(0.5);
    expect(minDistanceInScene(0.5)).toBe(2);
    expect(minDistanceInScene(0)).toBe(MIN_SAMPLE_DISTANCE_PX);
    expect(minDistanceInScene(Number.NaN)).toBe(MIN_SAMPLE_DISTANCE_PX);
  });

  it('documents ADR 0001 target params vs hard-coded Excalidraw 0.18.1 params', () => {
    expect(ADR_0001_SMOOTHING_PARAMS.pen.simulatePressure).toBe(false);
    expect(ADR_0001_SMOOTHING_PARAMS.mouse.simulatePressure).toBe(true);
    expect(ADR_0001_SMOOTHING_PARAMS.pen.pressureScale).toBe(1.25);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.excalidrawVersion).toBe('0.18.1');
    expect(EXCALIDRAW_FREEDRAW_PARAMS.thinning.configurable).toBe(false);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.streamline.configurable).toBe(false);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.smoothing.configurable).toBe(false);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.easing.configurable).toBe(false);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.simulatePressure.configurable).toBe(true);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.coalescedEvents.configurable).toBe(true);
    expect(EXCALIDRAW_FREEDRAW_PARAMS.pressureScale.value).toBe(1);
  });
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
    expect(r.simulatePressure).toBe(false);
    expect(r.promoted).toBe(false);
  });

  it('skips a sample identical to the previous point and preserves the stronger pressure', () => {
    const r = appendSamples(el(), [{ x: 100, y: 50, p: 0.9 }]);
    expect(r.added).toBe(0);
    expect(r.pressureUpdated).toBe(true);
    expect(r.pressures).toEqual([0.9]);
  });

  it('merges samples closer than minDistance and keeps the stronger pressure', () => {
    const r = appendSamples(
      el({ pressures: [0.2] }),
      [
        { x: 100.3, y: 50.2, p: 0.7 },
        { x: 105, y: 50, p: 0.4 },
      ],
      { minDistance: 1 },
    );
    expect(r.added).toBe(1);
    expect(r.points).toEqual([
      [0, 0],
      [5, 0],
    ]);
    expect(r.pressures).toEqual([0.7, 0.4]);
  });

  it('back-fills leading zero pressures with the first real value', () => {
    const r = appendSamples(el({ pressures: [0] }), [
      { x: 101, y: 50, p: 0 },
      { x: 102, y: 50, p: 0.35 },
    ]);
    expect(r.backfilled).toBe(true);
    expect(r.pressures).toEqual([0.35, 0.35, 0.35]);
  });

  it('holds the last real pressure on a mid-stroke zero dropout', () => {
    const r = appendSamples(el({ pressures: [0.3] }), [
      { x: 102, y: 50, p: 0.4 },
      { x: 104, y: 50, p: 0 },
      { x: 106, y: 50, p: 0.6 },
    ]);
    expect(r.pressures).toEqual([0.3, 0.4, 0.4, 0.6]);
  });

  it('clamps out-of-range sample pressures to [0, 1]', () => {
    const r = appendSamples(el({ pressures: [0.3] }), [
      { x: 102, y: 50, p: 1.4 },
      { x: 104, y: 50, p: -0.5 },
    ]);
    expect(r.pressures).toEqual([0.3, 1, 1]);
  });

  it('does not record pressures for simulated strokes (mouse, constant 0.5)', () => {
    const r = appendSamples(el({ simulatePressure: true, pressures: [] }), [
      { x: 105, y: 50, p: 0.5 },
    ]);
    expect(r.pressures).toEqual([]);
    expect(r.points).toHaveLength(2);
    expect(r.simulatePressure).toBe(true);
    expect(r.promoted).toBe(false);
  });

  it('promotes a pen stroke that started at 0.5 once a real pressure arrives', () => {
    const r = appendSamples(
      el({
        simulatePressure: true,
        points: [
          [0, 0],
          [2, 0],
        ],
        pressures: [],
      }),
      [
        { x: 104, y: 50, p: 0.5 },
        { x: 106, y: 50, p: 0.35 },
        { x: 108, y: 50, p: 0.8 },
      ],
      { allowPromote: true, initialPressure: 0.5 },
    );
    expect(r.promoted).toBe(true);
    expect(r.simulatePressure).toBe(false);
    expect(r.points).toHaveLength(5);
    expect(r.pressures).toEqual([0.5, 0.5, 0.5, 0.35, 0.8]);
  });

  it('does not promote a mouse stroke even if a non-0.5 sample appears without allowPromote', () => {
    const r = appendSamples(el({ simulatePressure: true, pressures: [] }), [
      { x: 105, y: 50, p: 0.35 },
    ]);
    expect(r.promoted).toBe(false);
    expect(r.simulatePressure).toBe(true);
    expect(r.pressures).toEqual([]);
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

describe('finalizeStrokePressure (post-pointerup normalisation)', () => {
  it('fixes leading zeros, mid-stroke dropouts and trailing zeros on real pen strokes', () => {
    expect(
      finalizeStrokePressure({ pressures: [0, 0, 0.3, 0, 0.6, 0], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [0.3, 0.3, 0.3, 0.3, 0.6, 0.6],
      simulatePressure: false,
      reason: 'real',
      tailFixed: true,
    });
  });

  it('falls back to simulated pressure for all-zero pen strokes', () => {
    expect(
      finalizeStrokePressure({ pressures: [0, 0, 0], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [],
      simulatePressure: true,
      reason: 'all-zero',
      tailFixed: false,
    });
  });

  it('falls back to simulated pressure for constant 0.5 (including leading/trailing 0)', () => {
    expect(
      finalizeStrokePressure({ pressures: [0, 0.5, 0.5, 0.5, 0], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [],
      simulatePressure: true,
      reason: 'constant-0.5',
      tailFixed: false,
    });
  });

  it('falls back to simulated pressure for constant binary 1.0 pen strokes', () => {
    expect(
      finalizeStrokePressure({ pressures: [1, 1, 1, 0], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [],
      simulatePressure: true,
      reason: 'constant',
      tailFixed: false,
    });
  });

  it('keeps steady non-fake pen pressure real while still fixing its trailing zero', () => {
    expect(
      finalizeStrokePressure({ pressures: [0.7, 0.7, 0.7, 0], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [0.7, 0.7, 0.7, 0.7],
      simulatePressure: false,
      reason: 'real',
      tailFixed: true,
    });
  });

  it('forces simulated pressure for non-pen strokes', () => {
    expect(
      finalizeStrokePressure({ pressures: [0.5, 0.5], simulatePressure: false }, 'mouse'),
    ).toEqual({
      pressures: [],
      simulatePressure: true,
      reason: 'not-a-pen',
      tailFixed: false,
    });
  });

  it('clamps out-of-range pressures and returns null when already clean or simulated', () => {
    expect(
      finalizeStrokePressure({ pressures: [0.2, 1.4, 0.6], simulatePressure: false }, 'pen'),
    ).toEqual({
      pressures: [0.2, 1, 0.6],
      simulatePressure: false,
      reason: 'real',
      tailFixed: false,
    });
    expect(
      finalizeStrokePressure({ pressures: [0.2, 0.5, 0.8], simulatePressure: false }, 'pen'),
    ).toBeNull();
    expect(
      finalizeStrokePressure({ pressures: [0.5, 0], simulatePressure: true }, 'pen'),
    ).toBeNull();
  });
});
