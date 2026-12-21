// Two ways to put a formula on the board and into the frame PNG:
// - KaTeX → HTML (+ CSS + woff2 fonts). In a PNG it needs <foreignObject> and inlined fonts.
// - MathJax 4 → SVG with glyphs as <path>s (TeX font, static data). No fonts at all.
// Both run fully offline; neither touches the network.
import katex from 'katex';
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import { MathJaxTexFont } from '@mathjax/mathjax-tex-font/js/svg.js';

/** KaTeX HTML (no MathML copy: the board shows it, screen readers are out of scope here). */
export function katexHtml(tex: string, displayMode = true): string {
  return katex.renderToString(tex, { displayMode, output: 'html', throwOnError: false });
}

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const EX_PX = 8; // em 16 px, ex = em / 2 (MathJax default exFactor)
const mjDoc = mathjax.document('', {
  InputJax: new TeX({ packages: ['base', 'ams'] }),
  OutputJax: new SVG({ fontCache: 'none', fontData: MathJaxTexFont }),
});

export interface MathSvg {
  /** Standalone <svg> with width/height in px. */
  svg: string;
  width: number;
  height: number;
}

/** MathJax SVG for a TeX formula, sized in CSS px; `color` sets currentColor. */
export function mathjaxSvg(tex: string, display = true): MathSvg {
  const node = mjDoc.convert(tex, { display, em: 2 * EX_PX, ex: EX_PX, containerWidth: 1200 });
  let svg = adaptor.innerHTML(node);
  const num = (attr: string) => {
    const m = new RegExp(`${attr}="([\\d.]+)ex"`).exec(svg);
    return m ? Number(m[1]) * EX_PX : 0;
  };
  const width = Math.ceil(num('width'));
  const height = Math.ceil(num('height'));
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${width}"`)
    .replace(/height="[\d.]+ex"/, `height="${height}"`)
    .replace(/ style="[^"]*"/, '');
  return { svg, width, height };
}
