// What Excalidraw's properties panel is for right now (BOARD-18); `board.css` hides the rest of it.
import type { AppState } from '@excalidraw/excalidraw/types';

export type PanelKind = 'pen' | 'shape' | 'selection' | 'none';

const SHAPE_TOOLS: ReadonlySet<string> = new Set([
  'arrow',
  'line',
  'rectangle',
  'ellipse',
  'diamond',
  'text',
]);

export function panelKind(
  state: Pick<AppState, 'selectedElementIds'> & {
    readonly activeTool: { readonly type: string };
  },
): PanelKind {
  if (Object.values(state.selectedElementIds).some(Boolean)) return 'selection';
  const tool = state.activeTool.type;
  if (tool === 'freedraw') return 'pen';
  return SHAPE_TOOLS.has(tool) ? 'shape' : 'none';
}
