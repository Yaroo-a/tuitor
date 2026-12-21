// Spike layout: just enough to place elements without coordinates from the model.
// Frames go top to bottom; a frame's content stacks inside it; an answer frame sits to the
// right of its tutor frame. The real engine (BOARD-02) replaces this.
import { primitiveKind, type BoardElement } from '../../../../packages/contracts/src/board';
import type { Rect } from './curves';

export const LAYOUT = {
  pad: 24,
  gap: 24,
  frameWidth: 560,
  answerWidth: 360,
  titleHeight: 40,
  innerPad: 16,
  innerGap: 12,
} as const;

/** Height of a content element at the given width (formula heights come from measurement). */
export type Measure = (el: BoardElement, width: number) => number;

export const defaultMeasure: Measure = (el) => {
  switch (primitiveKind(el.primitive)) {
    case 'text':
      return 56;
    case 'curve':
      return 220;
    default:
      return 120;
  }
};

export function layoutBoard(
  elements: readonly BoardElement[],
  answerNextTo: (id: string) => string | undefined,
  measure: Measure = defaultMeasure,
): Map<string, Rect> {
  const L = LAYOUT;
  const rects = new Map<string, Rect>();
  const frames = elements.filter((e) => primitiveKind(e.primitive) === 'frame');
  const answers = elements.filter((e) => primitiveKind(e.primitive) === 'answer');
  let y = L.pad;
  for (const frame of frames) {
    const children = elements.filter(
      (e) => e.parentId === frame.id && !['annotation', 'answer'].includes(primitiveKind(e.primitive)),
    );
    const innerW = L.frameWidth - 2 * L.innerPad;
    let cy = y + L.titleHeight;
    for (const child of children) {
      const h = measure(child, innerW);
      rects.set(child.id, { x: L.pad + L.innerPad, y: cy, w: innerW, h });
      cy += h + L.innerGap;
    }
    let h = Math.max(cy - y + L.innerPad - L.innerGap, L.titleHeight + 80);
    const answer = answers.find((a) => answerNextTo(a.id) === frame.id);
    if (answer) {
      h = Math.max(h, 280);
      rects.set(answer.id, { x: L.pad + L.frameWidth + L.gap, y, w: L.answerWidth, h });
    }
    rects.set(frame.id, { x: L.pad, y, w: L.frameWidth, h });
    y += h + L.gap;
  }
  return rects;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
