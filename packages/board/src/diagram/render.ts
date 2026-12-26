// Laid out diagram → Excalidraw skeletons (BOARD-11). Pure.
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { Rect } from '../layout';
import {
  ARROW_FONT_SIZE,
  BLOCK_FONT_SIZE,
  PAD_Y,
  type DiagramLayout,
  type PlacedText,
} from './layout';

export type DiagramTutorPart = 'block' | 'arrow' | 'label';

/** Light palette; Excalidraw's dark theme inverts it on the screen. */
export const DIAGRAM_BLOCK_FILL = '#eef3ea';

export interface BuildDiagramOptions {
  /** Contract element id (e.g. `t2`). */
  readonly id: string;
  readonly layout: DiagramLayout;
  /** Where the layout engine put the diagram; smaller than the diagram in a very narrow frame. */
  readonly rect: Rect;
  readonly ink: string;
}

/** Arrows lie under the blocks. Returns the ids of the parts for the parent frame. */
export function buildDiagramSkeletons(
  out: ExcalidrawElementSkeleton[],
  { id, layout, rect, ink }: BuildDiagramOptions,
): string[] {
  const ids: string[] = [];
  const k = layout.w > 0 ? Math.min(1, rect.w / layout.w) : 1;
  const base = (part: DiagramTutorPart, elementId: string) => {
    ids.push(elementId);
    return {
      id: elementId,
      locked: true,
      roughness: 0,
      opacity: 100,
      strokeColor: ink,
      customData: { author: 'tutor' as const, boardId: id, part },
    };
  };
  // The box is the layout's, not the measured one: a measurement depends on whether the font has
  // loaded yet, and a restored board must be the same picture (`tutorElementsOf`).
  const text = (
    elementId: string,
    t: PlacedText,
    inset: number,
    fontSize: number,
    textAlign: 'left' | 'center' | 'right',
  ) => {
    out.push({
      ...base('label', elementId),
      type: 'text',
      x: rect.x + t.x * k,
      y: rect.y + (t.y + inset) * k,
      width: t.w * k,
      // Whole pixels: Excalidraw resamples a text of fractional size and small letters blur.
      height: (t.h - 2 * inset) * k,
      autoResize: false,
      textAlign,
      text: t.text,
      fontSize: fontSize * k,
    });
  };

  layout.arrows.forEach((arrow, i) => {
    const [start] = arrow.points;
    if (!start) return;
    const points = arrow.points.map((p) => [(p.x - start.x) * k, (p.y - start.y) * k]);
    const xs = points.map((p) => p[0]!);
    const ys = points.map((p) => p[1]!);
    out.push({
      ...base('arrow', `${id}::arrow-${i}`),
      type: 'arrow',
      x: rect.x + start.x * k,
      y: rect.y + start.y * k,
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
      points: points as never,
      strokeWidth: 1.5,
      endArrowhead: 'triangle',
    });
  });
  layout.blocks.forEach((block, i) => {
    out.push({
      ...base('block', `${id}::block-${i}`),
      type: 'rectangle',
      x: rect.x + block.x * k,
      y: rect.y + block.y * k,
      width: block.w * k,
      height: block.h * k,
      strokeWidth: 1.5,
      backgroundColor: DIAGRAM_BLOCK_FILL,
      fillStyle: 'solid',
      roundness: { type: 3 },
    });
    text(`${id}::text-${i}`, block, PAD_Y, BLOCK_FONT_SIZE, 'center');
  });
  layout.arrows.forEach((arrow, i) => {
    const { label } = arrow;
    if (label) text(`${id}::label-${i}`, label, 0, ARROW_FONT_SIZE, label.align);
  });
  return ids;
}
