import { describe, expect, it } from 'vitest';
import { CONTENT_W, FRAME_W, MIN_H, contains, layoutBoard, overlaps } from './layout';
import { wrapText } from './text';

describe('layoutBoard', () => {
  const lay = layoutBoard([
    {
      id: 'f1',
      items: [
        { id: 'a', w: 200, h: 40 },
        { id: 'b', w: 900, h: 90 },
      ],
      answerId: 'ans1',
    },
    { id: 'f2', items: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, w: 300, h: 60 })) },
    { id: 'f3', items: [] },
  ]);
  const frames = Object.values(lay.frames);

  it('places frames top-down without overlaps, answer frames to the right', () => {
    for (const [i, a] of frames.entries())
      for (const b of frames.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    expect(lay.frames.f2!.y).toBeGreaterThan(lay.frames.f1!.y + lay.frames.f1!.h);
    expect(lay.frames.ans1!.x).toBeGreaterThanOrEqual(FRAME_W);
    expect(lay.frames.ans1!.y).toBe(lay.frames.f1!.y);
  });

  it('keeps items inside their frame, top-down, without overlaps', () => {
    for (const [frame, ids] of [
      ['f1', ['a', 'b']],
      ['f2', Array.from({ length: 8 }, (_, i) => `c${i}`)],
    ] as const) {
      const rects = ids.map((id) => lay.items[id]!);
      for (const r of rects) expect(contains(lay.frames[frame]!, r)).toBe(true);
      for (let i = 1; i < rects.length; i++)
        expect(rects[i]!.y).toBeGreaterThanOrEqual(rects[i - 1]!.y + rects[i - 1]!.h);
    }
  });

  it('scales a too-wide item down to the content width keeping its ratio', () => {
    expect(lay.items.b).toMatchObject({ w: CONTENT_W, h: Math.ceil((90 * CONTENT_W) / 900) });
  });

  it('gives an empty frame the minimum height', () => {
    expect(lay.frames.f3!.h).toBe(MIN_H);
  });
});

describe('wrapText', () => {
  it('wraps words to the width and hard-breaks long words', () => {
    const t = wrapText(`${'слово '.repeat(40)}${'x'.repeat(100)}`, 200);
    const max = Math.floor(200 / (20 * 0.62));
    for (const line of t.text.split('\n')) expect(line.length).toBeLessThanOrEqual(max);
    expect(t.w).toBeLessThanOrEqual(200);
    expect(t.h).toBe(t.lines * 25);
  });

  it('keeps explicit line breaks', () => {
    expect(wrapText('a\nb', 400).lines).toBe(2);
  });
});
