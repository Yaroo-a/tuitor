// Stroke widths offered to the student (BOARD-20, QUESTIONS п.42). Pure module.
//
// Excalidraw has one set, 1 | 2 | 4, for the pen and for shapes. The pen draws `width * 4.25` wide
// at full pressure and a shape outline is `width` wide, so the two need sets of their own to look
// alike: the thickest pen is what used to be the thinnest one. Excalidraw's three buttons read
// their values from here (`patchStrokeWidths` in vite/assets.mjs). Strokes keep the width they
// were drawn with.
import type { AppState } from '@excalidraw/excalidraw/types';

export const STROKE_LEVELS = ['thin', 'bold', 'extraBold'] as const;
export type StrokeLevel = (typeof STROKE_LEVELS)[number];
export type StrokeKind = 'pen' | 'shape';

export const STROKE_WIDTHS: Readonly<Record<StrokeKind, Readonly<Record<StrokeLevel, number>>>> = {
  pen: { thin: 0.25, bold: 0.5, extraBold: 1 },
  shape: { thin: 0.5, bold: 1, extraBold: 2 },
};
export const DEFAULT_STROKE_LEVEL: StrokeLevel = 'bold';

/** Name of the global the patched Excalidraw reads its three values from. */
export const STROKE_WIDTHS_GLOBAL = '__tutorStrokeWidths';

const SHAPE_TOOLS: ReadonlySet<string> = new Set([
  'arrow',
  'line',
  'rectangle',
  'ellipse',
  'diamond',
]);

/** Enlarged system text enlarges every CSS pixel; the ink must not get thicker with it. */
export function strokeWidthOf(kind: StrokeKind, level: StrokeLevel, textScale = 1): number {
  const scale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
  return Math.round((STROKE_WIDTHS[kind][level] / scale) * 1000) / 1000;
}

type State = Pick<AppState, 'activeTool' | 'currentItemStrokeWidth'>;

/** Keeps the level the student chose while the tool, and with it the set of widths, changes. */
export class StrokeWidths {
  private kind: StrokeKind = 'pen';
  private level: StrokeLevel = DEFAULT_STROKE_LEVEL;
  private seen: number | null = null;
  textScale = 1;

  /** The value of one of the three buttons, for the tool or the selection they act on now. */
  value(level: StrokeLevel): number {
    return strokeWidthOf(this.kind, level, this.textScale);
  }

  /**
   * Call on every change. `selectedTypes` are the types of the selected elements. Returns the
   * width to set as the current one, or `null` if it is right already.
   */
  update(state: State, selectedTypes: readonly string[]): number | null {
    const width = state.currentItemStrokeWidth;
    if (width !== this.seen) {
      this.seen = width;
      this.level = STROKE_LEVELS.find((l) => this.value(l) === width) ?? this.level;
    }
    const tool = state.activeTool.type;
    if (tool === 'freedraw') this.kind = 'pen';
    else if (SHAPE_TOOLS.has(tool)) this.kind = 'shape';
    else {
      // Selection: the buttons change what is selected, the next tool sets its own width.
      if (selectedTypes.length > 0) {
        this.kind = selectedTypes.every((t) => t === 'freedraw') ? 'pen' : 'shape';
      }
      return null;
    }
    const want = this.value(this.level);
    if (width === want) return null;
    this.seen = want;
    return want;
  }
}

const published: StrokeWidths[] = [];

/**
 * Let Excalidraw's buttons read the widths of this board. Returns the undo for its unmount: the
 * board mounted before it, if there is one, gets its buttons back.
 */
export function publishStrokeWidths(widths: StrokeWidths): () => void {
  const target = globalThis as unknown as Record<string, unknown>;
  target[STROKE_WIDTHS_GLOBAL] = (level: StrokeLevel) => published.at(-1)?.value(level);
  published.push(widths);
  return () => {
    const at = published.lastIndexOf(widths);
    if (at >= 0) published.splice(at, 1);
  };
}
