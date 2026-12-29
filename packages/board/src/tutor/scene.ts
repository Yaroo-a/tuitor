// Tutor document → Excalidraw element skeletons. Pure (no DOM, no Excalidraw runtime import):
// `layoutFromBoardElements` with a `measure` callback → skeletons, so it is unit-tested in Node.
// The controller turns the skeletons into elements with `convertToExcalidrawElements` and writes
// them with `captureUpdate: NEVER`.
//
// Every tutor element: `locked: true`, `customData = { author: "tutor", boardId, part }`;
// Excalidraw id = contract id (frames, text) so `BoardElementId`s stay addressable on the canvas.
//
// Invalid LaTeX does not throw or roll back the document: it renders as a plain text element
// prefixed with `LATEX_ERROR_PREFIX` ("⚠ ") followed by the original source, and records a
// `SceneWarning` on `TutorSceneSpec.warnings`.
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { FileId } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, DataURL } from '@excalidraw/excalidraw/types';
import type { BoardElement, Language } from '@tutor/contracts';
import {
  DEFAULT_CURVE_SIZE,
  buildCurveSkeletons,
  defaultCurveCatalog,
  type CurveCatalog,
  type CurveDef,
} from '../curves';
import { buildDiagramSkeletons, layoutDiagram, type DiagramLayout } from '../diagram';
import { BoardApiError } from '../errors';
import {
  DEFAULT_LAYOUT_OPTIONS,
  layoutFromBoardElements,
  type MeasureFn,
  type Rect,
  type Size,
} from '../layout';
import { defaultMermaidPictures, type MermaidPicture, type MermaidPictures } from '../mermaid';
import { mathjaxSvg, svgDataUrl, type MathSvg } from './math';
import { TEXT_FONT_SIZE, wrapText } from './text';

/** Fixed light palette: on screen Excalidraw's dark theme inverts it; the PNG stays light. */
export const INK = '#1e1e1e';
/** Not 0: `convertToExcalidrawElements` treats a frame at x=0/y=0 as "position unset" (ADR 0005). */
export const ORIGIN = { x: 40, y: 40 } as const;
/** Name of the answer frames unless the host gives its own (BOARD-19). */
export const ANSWER_TITLE = 'Твоя відповідь';
/** Prefix shown on plain text fallbacks when a `latex: true` formula fails to render. */
export const LATEX_ERROR_PREFIX = '⚠ ';
/** Shown instead of a diagram of a saved board that does not draw any more. */
export const PICTURE_FAILURE =
  '⚠ Цю схему не вдалося намалювати. Її текст збережено, решта дошки на місці.';
export const PICTURE_FAILURE_EN =
  '⚠ This diagram could not be drawn. Its text is kept, the rest of the board is in place.';

export type TutorPart =
  | 'frame'
  | 'answer'
  | 'formula'
  | 'text'
  | 'axes'
  | 'curve'
  | 'label'
  | 'block'
  | 'arrow'
  | 'mermaid';

export interface TutorCustomData {
  author: 'tutor';
  boardId: string;
  part: TutorPart;
}

export interface SceneWarning {
  readonly id: string;
  readonly kind: 'latex_error';
  readonly message: string;
  readonly source: string;
}

export interface BuildTutorSceneOptions {
  /** Viewport width passed to the layout engine (defaults to `DEFAULT_LAYOUT_OPTIONS.viewportWidth`). */
  readonly viewportWidth?: number | undefined;
  /** Curve catalogue used to resolve `curve` primitives (defaults to `defaultCurveCatalog`). */
  readonly catalog?: CurveCatalog | undefined;
  /** Current animated shift parameter per curve element id. */
  readonly shifts?: ReadonlyMap<string, number> | undefined;
  /** Mermaid pictures, prepared beforehand. */
  readonly mermaid?: Pick<MermaidPictures, 'get'> | undefined;
  /**
   * Element id → size its picture had when the board was saved. Such an element is shown as
   * `pictureFailure` in a place of that size if its picture could not be drawn again.
   */
  readonly savedPictures?: ReadonlyMap<string, Size> | undefined;
  readonly pictureFailure?: string | undefined;
  /** Language of the names on the board, e.g. of curves (BOARD-30). `<Board>` always gives it. */
  readonly language?: Language | undefined;
  /** Name of the answer frames (default `ANSWER_TITLE`). */
  readonly answerTitle?: string | undefined;
  /** Answer frame id → least distance to the next thing below it, scene px (verdict card). */
  readonly spaceBelow?: ReadonlyMap<string, number> | undefined;
}

export interface TutorSceneSpec {
  skeletons: ExcalidrawElementSkeleton[];
  files: BinaryFileData[];
  /** Board element id → frame rect in scene px. */
  frames: Record<string, Rect>;
  /** Board element id → item rect in scene px. */
  items: Record<string, Rect>;
  /** Non-fatal render warnings (e.g. invalid LaTeX rendered as marked fallback text). */
  warnings: SceneWarning[];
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

type FormulaResult = { ok: true; svg: MathSvg } | { ok: false; message: string };

const mathCache = new Map<string, MathSvg>();
function renderFormula(tex: string): FormulaResult {
  const cached = mathCache.get(tex);
  if (cached) return { ok: true, svg: cached };
  let m: MathSvg;
  try {
    m = mathjaxSvg(tex, INK);
  } catch (e) {
    return {
      ok: false,
      message: `LaTeX does not render: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (m.svg.includes('data-mjx-error') || m.svg.includes('<merror')) {
    const match = /data-mjx-error="([^"]+)"/.exec(m.svg);
    const reason = match?.[1] ?? tex.slice(0, 120);
    return { ok: false, message: `LaTeX does not parse: ${reason}` };
  }
  if (!Number.isFinite(m.width) || !Number.isFinite(m.height) || (m.width <= 0 && m.height <= 0)) {
    return { ok: false, message: `LaTeX rendered with empty dimensions: ${tex.slice(0, 120)}` };
  }
  mathCache.set(tex, m);
  return { ok: true, svg: m };
}

type Measured =
  | { kind: 'formula'; w: number; h: number; svg: MathSvg; fileId: FileId }
  | { kind: 'text'; w: number; h: number; text: string }
  | { kind: 'curve'; def: CurveDef; shift: number }
  | { kind: 'mermaid'; picture: MermaidPicture }
  | { kind: 'diagram'; layout: DiagramLayout };

/**
 * Build the whole tutor layer using the pure `src/layout` engine with a `measure` callback
 * backed by MathJax SVG, text wrapping, and the curve catalogue. Invalid LaTeX degrades to a
 * marked plain text element and records a warning instead of throwing or rolling back the
 * document. Unknown curve ids throw `BoardApiError('unknown_curve')`.
 */
export function buildTutorScene(
  elements: readonly BoardElement[],
  options?: BuildTutorSceneOptions,
): TutorSceneSpec {
  const catalog = options?.catalog ?? defaultCurveCatalog;
  const shifts = options?.shifts;
  const language = options?.language ?? 'uk';
  const measured = new Map<string, Measured>();
  const warnings: SceneWarning[] = [];

  const measure: MeasureFn = (layoutEl, maxContentWidth) => {
    const el = layoutEl.element;
    if (!el) return { w: 0, h: 0 };
    const p = el.primitive;
    if ('curve' in p) {
      const def = catalog.get(p.curve);
      if (!def) {
        throw new BoardApiError('unknown_curve', `unknown curve "${p.curve}"`, {
          curve: p.curve,
          available: catalog.ids(),
        });
      }
      measured.set(el.id, {
        kind: 'curve',
        def,
        shift: shifts?.get(el.id) ?? p.shift?.from ?? 0,
      });
      return { w: DEFAULT_CURVE_SIZE.w, h: DEFAULT_CURVE_SIZE.h };
    }
    if ('diagram' in p) {
      if (p.diagram === 'mermaid') {
        const picture = (options?.mermaid ?? defaultMermaidPictures).get(p.src);
        if (!picture) {
          const size = options?.savedPictures?.get(el.id);
          if (!size) throw new BoardApiError('render_failed', 'a Mermaid picture is not ready');
          const note = wrapText(options?.pictureFailure ?? PICTURE_FAILURE, maxContentWidth);
          const place = { w: Math.max(size.w, note.w), h: Math.max(size.h, note.h) };
          measured.set(el.id, { kind: 'text', ...place, text: note.text });
          return place;
        }
        measured.set(el.id, { kind: 'mermaid', picture });
        return { w: picture.width, h: picture.height };
      }
      const layout = layoutDiagram(p.blocks, p.arrows ?? [], maxContentWidth);
      measured.set(el.id, { kind: 'diagram', layout });
      return { w: layout.w, h: layout.h };
    }
    if (!('text' in p)) return { w: 0, h: 0 };
    if (p.latex) {
      const res = renderFormula(p.text);
      if (res.ok) {
        measured.set(el.id, {
          kind: 'formula',
          w: res.svg.width,
          h: res.svg.height,
          svg: res.svg,
          fileId: `mj-${hash(p.text)}` as FileId,
        });
        return { w: res.svg.width, h: res.svg.height };
      }
      warnings.push({
        id: el.id,
        kind: 'latex_error',
        message: res.message,
        source: p.text,
      });
      const fallback = wrapText(`${LATEX_ERROR_PREFIX}${p.text}`, maxContentWidth);
      measured.set(el.id, {
        kind: 'text',
        w: fallback.w,
        h: fallback.h,
        text: fallback.text,
      });
      return { w: fallback.w, h: fallback.h };
    }
    const t = wrapText(p.text, maxContentWidth);
    measured.set(el.id, { kind: 'text', w: t.w, h: t.h, text: t.text });
    return { w: t.w, h: t.h };
  };

  const lay = layoutFromBoardElements(
    elements,
    {
      origin: ORIGIN,
      viewportWidth: options?.viewportWidth ?? DEFAULT_LAYOUT_OPTIONS.viewportWidth,
      measure,
    },
    options?.spaceBelow,
  );

  const skeletons: ExcalidrawElementSkeleton[] = [];
  const files = new Map<FileId, BinaryFileData>();
  const common = { locked: true, roughness: 0, strokeColor: INK, opacity: 100 } as const;

  const emitSvg = (
    itemId: string,
    r: Rect,
    fileId: FileId,
    svg: string,
    part: 'formula' | 'mermaid',
  ) => {
    files.set(fileId, {
      id: fileId,
      mimeType: 'image/svg+xml',
      dataURL: svgDataUrl(svg) as DataURL,
      created: 0,
    });
    skeletons.push({
      ...common,
      type: 'image',
      id: itemId,
      x: r.x,
      y: r.y,
      width: r.w,
      height: r.h,
      fileId,
      status: 'saved',
      customData: tutorData(itemId, part),
    });
  };

  const emitItem = (itemId: string): string[] => {
    const m = measured.get(itemId);
    const r = lay.items[itemId];
    if (!m || !r) return [];
    if (m.kind === 'curve') {
      return buildCurveSkeletons(skeletons, {
        id: itemId,
        def: m.def,
        language,
        rect: r,
        shift: m.shift,
        ink: INK,
      });
    }
    if (m.kind === 'diagram') {
      return buildDiagramSkeletons(skeletons, { id: itemId, layout: m.layout, rect: r, ink: INK });
    }
    if (m.kind === 'mermaid') {
      emitSvg(itemId, r, m.picture.id as FileId, m.picture.svg, 'mermaid');
    } else if (m.kind === 'formula') {
      emitSvg(itemId, r, m.fileId, m.svg.svg, 'formula');
    } else {
      skeletons.push({
        ...common,
        type: 'text',
        id: itemId,
        x: r.x,
        y: r.y,
        text: m.text,
        fontSize: TEXT_FONT_SIZE,
        customData: tutorData(itemId, 'text'),
      });
    }
    return [itemId];
  };

  for (const f of lay.input) {
    const fr = lay.frames[f.id];
    if (!fr) continue;
    const children: string[] = [];
    for (const item of f.items) {
      children.push(...emitItem(item.id));
    }
    const frameName =
      f.element && 'frame' in f.element.primitive ? f.element.primitive.frame : f.id;
    skeletons.push({
      ...common,
      type: 'frame',
      id: f.id,
      name: frameName,
      children,
      x: fr.x,
      y: fr.y,
      width: fr.w,
      height: fr.h,
      customData: tutorData(f.id, 'frame'),
    });
    for (const ans of f.answers ?? []) {
      const ar = lay.frames[ans.id];
      if (!ar) continue;
      const ansChildren: string[] = [];
      for (const item of ans.items ?? []) {
        ansChildren.push(...emitItem(item.id));
      }
      skeletons.push({
        ...common,
        type: 'frame',
        id: ans.id,
        name: options?.answerTitle ?? ANSWER_TITLE,
        children: ansChildren,
        x: ar.x,
        y: ar.y,
        width: ar.w,
        height: ar.h,
        customData: tutorData(ans.id, 'answer'),
      });
    }
  }

  return {
    skeletons,
    files: [...files.values()],
    frames: { ...lay.frames },
    items: { ...lay.items },
    warnings,
  };
}
