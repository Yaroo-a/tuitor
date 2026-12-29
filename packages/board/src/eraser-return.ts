// `Escape` on the eraser gives the last tool back (BOARD-27). Excalidraw notes that tool only when
// the eraser comes from its shortcut or from the button of the pen. Chosen on the toolbar, it keeps
// an older note, mostly the pen. Pure module.
import type { AppState } from '@excalidraw/excalidraw/types';

type ActiveTool = AppState['activeTool'];

export class EraserReturn {
  private last: ActiveTool | null = null;

  /** Call on every change. Returns the active tool to set, or `null` if its note is right. */
  update(tool: ActiveTool): ActiveTool | null {
    if (tool.type !== 'eraser') {
      this.last = tool;
      return null;
    }
    if (!this.last || tool.lastActiveTool?.type === this.last.type) return null;
    const { type, customType } = this.last;
    return { ...tool, lastActiveTool: { type, customType } as ActiveTool['lastActiveTool'] };
  }
}
