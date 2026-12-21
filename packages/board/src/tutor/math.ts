// Formula → MathJax 4 SVG (glyphs as <path>, no fonts) → Excalidraw image file.
// Taken from SPIKE-04 (spikes/board/src/tutor/math.ts): the same SVG renders on screen and
// rasterises into the PNG snapshot without font loading or canvas taint. Fully offline.
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import type { LiteElement } from '@mathjax/src/js/adaptors/lite/Element.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import { MathJaxTexFont } from '@mathjax/mathjax-tex-font/js/svg.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const EX_PX = 8; // em 16 px, ex = em / 2 (MathJax default exFactor)
const mjDoc = mathjax.document('', {
  InputJax: new TeX({ packages: ['base', 'ams'] }),
  OutputJax: new SVG({ fontCache: 'none', fontData: MathJaxTexFont }),
});

export interface MathSvg {
  /** Standalone <svg> with width/height in px and an explicit fill colour. */
  svg: string;
  width: number;
  height: number;
}

/**
 * MathJax SVG for a TeX formula, sized in CSS px. `color` replaces currentColor: an SVG used
 * as an <img> (which is what Excalidraw does with image files) has no inherited colour.
 */
export function mathjaxSvg(tex: string, color: string, scale = 1.5): MathSvg {
  const node = mjDoc.convert(tex, {
    display: true,
    em: 2 * EX_PX,
    ex: EX_PX,
    containerWidth: 1200,
  }) as LiteElement;
  let svg = adaptor.innerHTML(node);
  const num = (attr: string) => {
    const m = new RegExp(`${attr}="([\\d.]+)ex"`).exec(svg);
    return m ? Number(m[1]) * EX_PX * scale : 0;
  };
  const width = Math.ceil(num('width'));
  const height = Math.ceil(num('height'));
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${width}"`)
    .replace(/height="[\d.]+ex"/, `height="${height}"`)
    .replace(/ style="[^"]*"/, '')
    .replaceAll('currentColor', color);
  return { svg, width, height };
}

/** `data:image/svg+xml;base64,…` — the form Excalidraw's `BinaryFileData.dataURL` expects. */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}
