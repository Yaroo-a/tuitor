import { describe, expect, it } from 'vitest';
import type { Stroke } from '../model/document';
import { frameSvg } from './frameSvg';

const stroke = (id: string, x: number, y: number): Stroke => ({
  id,
  author: 'student',
  input: 'pen',
  simulatePressure: false,
  width: 3.5,
  points: Array.from({ length: 10 }, (_, i) => [x + i * 4, y + i, 0.5] as const),
});

const frame = { x: 600, y: 24, w: 360, h: 300 };

describe('frameSvg (snapshot of one frame)', () => {
  it('is exactly the frame, translated to the origin, without foreign strokes', () => {
    const { svg, width, height } = frameSvg({
      frame,
      title: 'Твоя відповідь',
      items: [],
      strokes: [stroke('inside', 650, 100), stroke('outside', 100, 100)],
      mode: 'mathjax',
    });
    expect([width, height]).toEqual([360, 300]);
    expect(svg).toContain('viewBox="0 0 360 300"');
    expect(svg.match(/<path d="M/g)).toHaveLength(1); // only the stroke inside the frame
    expect(svg).toMatch(/<path d="M5\d(\.\d+)?,7\d/); // 650-600, 100-24 → local coordinates
  });

  it('mathjax mode embeds formula glyphs as paths; nothing external is referenced', () => {
    const { svg } = frameSvg({
      frame: { x: 24, y: 24, w: 560, h: 346 },
      title: 'Крок <2> & "зсув"',
      items: [
        { kind: 'formula', rect: { x: 40, y: 64, w: 528, h: 60 }, tex: '\\frac{\\Delta Q}{\\Delta P}' },
        { kind: 'curve', rect: { x: 40, y: 136, w: 528, h: 220 }, curve: 'demand', shift: 20, ghostShift: 0 },
      ],
      strokes: [],
      mode: 'mathjax',
    });
    expect(svg).toContain('Крок &lt;2&gt; &amp; &quot;зсув&quot;');
    expect(svg).toContain('stroke-dasharray'); // ghost of the original curve position
    expect(svg).not.toMatch(/href="(https?:|file:)|url\((https?:|file:)|<foreignObject/);
  });

  it('foreignObject mode requires KaTeX CSS and markup', () => {
    expect(() =>
      frameSvg({ frame, title: 't', items: [], strokes: [], mode: 'foreignObject' }),
    ).toThrow(/KaTeX CSS/);
  });
});
