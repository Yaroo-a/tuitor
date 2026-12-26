import { describe, expect, it } from 'vitest';
import {
  publishStrokeWidths,
  STROKE_WIDTHS_GLOBAL,
  strokeWidthOf,
  StrokeWidths,
  type StrokeLevel,
} from './stroke-width';

const state = (type: string, width: number) =>
  ({ activeTool: { type }, currentItemStrokeWidth: width }) as never;

describe('stroke widths (BOARD-20)', () => {
  it('the thickest pen is what used to be the thinnest', () => {
    const pen = (['thin', 'bold', 'extraBold'] as const).map((l) => strokeWidthOf('pen', l));
    expect(pen).toEqual([0.25, 0.5, 1]);
  });

  it('enlarged system text does not make the ink thicker on the screen', () => {
    for (const scale of [1, 1.36, 2]) {
      expect(strokeWidthOf('pen', 'extraBold', scale) * scale).toBeCloseTo(1, 2);
    }
    for (const bad of [0, -1, NaN, Infinity]) expect(strokeWidthOf('pen', 'thin', bad)).toBe(0.25);
  });

  it('keeps the chosen level when the tool changes, in either direction', () => {
    const w = new StrokeWidths();
    expect(w.update(state('freedraw', 0.5), [])).toBeNull();
    expect(w.update(state('freedraw', 0.25), [])).toBeNull();
    expect(w.update(state('arrow', 0.25), [])).toBe(0.5);
    // 0.5 is "thin" for a shape, although it is "bold" for the pen.
    expect(w.update(state('arrow', 0.5), [])).toBeNull();
    expect(w.update(state('freedraw', 0.5), [])).toBe(0.25);
    expect(w.value('extraBold')).toBe(1);
  });

  it('the eraser and an empty selection change nothing', () => {
    const w = new StrokeWidths();
    w.update(state('freedraw', 1), []);
    expect(w.update(state('eraser', 1), [])).toBeNull();
    expect(w.update(state('selection', 1), [])).toBeNull();
    expect(w.update(state('rectangle', 1), [])).toBe(2);
  });

  it('the buttons offer the widths of what is selected', () => {
    const w = new StrokeWidths();
    w.update(state('freedraw', 0.5), []);
    w.update(state('selection', 0.5), ['arrow']);
    expect(w.value('thin')).toBe(0.5);
    // "thin" is pressed for the arrow: the next pen stroke is thin as well.
    w.update(state('selection', 0.5), ['freedraw']);
    expect(w.value('thin')).toBe(0.25);
    w.update(state('selection', 1), ['freedraw']);
    expect(w.update(state('arrow', 1), [])).toBe(2);
  });

  it('a new text scale changes the current width', () => {
    const w = new StrokeWidths();
    w.update(state('freedraw', 1), []);
    w.textScale = 2;
    expect(w.update(state('freedraw', 1), [])).toBe(0.5);
    expect(w.update(state('freedraw', 0.5), [])).toBeNull();
  });

  it('the buttons read the board on the screen, also after another one is unmounted', () => {
    const read = (level: StrokeLevel) =>
      (globalThis as unknown as Record<string, (l: StrokeLevel) => number | undefined>)[
        STROKE_WIDTHS_GLOBAL
      ]!(level);
    const first = new StrokeWidths();
    const second = new StrokeWidths();
    const removeFirst = publishStrokeWidths(first);
    const removeSecond = publishStrokeWidths(second);
    first.update(state('arrow', 1), []);
    expect(read('extraBold')).toBe(1);
    removeSecond();
    expect(read('extraBold')).toBe(2);
    removeFirst();
    // Excalidraw's own values take over.
    expect(read('extraBold')).toBeUndefined();
  });
});
