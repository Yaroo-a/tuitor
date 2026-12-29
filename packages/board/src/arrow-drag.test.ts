import { describe, expect, it, vi } from 'vitest';

vi.mock('@excalidraw/excalidraw', () => ({
  viewportCoordsToSceneCoords: vi.fn(),
  CaptureUpdateAction: {},
}));

import { boundLineAt, hitsMiddleHandle } from './arrow-drag';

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

describe('boundLineAt (BOARD-27)', () => {
  type Scene = Parameters<typeof boundLineAt>[0];
  const el = (id: string, more: object) => ({
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 0,
    angle: 0,
    locked: false,
    ...more,
  });
  const line = (id: string, more: object = {}) =>
    el(id, {
      type: 'arrow',
      points: [
        [0, 0],
        [100, 0],
      ],
      startBinding: null,
      endBinding: { elementId: 'box' },
      ...more,
    });
  const middle = { x: 50, y: 0 };
  const found = (elements: object[], selected = {}, at = middle) =>
    boundLineAt(elements as unknown as Scene, selected, at, 1)?.id ?? null;

  it.each<[string, object, string | null]>([
    ['an arrow bound at one end', {}, 'a'],
    ['a line', { type: 'line' }, 'a'],
    ['a loose arrow, which moves', { endBinding: null }, null],
    ['a turned arrow', { angle: 1 }, null],
    ['an elbow arrow', { elbowed: true }, null],
    ['an element of the tutor', { locked: true }, null],
  ])('%s', (_name, more, id) => {
    expect(found([line('a', more)])).toBe(id);
  });

  it('finds an arrow that runs to the left', () => {
    const left = line('a', {
      x: 100,
      points: [
        [0, 0],
        [-100, 0],
      ],
    });
    expect(found([left])).toBe('a');
  });

  it('leaves the press to what lies on top, and to a selection next to it', () => {
    expect(found([line('a')], {}, { x: 20, y: 0 })).toBeNull();
    expect(found([line('a'), el('top', { y: -10, height: 20 })])).toBeNull();
    expect(found([el('below', { y: -10, height: 20 }), line('a')])).toBe('a');
    const far = el('box', { x: 300 });
    expect(found([far, line('a')], { box: true })).toBe('a');
    expect(found([el('box', { y: 20 }), line('a')], { box: true })).toBeNull();
    expect(found([far, line('a')], { box: true, a: true })).toBeNull();
  });
});
