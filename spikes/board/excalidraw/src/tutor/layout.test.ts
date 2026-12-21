import { describe, expect, it } from 'vitest';
import { FRAME_W, MIN_H, layoutBoard, overlaps } from './layout';
import { mathjaxSvg, svgDataUrl } from './math';

describe('layoutBoard', () => {
  const lay = layoutBoard([
    {
      id: 'f1',
      items: [
        { id: 'a', w: 300, h: 40 },
        { id: 'b', w: 480, h: 260 },
      ],
      answerId: 'ans1',
    },
    { id: 'f2', items: [{ id: 'c', w: 900, h: 400 }] },
  ]);

  it('stacks frames top-down without overlaps', () => {
    const rects = Object.values(lay.frames);
    for (const [i, a] of rects.entries())
      for (const b of rects.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    expect(lay.frames.f2!.y).toBeGreaterThan(lay.frames.f1!.y + lay.frames.f1!.h);
  });

  it('puts the answer frame to the right of its tutor frame, same height', () => {
    expect(lay.frames.ans1!.x).toBeGreaterThan(FRAME_W);
    expect(lay.frames.ans1!.y).toBe(lay.frames.f1!.y);
    expect(lay.frames.ans1!.h).toBe(lay.frames.f1!.h);
  });

  it('keeps items inside their frame, top-down, clamped to the frame width', () => {
    const f = lay.frames.f2!;
    const c = lay.items.c!;
    expect(c.x + c.w).toBeLessThanOrEqual(f.x + f.w);
    expect(c.y + c.h).toBeLessThanOrEqual(f.y + f.h);
    expect(lay.items.b!.y).toBeGreaterThan(lay.items.a!.y + lay.items.a!.h);
    expect(lay.frames.f1!.h).toBeGreaterThanOrEqual(MIN_H);
  });
});

describe('MathJax SVG for Excalidraw image files', () => {
  it('renders TeX as paths with a fixed colour and px size, as a data URL', () => {
    const m = mathjaxSvg('P = a - bQ', '#1e1e1e');
    expect(m.width).toBeGreaterThan(40);
    expect(m.height).toBeGreaterThan(10);
    expect(m.svg).toContain('<path');
    expect(m.svg).not.toContain('currentColor');
    expect(m.svg).toContain('#1e1e1e');
    expect(svgDataUrl(m.svg)).toMatch(/^data:image\/svg\+xml;base64,/);
  });
});
