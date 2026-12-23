// How much of the board's left edge Excalidraw's properties panel covers, measured from the DOM.
// Excalidraw 0.18.1 renders it as `.App-menu__left` in the desktop layout only (the mobile layout
// has a bottom sheet instead), so no panel means no inset.
export const PROPERTIES_PANEL_SELECTOR = '.App-menu__left';

interface Box {
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

export interface PanelHost {
  getBoundingClientRect(): Box;
  querySelector(selector: string): { getBoundingClientRect(): Box } | null;
}

export function measureLeftInset(board: PanelHost | null): number {
  const panel = board?.querySelector(PROPERTIES_PANEL_SELECTOR)?.getBoundingClientRect();
  if (!board || !panel || panel.width <= 0 || panel.height <= 0) return 0;
  return Math.max(0, panel.right - board.getBoundingClientRect().left);
}
