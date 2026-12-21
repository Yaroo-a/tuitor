import { describe, expect, it } from 'vitest';
import { detectKind, isEraserButton, normalisePressure, StrokeCapture, type PointerSample } from './input';

const s = (over: Partial<PointerSample>): PointerSample => ({
  pointerId: 2,
  pointerType: 'pen',
  x: 0,
  y: 0,
  pressure: 0.5,
  buttons: 1,
  t: 0,
  ...over,
});

describe('detectKind', () => {
  it('pen with pressure 0 on pointerdown is still a pen (tldraw would call it a mouse)', () => {
    expect(detectKind({ pointerType: 'pen', pressure: 0 })).toBe('pen');
  });
  it('mouse with the fake 0 / 0.5 / 1 pressure is a mouse', () => {
    for (const p of [0, 0.5, 1]) expect(detectKind({ pointerType: 'mouse', pressure: p })).toBe('mouse');
  });
  it('"mouse" with real pressure is a tablet reporting as mouse', () => {
    expect(detectKind({ pointerType: 'mouse', pressure: 0.37 })).toBe('pen');
  });
  it('touch is touch; eraser button is bit 32', () => {
    expect(detectKind({ pointerType: 'touch', pressure: 0.2 })).toBe('touch');
    expect(isEraserButton({ buttons: 32 })).toBe(true);
    expect(isEraserButton({ buttons: 1 })).toBe(false);
  });
});

describe('normalisePressure', () => {
  it('keeps real pen pressure', () => {
    const r = normalisePressure([0.1, 0.4, 0.9, 0.3], 'pen');
    expect(r).toEqual({ pressures: [0.1, 0.4, 0.9, 0.3], simulate: false, reason: 'real' });
  });
  it('fills leading zeros (pressure 0 on pointerdown) and trailing zeros (lift-off)', () => {
    const r = normalisePressure([0, 0, 0.3, 0.6, 0.2, 0], 'pen');
    expect(r.pressures).toEqual([0.3, 0.3, 0.3, 0.6, 0.2, 0.2]);
    expect(r.simulate).toBe(false);
  });
  it('holds the previous value over a zero dropout mid-stroke', () => {
    expect(normalisePressure([0.3, 0, 0.5, 0.4], 'pen').pressures).toEqual([0.3, 0.3, 0.5, 0.4]);
  });
  it('recognises a pen without pressure data: all 0, constant 0.5, constant value', () => {
    expect(normalisePressure([0, 0, 0, 0], 'pen')).toMatchObject({ simulate: true, reason: 'all-zero' });
    expect(normalisePressure([0.5, 0.5, 0.5, 0.5], 'pen')).toMatchObject({
      simulate: true,
      reason: 'constant-0.5',
    });
    expect(normalisePressure([1, 1, 1, 1], 'pen')).toMatchObject({ simulate: true, reason: 'constant' });
  });
  it('mouse pressure (0.5) is never treated as real', () => {
    expect(normalisePressure([0.5, 0.5, 0.5], 'mouse')).toMatchObject({
      simulate: true,
      reason: 'not-a-pen',
    });
  });
});

describe('StrokeCapture', () => {
  it('takes all coalesced samples of a pointermove', () => {
    const c = new StrokeCapture(s({ x: 0, y: 0, pressure: 0.2 }));
    // One frame-aligned pointermove carrying 4 coalesced samples.
    const taken = c.push([0.3, 0.4, 0.5, 0.6].map((p, i) => s({ x: (i + 1) * 5, y: 0, pressure: p })));
    expect(taken).toBe(4);
    expect(c.length).toBe(5);
    expect(c.points().points.map((p) => p[2])).toEqual([0.2, 0.3, 0.4, 0.5, 0.6]);
  });

  it('a mouse/touchpad moving during a pen stroke does not break it', () => {
    const c = new StrokeCapture(s({ pointerId: 7, x: 0, y: 0, pressure: 0.3 }));
    c.push([s({ pointerId: 7, x: 10, y: 0, pressure: 0.4 })]);
    c.push([s({ pointerId: 1, pointerType: 'mouse', x: 500, y: 500, pressure: 0, buttons: 0 })]);
    c.push([s({ pointerId: 7, x: 20, y: 0, pressure: 0.5 })]);
    expect(c.rejected).toBe(1);
    expect(c.points().points.map((p) => p[0])).toEqual([0, 10, 20]);
    expect(c.kind).toBe('pen');
  });

  it('merges samples closer than 1 px, keeping the stronger pressure', () => {
    const c = new StrokeCapture(s({ x: 0, y: 0, pressure: 0.2 }));
    c.push([s({ x: 0.3, y: 0.2, pressure: 0.7 }), s({ x: 5, y: 0, pressure: 0.4 })]);
    expect(c.merged).toBe(1);
    expect(c.points().points).toEqual([
      [0, 0, 0.7],
      [5, 0, 0.4],
    ]);
  });
});
