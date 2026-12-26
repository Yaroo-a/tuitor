import { describe, expect, it } from 'vitest';
import { windowSize } from './window-size.js';

describe('windowSize (п.33)', () => {
  it('opens at 1280x800 with a smallest size of 1100x700', () => {
    expect(windowSize({ width: 1920, height: 1040 })).toEqual({
      width: 1280,
      height: 800,
      minWidth: 1100,
      minHeight: 700,
    });
  });

  it('is never larger than the work area', () => {
    expect(windowSize({ width: 1024, height: 677 })).toEqual({
      width: 1024,
      height: 677,
      minWidth: 1024,
      minHeight: 677,
    });
  });

  it.each([0, 1])('keeps the wanted size when the screen reports %ix%i (headless)', (side) => {
    expect(windowSize({ width: side, height: side })).toEqual({
      width: 1280,
      height: 800,
      minWidth: 1100,
      minHeight: 700,
    });
  });
});
