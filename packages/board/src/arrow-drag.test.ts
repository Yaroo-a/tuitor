import { describe, expect, it, vi } from 'vitest';

vi.mock('@excalidraw/excalidraw', () => ({ viewportCoordsToSceneCoords: vi.fn() }));

import { hitsMiddleHandle } from './arrow-drag';

describe('hitsMiddleHandle (BOARD-20)', () => {
  const from = { x: 0, y: 0 };
  const to = { x: 100, y: 0 };
  it.each([
    ['the middle', { x: 50, y: 3 }, 1, true],
    ['beside it', { x: 70, y: 0 }, 1, false],
    ['an end', { x: 98, y: 0 }, 1, false],
    ['the same distance, zoomed in', { x: 58, y: 0 }, 2, false],
    ['the same distance, zoomed out', { x: 70, y: 0 }, 0.5, true],
  ])('%s', (_name, at, zoom, hit) => {
    expect(hitsMiddleHandle(from, to, at, zoom)).toBe(hit);
  });

  it('a short arrow keeps its ends', () => {
    expect(hitsMiddleHandle(from, { x: 12, y: 0 }, { x: 6, y: 0 }, 1)).toBe(false);
  });
});
