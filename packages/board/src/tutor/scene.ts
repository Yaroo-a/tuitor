// Tutor document → Excalidraw element skeletons. Pure (no DOM, no Excalidraw runtime import):
// measure → layout → skeletons, so it is unit-tested in Node. The controller turns the skeletons
// into elements with `convertToExcalidrawElements` and writes them with `captureUpdate: NEVER`.
//
// Every tutor element: `locked: true`, `customData = { author: "tutor", boardId, part }`;
// Excalidraw id = contract id (frames, text) so `BoardElementId`s stay addressable on the canvas.
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { FileId } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, DataURL } from '@excalidraw/excalidraw/types';
import { primitiveKind, type BoardElement } from '@tutor/contracts';
import { BoardApiError } from '../errors';
import { CONTENT_W, layoutBoard, type FrameInput, type Rect } from './layout';
import { mathjaxSvg, svgDataUrl, type MathSvg } from './math';
import { TEXT_FONT_SIZE, wrapText } from './text';

/** Fixed light palette: on screen Excalidraw's dark theme inverts it; the PNG stays light. */
export const INK = '#1e1e1e';
/** Not 0: `convertToExcalidrawElements` treats a frame at x=0/y=0 as "position unset". */
export const ORIGIN = { x: 40, y: 40 } as const;
export const ANSWER_TITLE = 'Твоя відповідь';

export type TutorPart = 'frame' | 'answer' | 'formula' | 'text';

export interface TutorCustomData {
  author: 'tutor';
  boardId: string;
  part: TutorPart;
}

export interface TutorSceneSpec {
  skeletons: ExcalidrawElementSkeleton[];
  files: BinaryFileData[];
  /** Board element id → frame rect in scene px. */
  frames: Record<string, Rect>;
  /** Board element id → item rect in scene px. */
  items: Record<string, Rect>;
}

const tutorData = (boardId: string, part: TutorPart): TutorCustomData => ({
  author: 'tutor',
  boardId,
  part,
});

/** FNV-1a, enough to give each distinct formula its own Excalidraw file id. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const mathCache = new Map<string, MathSvg>();
function formula(tex: string): MathSvg {
  let m = mathCache.get(tex);
  if (!m) {
    try {
      m = mathjaxSvg(tex, INK);
    } catch (e) {
      throw new BoardApiError('invalid_input', `LaTeX does not render: ${String(e)}`, {
        latex: tex,
      });
    }
    if (m.svg.includes('data-mjx-error') || m.svg.includes('<merror')) {
      throw new BoardApiError('invalid_input', `LaTeX does not parse: ${tex.slice(0, 120)}`, {
        latex: tex,
      });
    }
    mathCache.set(tex, m);
  }
  return m;
}

type Measured =
  | { kind: 'formula'; w: number; h: number; svg: MathSvg; fileId: FileId }
  | { kind: 'text'; w: number; h: number; text: string };

function measure(el: BoardElement): Measured | null {
  const p = el.primitive;
  if (!('text' in p)) return null;
  if (p.latex) {
    const svg = formula(p.text);
    return {
      kind: 'formula',
      w: svg.width,
      h: svg.height,
      svg,
      fileId: `mj-${hash(p.text)}` as FileId,
    };
  }
  const t = wrapText(p.text, CONTENT_W);
  return { kind: 'text', w: t.w, h: t.h, text: t.text };
}

/** Build the whole tutor layer. Throws `BoardApiError` for content that cannot be rendered. */
export function buildTutorScene(elements: readonly BoardElement[]): TutorSceneSpec {
  const measured = new Map<string, Measured>();
  for (const el of elements) {
    const m = measure(el);
    if (m) measured.set(el.id, m);
  }
  const frames: FrameInput[] = elements
    .filter((e) => primitiveKind(e.primitive) === 'frame')
    .map((f) => ({
      id: f.id,
      items: elements
        .filter((c) => c.parentId === f.id && measured.has(c.id))
        .map((c) => ({ id: c.id, w: measured.get(c.id)!.w, h: measured.get(c.id)!.h })),
      answerId: elements.find((c) => c.parentId === f.id && primitiveKind(c.primitive) === 'answer')
        ?.id,
    }));
  const lay = layoutBoard(frames);
  const shift = (r: Rect): Rect => ({ ...r, x: r.x + ORIGIN.x, y: r.y + ORIGIN.y });
  const frameRects = Object.fromEntries(Object.entries(lay.frames).map(([k, r]) => [k, shift(r)]));
  const itemRects = Object.fromEntries(Object.entries(lay.items).map(([k, r]) => [k, shift(r)]));

  const skeletons: ExcalidrawElementSkeleton[] = [];
  const files = new Map<string, BinaryFileData>();
  const common = { locked: true, roughness: 0, strokeColor: INK, opacity: 100 } as const;

  for (const f of frames) {
    const children: string[] = [];
    for (const item of f.items) {
      const m = measured.get(item.id)!;
      const r = itemRects[item.id]!;
      if (m.kind === 'formula') {
        files.set(m.fileId, {
          id: m.fileId,
          mimeType: 'image/svg+xml',
          dataURL: svgDataUrl(m.svg.svg) as DataURL,
          created: 0,
        });
        skeletons.push({
          ...common,
          type: 'image',
          id: item.id,
          x: r.x,
          y: r.y,
          width: r.w,
          height: r.h,
          fileId: m.fileId,
          status: 'saved',
          customData: tutorData(item.id, 'formula'),
        });
      } else {
        skeletons.push({
          ...common,
          type: 'text',
          id: item.id,
          x: r.x,
          y: r.y,
          text: m.text,
          fontSize: TEXT_FONT_SIZE,
          customData: tutorData(item.id, 'text'),
        });
      }
      children.push(item.id);
    }
    const fr = frameRects[f.id]!;
    const fp = elements.find((e) => e.id === f.id)!.primitive as { frame: string };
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
  return { skeletons, files: [...files.values()], frames: frameRects, items: itemRects };
}
