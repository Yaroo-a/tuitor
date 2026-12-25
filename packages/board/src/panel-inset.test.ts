import { describe, expect, it } from 'vitest';
import { measureInsets, PANEL_SELECTORS, type PanelHost } from './panel-inset';

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
/** An 800×600 board at (300, 100) with the given elements. */
const board = (elements: Record<string, ReturnType<typeof box>>): PanelHost => ({
  getBoundingClientRect: () => box(300, 100, 800, 600),
  querySelector: (selector) => {
    const found = elements[selector];
    return found ? { getBoundingClientRect: () => found } : null;
  },
});

const [panel, footer] = PANEL_SELECTORS.left;
const [toolbar] = PANEL_SELECTORS.top;
const [mobileBar] = PANEL_SELECTORS.bottom;

describe('measureInsets (BOARD-14)', () => {
  it('is the reach of each bar in from its edge of the board', () => {
    const found = measureInsets(
      board({
        [panel]: box(316, 170, 200, 400),
        [toolbar]: box(500, 116, 400, 44),
        [mobileBar]: box(308, 640, 784, 52),
      }),
    );
    expect(found).toEqual({ left: 216, top: 60, right: 0, bottom: 60 });
  });

  it('reserves the same left column with and without the properties panel', () => {
    const buttons = box(316, 648, 212, 36);
    const withPanel = measureInsets(board({ [panel]: box(316, 170, 200, 400), [footer]: buttons }));
    const without = measureInsets(board({ [footer]: buttons }));
    expect(withPanel).toEqual({ left: 228, top: 0, right: 0, bottom: 0 });
    expect(without).toEqual(withPanel);
  });

  it('is 0 without the bars, with hidden ones, or with ones slid off the board', () => {
    const none = { left: 0, top: 0, right: 0, bottom: 0 };
    expect(measureInsets(null)).toEqual(none);
    expect(measureInsets(board({}))).toEqual(none);
    expect(measureInsets(board({ [panel]: box(316, 170, 0, 0) }))).toEqual(none);
    expect(measureInsets(board({ [panel]: box(-700, 170, 200, 400) }))).toEqual(none);
    expect(measureInsets(board({ [footer]: box(316, 740, 220, 36) }))).toEqual(none);
  });

  it('accounts for the top-left slot alongside the properties panel and toolbar (BOARD-15)', () => {
    const topLeft = '.tutor-board-top-left-inner';
    // A 44 px button must not reserve a whole column: it only reaches in from the top.
    expect(PANEL_SELECTORS.left).not.toContain(topLeft);
    expect(PANEL_SELECTORS.top).toContain(topLeft);

    // Slot alone (e.g. mobile layout without properties panel or top toolbar).
    const slotOnly = measureInsets(board({ [topLeft]: box(316, 116, 140, 44) }));
    expect(slotOnly).toEqual({ left: 0, top: 60, right: 0, bottom: 0 });

    // Slot + properties panel: the panel sets the left inset, the slot the top one.
    const slotAndPanel = measureInsets(
      board({
        [topLeft]: box(316, 116, 140, 44),
        [panel]: box(316, 172, 202, 400),
      }),
    );
    expect(slotAndPanel).toEqual({ left: 218, top: 60, right: 0, bottom: 0 });
  });
});
