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

const [panel] = PANEL_SELECTORS.left;
const [toolbar] = PANEL_SELECTORS.top;
const [mobileBar, footer] = PANEL_SELECTORS.bottom;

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
    expect(measureInsets(board({ [footer]: box(316, 648, 220, 36) })).bottom).toBe(52);
    // Within the properties panel's column the footer covers nothing extra.
    const both = { [panel]: box(316, 170, 200, 400), [footer]: box(316, 648, 220, 36) };
    expect(measureInsets(board(both)).bottom).toBe(0);
  });

  it('is 0 without the bars, with hidden ones, or with ones slid off the board', () => {
    const none = { left: 0, top: 0, right: 0, bottom: 0 };
    expect(measureInsets(null)).toEqual(none);
    expect(measureInsets(board({}))).toEqual(none);
    expect(measureInsets(board({ [panel]: box(316, 170, 0, 0) }))).toEqual(none);
    expect(measureInsets(board({ [panel]: box(-700, 170, 200, 400) }))).toEqual(none);
    expect(measureInsets(board({ [footer]: box(316, 740, 220, 36) }))).toEqual(none);
  });
});
