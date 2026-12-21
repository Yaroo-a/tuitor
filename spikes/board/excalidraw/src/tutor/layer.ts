// Tutor layer over Excalidraw. The tutor's document is the contract model (`BoardElement` from
// packages/contracts/src/board.ts, validated with `boardApiSchemas`). Excalidraw elements are
// *derived* from it: layout (pure) → skeletons → `convertToExcalidrawElements` → every element
// `locked`, `customData.author = "tutor"`. Written into the scene with `captureUpdate: NEVER`, so
// the student's undo stack never contains them; the eraser skips locked elements; `guardTutor`
// restores anything that slips through. The model never sends coordinates: they come from layout.
import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { ExcalidrawElement, FileId } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, DataURL } from '@excalidraw/excalidraw/types';
import {
  boardApiSchemas,
  type AddElementInput,
  type BoardElement,
  type BoardPrimitive,
} from '../../../../../packages/contracts/src/board';
import { CURVES, axesPath, curvePath, plotArea, type CurveDef } from './curves';
import { layoutBoard, type FrameInput, type Rect } from './layout';
import { mathjaxSvg, svgDataUrl } from './math';

/** Fixed light palette: on screen Excalidraw's dark theme inverts it; the PNG stays light. */
export const INK = '#1e1e1e';
export const TUTOR_BLUE = '#1971c2';
export const ORIGIN = { x: 40, y: 40 }; // not 0: convertToExcalidrawElements treats x=0 as "unset"
export const CURVE_SIZE = { w: 480, h: 260 };
export const ANSWER_TITLE = 'Твоя відповідь';

export type SceneElement = ExcalidrawElement;

export interface TutorScene {
  elements: SceneElement[];
  files: BinaryFileData[];
  /** Board element id → frame rect in scene px (for snapshots and tests). */
  frames: Record<string, Rect>;
  /** Board element id → item rect in scene px. */
  items: Record<string, Rect>;
}

interface Measured {
  el: BoardElement;
  w: number;
  h: number;
  svg?: { svg: string; width: number; height: number };
}

const tutorData = (boardId: string, part: string) => ({ author: 'tutor', boardId, part });

/** Curve path in element-local coordinates (Excalidraw line points are relative to x/y). */
export function curvePoints(
  def: CurveDef,
  shift: number,
  plot: Rect,
  samples = 48,
): [number, number][] {
  const pts: [number, number][] = [];
  for (const seg of curvePath(def, shift, plot, samples).matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)) {
    pts.push([Number(seg[1]), Number(seg[2])]);
  }
  return pts;
}

export class TutorLayer {
  private readonly elements: BoardElement[] = [];
  private seq = 0;
  /** Current shift per curve id (animation state). */
  readonly shifts = new Map<string, number>();

  /** `BoardApi.add` shape: validated by the contract schema, returns the board id. */
  add(input: AddElementInput): { id: string } {
    const parsed = boardApiSchemas.add.input.parse(input);
    const id = `t${++this.seq}`;
    if ('frameId' in parsed) {
      const parent = this.elements.find((e) => e.id === parsed.frameId);
      if (!parent || !('frame' in parent.primitive)) throw new Error(`no frame ${parsed.frameId}`);
      this.elements.push({
        id,
        author: 'tutor',
        parentId: parsed.frameId,
        primitive: parsed.element,
      });
    } else {
      this.elements.push({ id, author: 'tutor', parentId: null, primitive: parsed.element });
    }
    const p = this.elements.at(-1)!.primitive;
    if ('curve' in p) this.shifts.set(id, p.shift?.from ?? 0);
    return { id };
  }

  list(): readonly BoardElement[] {
    return this.elements;
  }

  get(id: string): BoardElement | undefined {
    return this.elements.find((e) => e.id === id);
  }

  /** Build the Excalidraw scene of the whole tutor layer. Pure w.r.t. the document. */
  build(): TutorScene {
    const measured = new Map<string, Measured>();
    for (const el of this.elements) {
      const p = el.primitive;
      if ('text' in p) {
        if (p.latex) {
          const svg = mathjaxSvg(p.text, INK);
          measured.set(el.id, { el, w: svg.width, h: svg.height, svg });
        } else {
          measured.set(el.id, { el, w: 480, h: 28 });
        }
      } else if ('curve' in p) {
        measured.set(el.id, { el, ...CURVE_SIZE });
      }
    }
    const frames: FrameInput[] = this.elements
      .filter((e) => 'frame' in e.primitive)
      .map((f) => ({
        id: f.id,
        items: this.elements
          .filter((c) => c.parentId === f.id && measured.has(c.id))
          .map((c) => ({ id: c.id, w: measured.get(c.id)!.w, h: measured.get(c.id)!.h })),
        answerId: this.elements.find((c) => c.parentId === f.id && 'answer' in c.primitive)?.id,
      }));
    const lay = layoutBoard(frames);
    const shiftRect = (r: Rect): Rect => ({ ...r, x: r.x + ORIGIN.x, y: r.y + ORIGIN.y });
    const frameRects = Object.fromEntries(
      Object.entries(lay.frames).map(([k, r]) => [k, shiftRect(r)]),
    );
    const itemRects = Object.fromEntries(
      Object.entries(lay.items).map(([k, r]) => [k, shiftRect(r)]),
    );

    const skeletons: ExcalidrawElementSkeleton[] = [];
    const files: BinaryFileData[] = [];
    const common = { locked: true, roughness: 0, strokeColor: INK, opacity: 100 } as const;

    for (const f of frames) {
      const children: string[] = [];
      for (const item of f.items) {
        const m = measured.get(item.id)!;
        const r = itemRects[item.id]!;
        const p = m.el.primitive;
        if ('text' in p && m.svg) {
          const fileId = `mj-${m.el.id}` as FileId;
          files.push({
            id: fileId,
            mimeType: 'image/svg+xml',
            dataURL: svgDataUrl(m.svg.svg) as DataURL,
            created: 0,
          });
          skeletons.push({
            ...common,
            type: 'image',
            id: m.el.id,
            x: r.x,
            y: r.y,
            width: r.w,
            height: r.h,
            fileId,
            status: 'saved',
            customData: tutorData(m.el.id, 'formula'),
          });
          children.push(m.el.id);
        } else if ('text' in p) {
          skeletons.push({
            ...common,
            type: 'text',
            id: m.el.id,
            x: r.x,
            y: r.y,
            text: p.text,
            fontSize: 20,
            customData: tutorData(m.el.id, 'text'),
          });
          children.push(m.el.id);
        } else if ('curve' in p) {
          children.push(...this.curveSkeletons(skeletons, m.el.id, p, r, common));
        }
      }
      const fr = frameRects[f.id]!;
      const fp = this.get(f.id)!.primitive as { frame: string };
      skeletons.push({
        ...common,
        type: 'frame',
        id: f.id,
        name: fp.frame,
        children,
        x: fr.x,
        y: fr.y,
        width: fr.w,
        height: fr.h,
        customData: tutorData(f.id, 'frame'),
      });
      if (f.answerId) {
        const ar = frameRects[f.answerId]!;
        skeletons.push({
          ...common,
          type: 'frame',
          id: f.answerId,
          name: ANSWER_TITLE,
          children: [],
          x: ar.x,
          y: ar.y,
          width: ar.w,
          height: ar.h,
          customData: tutorData(f.answerId, 'answer'),
        });
      }
    }
    const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false }).map(
      (e) => ({ ...e, locked: true }) as SceneElement,
    );
    return { elements, files, frames: frameRects, items: itemRects };
  }

  private curveSkeletons(
    out: ExcalidrawElementSkeleton[],
    id: string,
    p: Extract<BoardPrimitive, { curve: string }>,
    r: Rect,
    common: { locked: true; roughness: 0; strokeColor: string; opacity: 100 },
  ): string[] {
    const def = CURVES[p.curve];
    if (!def) throw new Error(`unknown curve ${p.curve}`);
    const local: Rect = { x: 0, y: 0, w: r.w, h: r.h };
    const plot = plotArea(local);
    const axes = [...axesPath(plot).matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(
      (m) => [Number(m[1]), Number(m[2])] as [number, number],
    );
    // Axes: one polyline from the top of the y axis through the origin to the end of x.
    const axisPts = axes.slice(0, 3);
    const o = axisPts[0]!;
    out.push({
      ...common,
      type: 'line',
      id: `${id}-axes`,
      x: r.x + o[0],
      y: r.y + o[1],
      points: axisPts.map(([x, y]) => [x - o[0], y - o[1]]) as never,
      strokeWidth: 1,
      customData: tutorData(id, 'axes'),
    });
    out.push({
      ...common,
      type: 'text',
      id: `${id}-ylab`,
      x: r.x + 4,
      y: r.y,
      text: def.axes.y,
      fontSize: 18,
      customData: tutorData(id, 'label'),
    });
    out.push({
      ...common,
      type: 'text',
      id: `${id}-xlab`,
      x: r.x + plot.x + plot.w + 4,
      y: r.y + plot.y + plot.h - 10,
      text: def.axes.x,
      fontSize: 18,
      customData: tutorData(id, 'label'),
    });
    const pts = curvePoints(def, this.shifts.get(id) ?? 0, plot);
    const c0 = pts[0]!;
    out.push({
      ...common,
      type: 'line',
      id: `${id}-curve`,
      x: r.x + c0[0],
      y: r.y + c0[1],
      points: pts.map(([x, y]) => [x - c0[0], y - c0[1]]) as never,
      strokeColor: TUTOR_BLUE,
      strokeWidth: 3,
      customData: tutorData(id, 'curve'),
    });
    return [`${id}-axes`, `${id}-ylab`, `${id}-xlab`, `${id}-curve`];
  }

  /**
   * Points of a curve element at a given shift, in the frame of an existing line element
   * (x/y stay fixed, so a shift is a pure `points` replacement). Used by the animation.
   */
  curveFrame(id: string, shift: number, line: { x: number; y: number }): [number, number][] {
    const el = this.get(id);
    if (!el || !('curve' in el.primitive)) throw new Error(`no curve ${id}`);
    const def = CURVES[el.primitive.curve]!;
    const r = this.lastItems?.[id];
    if (!r) throw new Error('build() first');
    const plot = plotArea({ x: 0, y: 0, w: r.w, h: r.h });
    return curvePoints(def, shift, plot).map(([x, y]) => [r.x + x - line.x, r.y + y - line.y]);
  }

  private lastItems: Record<string, Rect> | undefined;

  /** build() and remember item rects for `curveFrame`. */
  scene(): TutorScene {
    const s = this.build();
    this.lastItems = s.items;
    return s;
  }
}
