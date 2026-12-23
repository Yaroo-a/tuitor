// Compatibility shim: layout moved to `../layout` (BOARD-03 / BOARD-04).
// Zero duplicated Rect/overlaps/contains/constants — everything delegates to `../layout`.
// Safe to delete once no external caller imports `./tutor/layout`.
import { DEFAULT_LAYOUT_OPTIONS, layout, type LayoutFrameInput, type Rect } from '../layout';

export { contains, overlaps, type Rect } from '../layout';

/** Measured content of one frame item. */
export interface ItemSize {
  id: string;
  w: number;
  h: number;
}

export interface FrameInput {
  id: string;
  items: readonly ItemSize[];
  /** Answer frame placed next to this frame, if any. */
  answerId?: string | undefined;
}

export interface Layout {
  frames: Record<string, Rect>;
  items: Record<string, Rect>;
}

export const FRAME_W = DEFAULT_LAYOUT_OPTIONS.maxFrameWidth;
export const ANSWER_W = DEFAULT_LAYOUT_OPTIONS.answerWidth;
export const PAD = DEFAULT_LAYOUT_OPTIONS.padding;
export const TITLE_GAP = DEFAULT_LAYOUT_OPTIONS.titleGap;
export const GAP_X = DEFAULT_LAYOUT_OPTIONS.answerGapX;
export const GAP_Y = DEFAULT_LAYOUT_OPTIONS.frameGap;
export const MIN_H = DEFAULT_LAYOUT_OPTIONS.minFrameHeight;
/** Widest item that fits into a frame. */
export const CONTENT_W = FRAME_W - 2 * PAD;

export function layoutBoard(
  frames: readonly FrameInput[],
  viewportWidth: number = DEFAULT_LAYOUT_OPTIONS.viewportWidth,
): Layout {
  const input: LayoutFrameInput[] = frames.map((f) => ({
    id: f.id,
    items: f.items.map((it) => ({
      id: it.id,
      kind: 'text',
      size: { w: it.w, h: it.h },
    })),
    answers: f.answerId ? [{ id: f.answerId, items: [] }] : [],
  }));
  const res = layout(input, { viewportWidth });
  return { frames: { ...res.frames }, items: { ...res.items } };
}
