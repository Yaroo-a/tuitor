// How far Excalidraw 0.18.1's own UI reaches into the board, measured from the DOM:
// - left: the properties panel `.App-menu__left` (desktop layout only);
// - top: the tool bar `.App-toolbar-container` (both layouts);
// - bottom: the mobile layout's bar (`.App-bottom-bar footer`, without the style menu the student
//   opens above it) or the desktop footer's zoom and undo buttons.
// Nothing there reaches in from the right as a full-height strip.
import { DEFAULT_SCROLL_MARGIN_PX, type ViewInsets } from './layout';

export const PANEL_SELECTORS = {
  left: ['.App-menu__left'],
  top: ['.App-toolbar-container'],
  bottom: ['.App-bottom-bar footer.App-toolbar', '.layer-ui__wrapper__footer-left'],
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
      // The desktop footer buttons sit under the left panel's column: frames are placed clear of
      // that column anyway, so reserving a strip below as well would only hide the condition.
      const column = insets.left > 0 ? outer.left + insets.left + DEFAULT_SCROLL_MARGIN_PX : 0;
      if (side === 'bottom' && box.right <= column) continue;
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
