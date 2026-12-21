// Builds a standalone SVG of exactly one frame: its tutor content plus the student strokes
// inside it (clipped). Rasterised to PNG by raster.ts. Pure string building, so it works the
// same in tests and in the renderer.
//
// Formula modes (the comparison asked for in SPIKE-04):
// - 'mathjax': MathJax SVG nested as <svg> — glyphs are paths, nothing to load.
// - 'foreignObject': KaTeX HTML inside <foreignObject>, with KaTeX CSS + woff2 fonts inlined
//   as data: URLs (an SVG drawn as an image can't fetch anything).
import type { Stroke } from '../model/document';
import { outlineToSvgPath, strokeOutline } from '../pen/freehand';
import { axesPath, curvePath, CURVES, plotArea, type Rect } from '../tutor/curves';
import { mathjaxSvg } from '../tutor/math';

export type FormulaMode = 'mathjax' | 'foreignObject';

export type SnapshotItem =
  | { kind: 'formula'; rect: Rect; tex: string }
  | { kind: 'text'; rect: Rect; text: string }
  | { kind: 'curve'; rect: Rect; curve: string; shift: number; ghostShift?: number };

export interface FrameSvgInput {
  frame: Rect;
  title: string;
  items: readonly SnapshotItem[];
  strokes: readonly Stroke[];
  mode: FormulaMode;
  /** Required for 'foreignObject': KaTeX CSS (with or without inlined fonts). */
  katexCss?: string;
  /** Required for 'foreignObject': KaTeX markup serialised as XHTML (XMLSerializer). */
  katexXhtml?: (tex: string) => string;
}

/** Snapshots use one fixed light palette regardless of the UI theme (stable input for the model). */
export const SNAPSHOT_PALETTE = {
  background: '#ffffff',
  frame: '#c9ced6',
  title: '#1f2430',
  text: '#1f2430',
  axis: '#5b6270',
  curve: '#2b6cb0',
  ghost: '#a9b8cc',
  ink: '#111111',
} as const;

const esc = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]!);

export function frameSvg(input: FrameSvgInput): { svg: string; width: number; height: number } {
  const P = SNAPSHOT_PALETTE;
  const { frame } = input;
  const W = Math.ceil(frame.w);
  const H = Math.ceil(frame.h);
  // Everything is translated so the frame's top-left is (0, 0).
  const lx = (r: Rect): Rect => ({ x: r.x - frame.x, y: r.y - frame.y, w: r.w, h: r.h });
  const parts: string[] = [];
  const defs: string[] = [`<clipPath id="frame-clip"><rect width="${W}" height="${H}"/></clipPath>`];
  if (input.mode === 'foreignObject') {
    if (!input.katexCss || !input.katexXhtml) throw new Error('foreignObject mode needs KaTeX CSS');
    defs.push(`<style>${input.katexCss.replace(/<\/style/gi, '')}</style>`);
  }
  parts.push(`<rect width="${W}" height="${H}" fill="${P.background}"/>`);
  parts.push(
    `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="none" stroke="${P.frame}"/>`,
  );
  parts.push(
    `<text x="16" y="26" font-family="sans-serif" font-size="15" font-weight="600" fill="${P.title}">${esc(input.title)}</text>`,
  );
  for (const item of input.items) {
    const r = lx(item.rect);
    if (item.kind === 'text') {
      parts.push(
        `<text x="${r.x}" y="${r.y + 20}" font-family="sans-serif" font-size="16" fill="${P.text}">${esc(item.text)}</text>`,
      );
    } else if (item.kind === 'formula') {
      if (input.mode === 'mathjax') {
        const m = mathjaxSvg(item.tex);
        const y = r.y + Math.max(0, (r.h - m.height) / 2);
        parts.push(
          `<g color="${P.text}">${m.svg.replace('<svg ', `<svg x="${r.x}" y="${y}" `)}</g>`,
        );
      } else {
        parts.push(
          `<foreignObject x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}">` +
            `<div xmlns="http://www.w3.org/1999/xhtml" style="color:${P.text};font-size:16px;text-align:left">${input.katexXhtml!(item.tex)}</div>` +
            `</foreignObject>`,
        );
      }
    } else {
      const def = CURVES[item.curve];
      if (!def) continue;
      const plot = plotArea(r);
      parts.push(`<path d="${axesPath(plot)}" fill="none" stroke="${P.axis}" stroke-width="1.5"/>`);
      parts.push(
        `<text x="${plot.x - 18}" y="${plot.y + 10}" font-family="sans-serif" font-size="12" fill="${P.axis}">${esc(def.axes.y)}</text>` +
          `<text x="${plot.x + plot.w - 8}" y="${plot.y + plot.h + 18}" font-family="sans-serif" font-size="12" fill="${P.axis}">${esc(def.axes.x)}</text>`,
      );
      if (item.ghostShift !== undefined && item.ghostShift !== item.shift) {
        parts.push(
          `<path d="${curvePath(def, item.ghostShift, plot)}" fill="none" stroke="${P.ghost}" stroke-width="2" stroke-dasharray="6 4"/>`,
        );
      }
      parts.push(
        `<path d="${curvePath(def, item.shift, plot)}" fill="none" stroke="${P.curve}" stroke-width="3" stroke-linecap="round"/>`,
      );
    }
  }
  const ink = input.strokes
    .filter((s) => s.points.some(([x, y]) => x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h))
    .map((s) => {
      const d = outlineToSvgPath(strokeOutline(s.points, s.input, s.simulatePressure, s.width), -frame.x, -frame.y);
      return d ? `<path d="${d}" fill="${P.ink}"/>` : '';
    })
    .join('');
  parts.push(`<g clip-path="url(#frame-clip)">${ink}</g>`);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<defs>${defs.join('')}</defs>${parts.join('')}</svg>`;
  return { svg, width: W, height: H };
}
