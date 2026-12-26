import { describe, expect, it } from 'vitest';
import { isWaylandWindow, openingSizeForTextScale, windowSize } from './window-size.js';

describe('windowSize (п.33)', () => {
  it('opens at 1280x800 with a smallest size of 1100x700', () => {
    expect(windowSize({ width: 1920, height: 1040 }, false)).toEqual({
      width: 1280,
      height: 800,
      minWidth: 1100,
      minHeight: 700,
    });
  });

  it('is never larger than the work area', () => {
    expect(windowSize({ width: 1024, height: 677 }, false)).toEqual({
      width: 1024,
      height: 677,
      minWidth: 1024,
      minHeight: 677,
    });
  });

  it.each([0, 1])('keeps the wanted size when the screen reports %ix%i (headless)', (side) => {
    expect(windowSize({ width: side, height: side }, false)).toEqual({
      width: 1280,
      height: 800,
      minWidth: 1100,
      minHeight: 700,
    });
  });
});

describe('windowSize on Wayland (SHELL-14)', () => {
  it('has no smallest size, so the page always fits the tile', () => {
    expect(windowSize({ width: 1536, height: 864 }, true)).toEqual({ width: 1280, height: 800 });
  });
});

describe('openingSizeForTextScale (SHELL-14)', () => {
  it('keeps the default size without enlarged text', () => {
    expect(openingSizeForTextScale({ width: 1536, height: 864 }, 1)).toEqual({
      width: 1280,
      height: 800,
    });
  });

  it('fits the enlarged window into the work area', () => {
    const area = { width: 1536, height: 829 };
    const size = openingSizeForTextScale(area, 1.359375);
    expect(size).toEqual({ width: 1129, height: 609 });
    expect(size.width * 1.359375).toBeLessThanOrEqual(area.width);
    expect(size.height * 1.359375).toBeLessThanOrEqual(area.height);
  });

  it.each([0, 0.8, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'treats a text scale of %s as no enlargement',
    (scale) => {
      expect(openingSizeForTextScale({ width: 1920, height: 1040 }, scale)).toEqual({
        width: 1280,
        height: 800,
      });
    },
  );

  it('ignores a work area that is not a screen', () => {
    expect(openingSizeForTextScale({ width: 1, height: 1 }, 1.36)).toEqual({
      width: 1280,
      height: 800,
    });
  });
});

describe('isWaylandWindow', () => {
  it.each([
    ['linux', '', { XDG_SESSION_TYPE: 'wayland' }, true],
    ['linux', 'auto', { WAYLAND_DISPLAY: 'wayland-1' }, true],
    ['linux', 'wayland', {}, true],
    ['linux', '', { XDG_SESSION_TYPE: 'x11' }, false],
    ['linux', 'x11', { XDG_SESSION_TYPE: 'wayland' }, false],
    ['linux', 'headless', { WAYLAND_DISPLAY: 'wayland-1' }, false],
    ['win32', '', {}, false],
    ['darwin', '', { WAYLAND_DISPLAY: 'wayland-1' }, false],
  ] as const)('%s, ozone "%s", %o: %s', (platform, ozone, env, expected) => {
    expect(isWaylandWindow(platform, ozone, env)).toBe(expected);
  });
});
