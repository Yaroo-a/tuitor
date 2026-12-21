// Renderer-side runtime of the spike: the document, layout, curve animator, frame meter, ink
// statistics and the frame snapshot. App.tsx renders it; main.cjs drives it via window.boardSpike.
import { withFonts, withoutFonts } from 'virtual:katex-inline-css';
import {
  FrameSnapshot,
  primitiveKind,
  type CurvePrimitive,
  type FramePrimitive,
  type TextPrimitive,
} from '../../../packages/contracts/src/board';
import { BoardDocument } from './model/document';
import type { NormalisedPressure } from './pen/input';
import { frameSvg, type FormulaMode, type SnapshotItem } from './snapshot/frameSvg';
import { diffRatio, inkRatio, pngPixels, svgToPng, type SvgSource } from './snapshot/raster';
import { CURVES, curvePath, shiftAt, type CurveDef, type Rect } from './tutor/curves';
import { layoutBoard } from './tutor/layout';
import { katexHtml, mathjaxSvg } from './tutor/math';

export type ScreenMath = 'katex' | 'mathjax';
export const screenMath: ScreenMath =
  new URLSearchParams(location.search).get('math') === 'mathjax' ? 'mathjax' : 'katex';

// ---- document with the demo lesson (all through the contract-validated BoardApi shape) ----

export const doc = new BoardDocument();
export const ids = (() => {
  const step = doc.add({ element: { frame: 'Крок 2: зсув попиту' } }).id;
  const formula = doc.add({
    frameId: step,
    element: { text: '\\varepsilon_d = \\frac{\\Delta Q}{\\Delta P}\\cdot\\frac{P}{Q}', latex: true },
  }).id;
  const curve = doc.add({ frameId: step, element: { curve: 'demand', shift: { from: 0, to: 20 } } }).id;
  const answer = doc.add({ frameId: step, element: { answer: 'mt-demand-shift', check: 'freehand' } }).id;
  const next = doc.add({ element: { frame: 'Крок 3: мультиплікатор' } }).id;
  const formula2 = doc.add({ frameId: next, element: { text: 'k = \\frac{1}{1 - MPC}', latex: true } }).id;
  doc.add({ frameId: next, element: { text: 'Що станеться з Y, якщо MPC зросте?' } });
  return { step, formula, curve, answer, next, formula2 };
})();

export const rects: Map<string, Rect> = layoutBoard(
  doc.tutorElements(),
  (id) => doc.answerFrameFor(id),
  (el) => {
    const p = el.primitive as TextPrimitive;
    if ('text' in p && p.latex) return Math.max(48, mathjaxSvg(p.text).height + 16);
    if ('curve' in el.primitive) return 220;
    return 32;
  },
);

export const boardSize = (() => {
  let w = 0;
  let h = 0;
  for (const r of rects.values()) {
    w = Math.max(w, r.x + r.w);
    h = Math.max(h, r.y + r.h);
  }
  return { w: w + 24, h: h + 24 };
})();

// ---- curve shift animation ---------------------------------------------------------------

interface AnimatedCurve {
  el: SVGPathElement;
  def: CurveDef;
  plot: Rect;
  from: number;
  to: number;
}

export class CurveAnimator {
  readonly shifts = new Map<string, number>();
  private curves = new Map<string, AnimatedCurve>();
  private raf = 0;
  private t0 = 0;
  private loop = false;
  duration = 1200;

  register(id: string, el: SVGPathElement, plot: Rect, c: CurvePrimitive): void {
    const def = CURVES[c.curve];
    if (!def) return;
    const from = c.shift?.from ?? 0;
    const to = c.shift?.to ?? from;
    this.curves.set(id, { el, def, plot, from, to });
    this.set(id, this.shifts.get(id) ?? from);
  }

  /** Plays from → to once, or ping-pong forever with `loop` (used for measuring fps). */
  play(loop = false): void {
    cancelAnimationFrame(this.raf);
    this.loop = loop;
    this.t0 = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  get running(): boolean {
    return this.raf !== 0;
  }

  private tick = (now: number): void => {
    const phase = (now - this.t0) / this.duration;
    const t = this.loop ? 1 - Math.abs((phase % 2) - 1) : Math.min(1, phase);
    for (const [id, c] of this.curves) this.set(id, shiftAt(c.from, c.to, t), c);
    this.raf = !this.loop && phase >= 1 ? 0 : requestAnimationFrame(this.tick);
  };

  private set(id: string, shift: number, c = this.curves.get(id)): void {
    if (!c) return;
    this.shifts.set(id, shift);
    c.el.setAttribute('d', curvePath(c.def, shift, c.plot));
  }
}
export const animator = new CurveAnimator();

// ---- frame meter -----------------------------------------------------------------------

export interface FrameStats {
  frames: number;
  durationMs: number;
  fps: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  over20ms: number;
  over33ms: number;
}

export class FrameMeter {
  private times: number[] = [];
  private raf = 0;
  start(): void {
    this.times = [];
    const f = (t: number) => {
      this.times.push(t);
      this.raf = requestAnimationFrame(f);
    };
    this.raf = requestAnimationFrame(f);
  }
  stop(): FrameStats {
    cancelAnimationFrame(this.raf);
    const d = this.times.slice(1).map((t, i) => t - this.times[i]!);
    const sorted = [...d].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
    const durationMs = (this.times.at(-1) ?? 0) - (this.times[0] ?? 0);
    const r = (v: number) => Math.round(v * 100) / 100;
    return {
      frames: d.length,
      durationMs: r(durationMs),
      fps: r(durationMs > 0 ? (d.length * 1000) / durationMs : 0),
      medianMs: r(q(0.5)),
      p95Ms: r(q(0.95)),
      maxMs: r(sorted.at(-1) ?? 0),
      over20ms: d.filter((x) => x > 20).length,
      over33ms: d.filter((x) => x > 33.4).length,
    };
  }
}
export const meter = new FrameMeter();

// ---- ink statistics (filled by InkLayer) ----------------------------------------------------

export interface StrokeLog {
  id: string;
  input: string;
  pointerType: string;
  firstRawPressure: number;
  rawPressures: { min: number; max: number; distinct: number };
  pressure: NormalisedPressure['reason'];
  simulate: boolean;
  firstPressure: number;
  points: number;
  storedPressures: { min: number; max: number; distinct: number };
  events: number;
  coalescedSamples: number;
  rejected: number;
  merged: number;
}

export const inkStats = {
  rawUpdates: 0,
  strokes: [] as StrokeLog[],
  liveRenderMs: [] as number[],
  ignoredForeignDown: 0,
  reset(): void {
    this.rawUpdates = 0;
    this.strokes = [];
    this.liveRenderMs = [];
    this.ignoredForeignDown = 0;
  },
};

export function range(xs: readonly number[]): { min: number; max: number; distinct: number } {
  return {
    min: Math.min(...xs),
    max: Math.max(...xs),
    distinct: new Set(xs.map((x) => Math.round(x * 1000))).size,
  };
}

// ---- frame snapshot --------------------------------------------------------------------------

function katexXhtml(tex: string): string {
  const div = document.createElement('div');
  div.innerHTML = katexHtml(tex);
  return new XMLSerializer().serializeToString(div.firstElementChild ?? div);
}

function frameTitle(id: string): string {
  const p = doc.tutorElement(id)?.primitive;
  if (p && 'frame' in p) return (p as FramePrimitive).frame;
  return 'Твоя відповідь';
}

function frameItems(frameId: string): SnapshotItem[] {
  const items: SnapshotItem[] = [];
  for (const el of doc.tutorElements()) {
    if (el.parentId !== frameId) continue;
    const rect = rects.get(el.id);
    if (!rect) continue;
    const kind = primitiveKind(el.primitive);
    if (kind === 'text') {
      const t = el.primitive as TextPrimitive;
      items.push(t.latex ? { kind: 'formula', rect, tex: t.text } : { kind: 'text', rect, text: t.text });
    } else if (kind === 'curve') {
      const c = el.primitive as CurvePrimitive;
      items.push({
        kind: 'curve',
        rect,
        curve: c.curve,
        shift: animator.shifts.get(el.id) ?? c.shift?.to ?? 0,
        ...(c.shift ? { ghostShift: c.shift.from } : {}),
      });
    }
  }
  return items;
}

export interface SnapshotOptions {
  fonts?: boolean;
  scale?: number;
  via?: SvgSource;
}

/** `BoardApi.snapshotFrame` for the spike: PNG of this frame only, validated by the contract. */
export async function snapshotFrame(frameId: string, mode: FormulaMode, opts: SnapshotOptions = {}) {
  const frame = rects.get(frameId);
  if (!frame) throw new Error(`no frame ${frameId}`);
  const scale = opts.scale ?? 2;
  const t0 = performance.now();
  const items = frameItems(frameId);
  const { svg, width, height } = frameSvg({
    frame,
    title: frameTitle(frameId),
    items,
    strokes: doc.strokesList(),
    mode,
    katexCss: opts.fonts === false ? withoutFonts : withFonts,
    katexXhtml,
  });
  const buildMs = performance.now() - t0;
  const png = await svgToPng(svg, width, height, scale, opts.via ?? 'data');
  const snapshot = {
    frameId,
    image: { mimeType: 'image/png' as const, data: png.base64 },
    answer: null,
  };
  const contract = FrameSnapshot.safeParse(snapshot);
  const local = (r: Rect) => ({ x: (r.x - frame.x) * scale, y: (r.y - frame.y) * scale, w: r.w * scale, h: r.h * scale });
  return {
    snapshot,
    contractOk: contract.success,
    mode,
    via: opts.via ?? 'data',
    fonts: opts.fonts !== false,
    width: png.width,
    height: png.height,
    svgBytes: svg.length,
    pngBytes: png.pngBytes,
    buildMs: Math.round(buildMs * 10) / 10,
    decodeMs: Math.round(png.decodeMs * 10) / 10,
    totalMs: Math.round((performance.now() - t0) * 10) / 10,
    regions: items.map((i) => ({ kind: i.kind, rect: local(i.rect) })),
  };
}

export async function analyse(base64: string, regions: { kind: string; rect: Rect }[]) {
  const img = await pngPixels(base64);
  return {
    width: img.width,
    height: img.height,
    whole: inkRatio(img, 0, 0, img.width, img.height),
    regions: regions.map((r) => ({ kind: r.kind, ink: inkRatio(img, r.rect.x, r.rect.y, r.rect.w, r.rect.h) })),
  };
}

export async function diff(a: string, b: string): Promise<number> {
  return diffRatio(await pngPixels(a), await pngPixels(b));
}
