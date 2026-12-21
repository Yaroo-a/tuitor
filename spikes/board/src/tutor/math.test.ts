import { describe, expect, it } from 'vitest';
import { katexHtml, mathjaxSvg } from './math';

describe('math renderers (offline)', () => {
  it('KaTeX renders HTML without a MathML copy', () => {
    const html = katexHtml('Y = C + I + G');
    expect(html).toContain('class="katex');
    expect(html).not.toContain('<math');
  });

  it('MathJax renders a px-sized SVG made of paths (no fonts, no links)', () => {
    const m = mathjaxSvg('\\varepsilon = \\frac{\\Delta Q}{\\Delta P}\\cdot\\frac{P}{Q}');
    expect(m.svg.startsWith('<svg')).toBe(true);
    expect(m.svg).toContain('<path');
    expect(m.svg).not.toMatch(/<text|font-family|href="http/);
    expect(m.width).toBeGreaterThan(50);
    expect(m.height).toBeGreaterThan(20);
    expect(m.svg).toContain(`width="${m.width}"`);
  });
});
