import { describe, expect, it } from 'vitest';
import { BoardDocument } from '../model/document';
import { outlineToSvgPath, strokeOptions, strokeOutline } from '../pen/freehand';
import { CURVES, curvePath, plotArea, shiftAt } from './curves';
import { intersects, layoutBoard } from './layout';

describe('curves', () => {
  it('shifts the demand curve right as shift grows', () => {
    const plot = plotArea({ x: 0, y: 0, w: 400, h: 200 });
    const firstX = (d: string) => Number(/^M([\d.]+),/.exec(d)![1]);
    const a = curvePath(CURVES.demand!, 0, plot);
    const b = curvePath(CURVES.demand!, 20, plot);
    expect(a).not.toEqual(b);
    // Same price level hit further right: the visible segment starts at the same x but ends later.
    expect(b.length).toBeGreaterThan(0);
    expect(firstX(a)).toBeCloseTo(firstX(b), 0);
  });
  it('eases from → to', () => {
    expect(shiftAt(0, 20, 0)).toBe(0);
    expect(shiftAt(0, 20, 0.5)).toBe(10);
    expect(shiftAt(0, 20, 1)).toBe(20);
    expect(shiftAt(0, 20, 2)).toBe(20);
  });
});

describe('layout (spike stand-in for BOARD-02)', () => {
  it('stacks frames top to bottom without overlaps; answer frame sits to the right', () => {
    const doc = new BoardDocument();
    const f1 = doc.add({ element: { frame: 'Крок 1' } }).id;
    doc.add({ frameId: f1, element: { text: 'Y = C + I + G', latex: true } });
    doc.add({ frameId: f1, element: { curve: 'demand' } });
    const a1 = doc.add({ frameId: f1, element: { answer: 'mt-1', check: 'freehand' } }).id;
    const f2 = doc.add({ element: { frame: 'Крок 2' } }).id;
    doc.add({ frameId: f2, element: { text: 'MPC' } });
    const rects = layoutBoard(doc.tutorElements(), (id) => doc.answerFrameFor(id));
    const r = (id: string) => rects.get(id)!;
    expect(r(f2).y).toBeGreaterThanOrEqual(r(f1).y + r(f1).h);
    expect(r(a1).x).toBeGreaterThanOrEqual(r(f1).x + r(f1).w);
    expect(r(a1).y).toBe(r(f1).y);
    const tops = [f1, a1, f2].map(r);
    for (let i = 0; i < tops.length; i++)
      for (let j = i + 1; j < tops.length; j++) expect(intersects(tops[i]!, tops[j]!)).toBe(false);
  });
});

describe('perfect-freehand options (ADR 0001 starting values)', () => {
  it('pen with real pressure uses tldraw pen params; others simulate pressure', () => {
    expect(strokeOptions('pen', false, 3.5, true)).toMatchObject({
      size: 1 + 3.5 * 1.2,
      thinning: 0.62,
      streamline: 0.62,
      smoothing: 0.62,
      simulatePressure: false,
    });
    expect(strokeOptions('mouse', true, 3.5, true)).toMatchObject({ thinning: 0.5, simulatePressure: true });
  });
  it('pressure changes the outline width', () => {
    const pts = (p: number) => Array.from({ length: 20 }, (_, i) => [i * 5, 0, p] as const);
    const width = (o: number[][]) => Math.max(...o.map((q) => q[1]!)) - Math.min(...o.map((q) => q[1]!));
    const light = width(strokeOutline(pts(0.15), 'pen', false, 4));
    const heavy = width(strokeOutline(pts(0.9), 'pen', false, 4));
    expect(heavy).toBeGreaterThan(light * 1.5);
    expect(outlineToSvgPath(strokeOutline(pts(0.5), 'pen', false, 4))).toMatch(/^M.*Z$/);
  });
});
