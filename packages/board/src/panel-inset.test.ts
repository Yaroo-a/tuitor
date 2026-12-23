import { describe, expect, it } from 'vitest';
import { measureLeftInset, PROPERTIES_PANEL_SELECTOR, type PanelHost } from './panel-inset';

const box = (left: number, width: number, height = 500) => ({
  left,
  width,
  height,
  right: left + width,
});
const board = (panel: ReturnType<typeof box> | null): PanelHost => ({
  getBoundingClientRect: () => box(300, 800),
  querySelector: (selector) =>
    selector === PROPERTIES_PANEL_SELECTOR && panel ? { getBoundingClientRect: () => panel } : null,
});

describe('measureLeftInset (BOARD-14)', () => {
  it('is the panel right edge relative to the board', () => {
    expect(measureLeftInset(board(box(316, 200)))).toBe(216);
  });

  it('is 0 without a panel, with a hidden one, or with one moved off the board', () => {
    expect(measureLeftInset(null)).toBe(0);
    expect(measureLeftInset(board(null))).toBe(0);
    expect(measureLeftInset(board(box(316, 0, 0)))).toBe(0);
    expect(measureLeftInset(board(box(0, 200)))).toBe(0);
  });
});
