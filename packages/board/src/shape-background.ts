// The pen never fills (BOARD-18): Excalidraw would fill a closed stroke with the background chosen
// for shapes, and the pen panel has no control to take it off. Pure module.
import type { AppState } from '@excalidraw/excalidraw/types';

const NONE = 'transparent';

/** Puts the background of the shapes aside while the pen is the tool. */
export class ShapeBackground {
  private aside: string | null = null;

  /** Call on every change. Returns the background to set as the current one, `null` if it is right. */
  update(state: {
    readonly activeTool: { readonly type: string };
    readonly currentItemBackgroundColor: AppState['currentItemBackgroundColor'];
  }): string | null {
    const current = state.currentItemBackgroundColor;
    if (state.activeTool.type === 'freedraw') {
      if (current === NONE) return null;
      this.aside = current;
      return NONE;
    }
    const back = this.aside;
    this.aside = null;
    return current === NONE ? back : null;
  }
}
