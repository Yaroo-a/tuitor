// How far Excalidraw 0.18.1's own UI reaches into the board, measured from the DOM:
// - left: the desktop layout's column: the properties panel `.App-menu__left` and, under it, the
//   zoom and undo buttons. The buttons stay when the panel goes (eraser, hand, selection), so the
//   inset, and with it the placement of frames, does not depend on the current tool;
// - top: the tool bar `.App-toolbar-container` (both layouts) and the optional host
//   `renderTopLeft` slot. The slot is a button, not a column: reaching in from the top is enough,
//   counting it on the left as well would cost the narrow layout a whole empty column;
// - bottom: the mobile layout's bar (`.App-bottom-bar footer`, without the style menu the student
//   opens above it).
// Nothing there reaches in from the right as a full-height strip.
import type { ViewInsets } from './layout';

export const PANEL_SELECTORS = {
  left: ['.App-menu__left', '.layer-ui__wrapper__footer-left'],
  top: ['.App-toolbar-container', '.tutor-board-top-left-inner'],
  bottom: ['.App-bottom-bar footer.App-toolbar'],
} as const;

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface PanelHost {
  getBoundingClientRect(): Box;
  querySelector(selector: string): { getBoundingClientRect(): Box } | null;
}

export function measureInsets(board: PanelHost | null): ViewInsets {
  const insets = { left: 0, top: 0, right: 0, bottom: 0 };
  if (!board) return insets;
  const outer = board.getBoundingClientRect();
  for (const side of ['left', 'top', 'bottom'] as const) {
    for (const selector of PANEL_SELECTORS[side]) {
      const box = board.querySelector(selector)?.getBoundingClientRect();
      // Hidden, or slid off the board (zen mode): covers nothing.
      if (!box || box.width <= 0 || box.height <= 0) continue;
      if (box.right <= outer.left || box.bottom <= outer.top || box.top >= outer.bottom) continue;
      const reach =
        side === 'left'
          ? box.right - outer.left
          : side === 'top'
            ? box.bottom - outer.top
            : outer.bottom - box.top;
      insets[side] = Math.max(insets[side], reach);
    }
  }
  return insets;
}
