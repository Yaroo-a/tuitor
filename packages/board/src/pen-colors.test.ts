import { PEN_COLORS } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import { panelKind } from './panel-kind';
import { onDarkBoard, PEN_PALETTE, penColorOnScreen } from './pen-colors';

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe('pen colours (BOARD-18)', () => {
  it('are the six of the contract, black first', () => {
    expect(Object.keys(PEN_PALETTE)).toEqual(['black', 'red', 'green', 'blue', 'orange', 'purple']);
    expect(Object.keys(PEN_PALETTE).sort()).toEqual([...PEN_COLORS].sort());
  });

  it('the dark board is what the filter of Excalidraw makes of white', () => {
    expect(onDarkBoard('#ffffff')).toBe('#121212');
    expect(onDarkBoard('#1e1e1e')).toBe('#d3d3d3');
  });

  it.each(PEN_COLORS)('%s reads on the light and on the dark board', (color) => {
    expect(contrast(penColorOnScreen(color, 'light'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(penColorOnScreen(color, 'dark'), onDarkBoard('#ffffff')),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('black is neutral and stands out most in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const board = theme === 'dark' ? onDarkBoard('#ffffff') : '#ffffff';
      const own = penColorOnScreen('black', theme);
      expect(new Set(channels(own)).size).toBe(1);
      expect(contrast(own, board)).toBeGreaterThan(15);
      for (const other of PEN_COLORS.filter((c) => c !== 'black')) {
        expect(contrast(own, board)).toBeGreaterThan(
          contrast(penColorOnScreen(other, theme), board),
        );
      }
    }
  });
});

describe('panelKind (BOARD-18)', () => {
  const kind = (type: string, selected: Record<string, true> = {}) =>
    panelKind({ activeTool: { type }, selectedElementIds: selected });

  it('follows the tool, a selection comes first', () => {
    expect(kind('freedraw')).toBe('pen');
    expect(['rectangle', 'arrow', 'text'].map((t) => kind(t))).toEqual(['shape', 'shape', 'shape']);
    expect(['selection', 'eraser', 'hand'].map((t) => kind(t))).toEqual(['none', 'none', 'none']);
    expect(kind('selection', { a: true })).toBe('selection');
    expect(kind('freedraw', { a: true })).toBe('selection');
  });
});
