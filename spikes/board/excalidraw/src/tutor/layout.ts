// Temporary layout for the spike (the real engine is BOARD-02): pure function, no coordinates
// from the model. Tutor frames go top-down in one column without overlaps; an answer frame
// stands to the right of the tutor frame it belongs to; content inside a frame goes top-down.
// Units are Excalidraw scene px.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Measured content of one frame item (formula size comes from MathJax, curve is fixed). */
export interface ItemSize {
  id: string;
  w: number;
  h: number;
}

export interface FrameInput {
  id: string;
  items: ItemSize[];
  /** Answer frame placed next to this frame, if any. */
  answerId?: string;
}

export interface Layout {
  frames: Record<string, Rect>;
  items: Record<string, Rect>;
}

export const FRAME_W = 560;
export const ANSWER_W = 480;
export const PAD = 24;
export const TITLE_GAP = 8; // Excalidraw draws the frame name above the frame
export const GAP_X = 48;
export const GAP_Y = 72;
export const MIN_H = 320;

export function layoutBoard(frames: readonly FrameInput[]): Layout {
  const out: Layout = { frames: {}, items: {} };
  let y = 0;
  for (const f of frames) {
    let cy = y + PAD + TITLE_GAP;
    for (const it of f.items) {
      const w = Math.min(it.w, FRAME_W - 2 * PAD);
      out.items[it.id] = { x: PAD, y: cy, w, h: it.h };
      cy += it.h + PAD;
    }
    const h = Math.max(MIN_H, cy - y);
    out.frames[f.id] = { x: 0, y, w: FRAME_W, h };
    if (f.answerId) out.frames[f.answerId] = { x: FRAME_W + GAP_X, y, w: ANSWER_W, h };
    y += h + GAP_Y;
  }
  return out;
}

/** True when two rects overlap (touching edges do not count). */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
