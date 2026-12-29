import { describe, expect, it } from 'vitest';
import type { BoardElement } from '@tutor/contracts';
import {
  DEFAULT_LAYOUT_OPTIONS,
  contains,
  fitToContentWidth,
  groupBoardElements,
  layout,
  layoutFromBoardElements,
  overlaps,
  relayout,
  sanitizeSize,
  type LayoutFrameInput,
  type MeasureFn,
  type Size,
} from './index';

function mapMeasure(sizes: Record<string, Size>): MeasureFn {
  return (el) => sizes[el.id] ?? el.size ?? { w: 0, h: 0 };
}

function sampleFrames(): LayoutFrameInput[] {
  return [
    {
      id: 'f1',
      items: [
        { id: 't1', kind: 'text' },
        { id: 'm1', kind: 'text' },
      ],
      answers: [{ id: 'a1', items: [] }],
    },
    {
      id: 'f2',
      items: [
        { id: 'c1', kind: 'curve' },
        { id: 't2', kind: 'text' },
      ],
    },
    {
      id: 'f3',
      items: [],
    },
  ];
}

const sampleSizes: Record<string, Size> = {
  t1: { w: 300, h: 60 },
  m1: { w: 1024, h: 120 },
  c1: { w: 400, h: 260 },
  t2: { w: 200, h: 40 },
};

describe('geometry helpers', () => {
  it('sanitizes negative, NaN, Infinity, and fractional sizes', () => {
    expect(sanitizeSize({ w: -10, h: 12.1 })).toEqual({ w: 0, h: 13 });
    expect(sanitizeSize({ w: Number.NaN, h: Number.POSITIVE_INFINITY })).toEqual({ w: 0, h: 0 });
  });

  it('scales wide elements proportionally without enlarging narrow ones', () => {
    expect(fitToContentWidth({ w: 200, h: 50 }, 500)).toEqual({ w: 200, h: 50 });
    expect(fitToContentWidth({ w: 1000, h: 100 }, 500)).toEqual({ w: 500, h: 50 });
    expect(fitToContentWidth({ w: 900, h: 90 }, 512)).toEqual({ w: 512, h: 52 });
    expect(fitToContentWidth({ w: 0, h: 40 }, 500)).toEqual({ w: 0, h: 40 });
    expect(fitToContentWidth({ w: 100, h: 40 }, 0)).toEqual({ w: 0, h: 0 });
  });
});

describe('layout', () => {
  it('handles empty input cleanly', () => {
    const res = layout([], { measure: mapMeasure({}) });
    expect(res.order).toEqual([]);
    expect(res.frames).toEqual({});
    expect(res.items).toEqual({});
    expect(res.rects).toEqual({});
    expect(res.totalWidth).toBe(0);
    expect(res.totalHeight).toBe(0);
    expect(res.scrollTarget).toBeNull();
    expect(res.scrollTargetId).toBeNull();
  });

  it('places tutor frames top-to-bottom and answer frames to the right on wide viewports', () => {
    const res = layout(sampleFrames(), {
      viewportWidth: 1280,
      origin: { x: 40, y: 40 },
      measure: mapMeasure(sampleSizes),
    });

    const f1 = res.frames.f1!;
    const a1 = res.frames.a1!;
    const f2 = res.frames.f2!;
    const f3 = res.frames.f3!;

    expect(res.answerPlacements.a1).toBe('side');
    expect(f1.x).toBe(40);
    expect(f1.y).toBe(40);
    expect(f1.w).toBe(DEFAULT_LAYOUT_OPTIONS.maxFrameWidth);
    expect(a1.x).toBe(f1.x + f1.w + DEFAULT_LAYOUT_OPTIONS.answerGapX);
    expect(a1.y).toBe(f1.y);
    expect(a1.w).toBe(DEFAULT_LAYOUT_OPTIONS.answerWidth);
    expect(a1.h).toBe(f1.h);

    expect(f2.y).toBe(f1.y + f1.h + DEFAULT_LAYOUT_OPTIONS.frameGap);
    expect(f3.y).toBe(f2.y + f2.h + DEFAULT_LAYOUT_OPTIONS.frameGap);
    expect(f3.h).toBe(DEFAULT_LAYOUT_OPTIONS.minFrameHeight);

    // Every child sits inside its parent frame with padding.
    expect(contains(f1, res.items.t1!)).toBe(true);
    expect(contains(f1, res.items.m1!)).toBe(true);
    expect(res.items.m1!.w).toBe(f1.w - 2 * DEFAULT_LAYOUT_OPTIONS.padding);
    expect(res.items.m1!.h).toBe(Math.ceil((120 * res.items.m1!.w) / 1024));
    expect(overlaps(res.items.t1!, res.items.m1!)).toBe(false);

    // Default scrollTarget points to the newest (last) tutor frame.
    expect(res.scrollTargetId).toBe('f3');
    expect(res.scrollTarget).toEqual(f3);

    // Totals exclude origin offset.
    expect(res.totalHeight).toBe(f3.y + f3.h - 40);
    expect(res.totalWidth).toBe(a1.x + a1.w - 40);
  });

  it('shrinks side-by-side widths before falling back below on narrow viewports', () => {
    const d = DEFAULT_LAYOUT_OPTIONS;
    const minSide = d.minFrameWidth + d.answerGapX + d.minAnswerWidth;

    const tightSide = layout(sampleFrames(), {
      viewportWidth: minSide,
      measure: mapMeasure(sampleSizes),
    });
    expect(tightSide.answerPlacements.a1).toBe('side');
    expect(tightSide.frames.f1!.w).toBe(d.minFrameWidth);
    expect(tightSide.frames.a1!.w).toBe(d.minAnswerWidth);
    expect(tightSide.frames.a1!.x).toBe(d.minFrameWidth + d.answerGapX);
    expect(tightSide.frames.a1!.y).toBe(tightSide.frames.f1!.y);

    const below = layout(sampleFrames(), {
      viewportWidth: minSide - 1,
      measure: mapMeasure(sampleSizes),
    });
    expect(below.answerPlacements.a1).toBe('below');
    expect(below.frames.a1!.x).toBe(below.frames.f1!.x);
    expect(below.frames.a1!.y).toBe(below.frames.f1!.y + below.frames.f1!.h + d.answerGapY);
    expect(below.frames.f2!.y).toBe(below.frames.a1!.y + below.frames.a1!.h + d.frameGap);
    expect(overlaps(below.frames.f1!, below.frames.a1!)).toBe(false);
    expect(overlaps(below.frames.a1!, below.frames.f2!)).toBe(false);
  });

  it('supports multiple answer frames without overlaps in both side and below modes', () => {
    const frames: LayoutFrameInput[] = [
      {
        id: 'f1',
        items: [{ id: 't1', kind: 'text' }],
        answers: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
      },
      { id: 'f2', items: [] },
    ];
    for (const viewportWidth of [1280, 500]) {
      const res = layout(frames, {
        viewportWidth,
        measure: mapMeasure({ t1: { w: 200, h: 50 } }),
      });
      const all = Object.values(res.frames);
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          expect(overlaps(all[i]!, all[j]!)).toBe(false);
        }
      }
      expect(res.frames.f2!.y).toBeGreaterThanOrEqual(
        Math.max(res.frames.f1!.y + res.frames.f1!.h, res.frames.a3!.y + res.frames.a3!.h) +
          DEFAULT_LAYOUT_OPTIONS.frameGap,
      );
    }
  });

  it('handles zero-size and huge elements while keeping containment', () => {
    const res = layout(
      [
        {
          id: 'f1',
          items: [
            { id: 'zero', kind: 'text' },
            { id: 'huge', kind: 'image' },
            { id: 'tall', kind: 'series' },
          ],
        },
      ],
      {
        viewportWidth: 1280,
        measure: mapMeasure({
          zero: { w: 0, h: 0 },
          huge: { w: 100_000, h: 50_000 },
          tall: { w: 100, h: 12_000 },
        }),
      },
    );

    const f1 = res.frames.f1!;
    for (const id of ['zero', 'huge', 'tall']) {
      expect(contains(f1, res.items[id]!)).toBe(true);
    }
    expect(overlaps(res.items.zero!, res.items.huge!)).toBe(false);
    expect(overlaps(res.items.huge!, res.items.tall!)).toBe(false);
  });

  it('supports explicit scrollTargetId (tutor frame or answer frame)', () => {
    const res = layout(sampleFrames(), {
      measure: mapMeasure(sampleSizes),
      scrollTargetId: 'a1',
    });
    expect(res.scrollTargetId).toBe('a1');
    expect(res.scrollTarget).toEqual(res.frames.a1);
  });

  it('passes available content width to the measure callback', () => {
    const seenWidths: number[] = [];
    layout([{ id: 'f1', items: [{ id: 't1', kind: 'text' }] }], {
      viewportWidth: 400,
      minFrameWidth: 300,
      maxFrameWidth: 500,
      padding: 20,
      measure: (_el, maxContentWidth) => {
        seenWidths.push(maxContentWidth);
        return { w: maxContentWidth, h: 80 };
      },
    });
    expect(seenWidths).toEqual([360]);
  });

  it('throws an explicit error on duplicate element ids', () => {
    expect(() =>
      layout([
        { id: 'f1', items: [] },
        { id: 'f1', items: [] },
      ]),
    ).toThrow(/Duplicate element id "f1"/);

    expect(() =>
      layout([
        {
          id: 'f1',
          items: [
            { id: 't1', kind: 'text' },
            { id: 't1', kind: 'text' },
          ],
        },
      ]),
    ).toThrow(/Duplicate element id "t1"/);

    expect(() =>
      layout([
        {
          id: 'f1',
          items: [{ id: 'f1', kind: 'text' }],
        },
      ]),
    ).toThrow(/Duplicate element id "f1"/);

    expect(() =>
      layout([
        {
          id: 'f1',
          items: [{ id: 'shared', kind: 'text' }],
          answers: [{ id: 'a1', items: [{ id: 'shared', kind: 'text' }] }],
        },
      ]),
    ).toThrow(/Duplicate element id "shared"/);

    expect(() =>
      layout([
        { id: 'f1', items: [], answers: [{ id: 'a1' }] },
        { id: 'f2', items: [], answers: [{ id: 'a1' }] },
      ]),
    ).toThrow(/Duplicate element id "a1"/);
  });

  it('handles NaN, Infinity, -Infinity, negative, zero, and huge sizes safely', () => {
    const res = layout(
      [
        {
          id: 'f1',
          items: [
            { id: 'nan', kind: 'text' },
            { id: 'inf', kind: 'text' },
            { id: 'ninf', kind: 'text' },
            { id: 'neg', kind: 'text' },
            { id: 'zero', kind: 'text' },
            { id: 'max', kind: 'image' },
          ],
        },
      ],
      {
        viewportWidth: 1280,
        measure: mapMeasure({
          nan: { w: Number.NaN, h: Number.NaN },
          inf: { w: Number.POSITIVE_INFINITY, h: 40 },
          ninf: { w: 120, h: Number.NEGATIVE_INFINITY },
          neg: { w: -50, h: -20 },
          zero: { w: 0, h: 0 },
          max: { w: Number.MAX_VALUE, h: Number.MAX_VALUE },
        }),
      },
    );

    const f1 = res.frames.f1!;
    expect(Number.isFinite(res.totalWidth)).toBe(true);
    expect(Number.isFinite(res.totalHeight)).toBe(true);
    expect(res.items.nan).toMatchObject({ w: 0, h: 0 });
    expect(res.items.inf).toMatchObject({ w: 0, h: 40 });
    expect(res.items.ninf).toMatchObject({ w: 120, h: 0 });
    expect(res.items.neg).toMatchObject({ w: 0, h: 0 });
    expect(res.items.zero).toMatchObject({ w: 0, h: 0 });
    const contentW = f1.w - 2 * DEFAULT_LAYOUT_OPTIONS.padding;
    expect(res.items.max).toMatchObject({ w: contentW, h: contentW });
    for (const r of Object.values(res.rects)) {
      expect(Number.isFinite(r.x)).toBe(true);
      expect(Number.isFinite(r.y)).toBe(true);
      expect(Number.isFinite(r.w)).toBe(true);
      expect(Number.isFinite(r.h)).toBe(true);
      expect(r.w).toBeGreaterThanOrEqual(0);
      expect(r.h).toBeGreaterThanOrEqual(0);
    }
    for (const id of ['nan', 'inf', 'ninf', 'neg', 'zero', 'max']) {
      expect(contains(f1, res.items[id]!)).toBe(true);
    }
  });
});

describe('relayout', () => {
  it('shifts only following rows when an element resizes and keeps earlier refs untouched', () => {
    const baseMeasure = mapMeasure(sampleSizes);
    const prev = layout(sampleFrames(), { viewportWidth: 1280, measure: baseMeasure });
    const next = relayout(prev, {
      kind: 'resize',
      id: 'c1',
      size: { w: 400, h: 600 },
    });

    // Frame 1 (before f2) is completely unchanged by reference.
    expect(next.frames.f1).toBe(prev.frames.f1);
    expect(next.frames.a1).toBe(prev.frames.a1);
    expect(next.items.t1).toBe(prev.items.t1);
    expect(next.items.m1).toBe(prev.items.m1);

    // Frame 2 grows in place; frame 3 shifts down by exact deltaY.
    const deltaY = next.frames.f2!.h - prev.frames.f2!.h;
    expect(deltaY).toBe(340);
    expect(next.frames.f2!.y).toBe(prev.frames.f2!.y);
    expect(next.frames.f3!.y).toBe(prev.frames.f3!.y + deltaY);
    expect(next.totalHeight).toBe(prev.totalHeight + deltaY);
    expect(next.scrollTarget).toEqual(next.frames.f3);

    // Matches a full recomputation with the overridden size.
    const fresh = layout(sampleFrames(), {
      viewportWidth: 1280,
      measure: mapMeasure({ ...sampleSizes, c1: { w: 400, h: 600 } }),
    });
    expect(next.rects).toEqual(fresh.rects);
    expect(next.totalHeight).toBe(fresh.totalHeight);
  });

  it('appends a new frame and updates scrollTarget without moving existing frames', () => {
    const prev = layout(sampleFrames(), { measure: mapMeasure(sampleSizes) });
    const next = relayout(prev, {
      kind: 'add-frame',
      frame: { id: 'f4', items: [{ id: 'n1', kind: 'text', size: { w: 250, h: 40 } }] },
    });

    expect(next.frames.f1).toBe(prev.frames.f1);
    expect(next.frames.f2).toBe(prev.frames.f2);
    expect(next.frames.f3).toBe(prev.frames.f3);
    expect(next.frames.f4!.y).toBe(
      prev.frames.f3!.y + prev.frames.f3!.h + DEFAULT_LAYOUT_OPTIONS.frameGap,
    );
    expect(next.scrollTargetId).toBe('f4');
    expect(next.scrollTarget).toEqual(next.frames.f4);
  });

  it('throws on duplicate ids in add-frame, add-item, add-answer and no-ops on unknown targets', () => {
    const prev = layout(sampleFrames(), { measure: mapMeasure(sampleSizes) });
    expect(() => relayout(prev, { kind: 'add-frame', frame: { id: 'f1', items: [] } })).toThrow(
      /Duplicate element id "f1"/,
    );
    expect(() =>
      relayout(prev, {
        kind: 'add-frame',
        frame: { id: 'f4', items: [{ id: 't1', kind: 'text' }] },
      }),
    ).toThrow(/Duplicate element id "t1"/);
    expect(() =>
      relayout(prev, {
        kind: 'add-frame',
        frame: {
          id: 'f4',
          items: [
            { id: 'dup', kind: 'text' },
            { id: 'dup', kind: 'text' },
          ],
        },
      }),
    ).toThrow(/Duplicate element id "dup"/);
    expect(() =>
      relayout(prev, {
        kind: 'add-item',
        frameId: 'f1',
        item: { id: 't1', kind: 'text' },
      }),
    ).toThrow(/Duplicate element id "t1"/);
    expect(() =>
      relayout(prev, {
        kind: 'add-answer',
        frameId: 'f1',
        answer: { id: 'a1' },
      }),
    ).toThrow(/Duplicate element id "a1"/);
    expect(() =>
      relayout(prev, {
        kind: 'add-answer',
        frameId: 'f1',
        answer: { id: 'a2', items: [{ id: 't2', kind: 'text' }] },
      }),
    ).toThrow(/Duplicate element id "t2"/);
    expect(relayout(prev, { kind: 'resize', id: 'missing', size: { w: 10, h: 10 } })).toBe(prev);
    expect(relayout(prev, { kind: 'remove-item', id: 'missing' })).toBe(prev);
  });

  it('handles add-item, add-answer, remove-item, and set-viewport', () => {
    const prev = layout(sampleFrames(), {
      viewportWidth: 1280,
      measure: mapMeasure(sampleSizes),
    });

    const withItem = relayout(prev, {
      kind: 'add-item',
      frameId: 'f2',
      item: { id: 'extra', kind: 'text', size: { w: 200, h: 100 } },
    });
    expect(withItem.items.extra).toBeDefined();
    expect(withItem.frames.f3!.y).toBeGreaterThan(prev.frames.f3!.y);

    const withAnswer = relayout(withItem, {
      kind: 'add-answer',
      frameId: 'f2',
      answer: { id: 'a2' },
    });
    expect(withAnswer.frames.a2).toBeDefined();
    expect(withAnswer.scrollTargetId).toBe('a2');

    const narrowed = relayout(withAnswer, { kind: 'set-viewport', viewportWidth: 500 });
    expect(narrowed.answerPlacements.a1).toBe('below');
    expect(narrowed.answerPlacements.a2).toBe('below');

    const removed = relayout(narrowed, { kind: 'remove-item', id: 'a2' });
    expect(removed.frames.a2).toBeUndefined();
    expect(removed.rects.a2).toBeUndefined();
    expect(removed.scrollTargetId).toBe('f2');
  });
});

describe('groupBoardElements and layoutFromBoardElements', () => {
  it('groups contract BoardElements by parentId and skips annotations', () => {
    const elements: BoardElement[] = [
      { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'Step 1' } },
      { id: 't1', author: 'tutor', parentId: 'f1', primitive: { text: 'Y = C + I + G' } },
      { id: 'ann1', author: 'tutor', parentId: 'f1', primitive: { annotate: 't1', kind: 'arrow' } },
      {
        id: 'a1',
        author: 'tutor',
        parentId: 'f1',
        primitive: { answer: 'mt-1', check: 'freehand' },
      },
      { id: 'f2', author: 'tutor', parentId: null, primitive: { frame: 'Step 2' } },
    ];

    const grouped = groupBoardElements(elements);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]!.items.map((i) => i.id)).toEqual(['t1']);
    expect(grouped[0]!.answers?.map((a) => a.id)).toEqual(['a1']);
    expect(grouped[1]!.items).toEqual([]);

    const res = layoutFromBoardElements(elements, {
      viewportWidth: 1280,
      measure: mapMeasure({ t1: { w: 240, h: 40 } }),
    });
    expect(res.frames.a1!.x).toBeGreaterThan(res.frames.f1!.x + res.frames.f1!.w);
    expect(res.frames.a1!.y).toBe(res.frames.f1!.y);
    expect(res.rects.ann1).toBeUndefined();
    expect(res.scrollTargetId).toBe('f2');
  });

  it('attaches elements whose parent is an answer frame instead of dropping them', () => {
    const elements: BoardElement[] = [
      { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'Step 1' } },
      // Deliberately placed before its parent answer frame to verify order independence.
      { id: 'ans-before', author: 'tutor', parentId: 'a1', primitive: { text: 'Hint' } },
      {
        id: 'a1',
        author: 'tutor',
        parentId: 'f1',
        primitive: { answer: 'mt-1', check: 'freehand' },
      },
      { id: 'ans-after', author: 'tutor', parentId: 'a1', primitive: { text: 'Note' } },
      {
        id: 'ans-ann',
        author: 'tutor',
        parentId: 'a1',
        primitive: { annotate: 'a1', kind: 'arrow' },
      },
    ];

    const grouped = groupBoardElements(elements);
    expect(grouped[0]!.answers).toHaveLength(1);
    expect(grouped[0]!.answers![0]!.items?.map((i) => i.id)).toEqual(['ans-before', 'ans-after']);

    const res = layoutFromBoardElements(elements, {
      viewportWidth: 1280,
      measure: mapMeasure({
        'ans-before': { w: 200, h: 40 },
        'ans-after': { w: 220, h: 50 },
      }),
    });
    const a1 = res.frames.a1!;
    expect(res.items['ans-before']).toBeDefined();
    expect(res.items['ans-after']).toBeDefined();
    expect(res.rects['ans-ann']).toBeUndefined();
    expect(contains(a1, res.items['ans-before']!)).toBe(true);
    expect(contains(a1, res.items['ans-after']!)).toBe(true);
    expect(overlaps(res.items['ans-before']!, res.items['ans-after']!)).toBe(false);
  });

  it('throws on duplicate element ids inside layoutFromBoardElements', () => {
    const elements: BoardElement[] = [
      { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'First' } },
      { id: 'f1', author: 'tutor', parentId: null, primitive: { frame: 'Second' } },
    ];
    expect(() => layoutFromBoardElements(elements)).toThrow(/Duplicate element id "f1"/);
  });
});

describe('space below an answer (BOARD-29)', () => {
  const frame = (id: string, spaceBelow?: number): LayoutFrameInput => ({
    id,
    items: [],
    answers: [
      { id: `${id}-a`, spaceBelow },
      { id: `${id}-b`, spaceBelow },
    ],
  });

  it.each([1280, 500])('keeps it under every answer, side by side or below (%s px)', (width) => {
    const { frames } = layout([frame('f', 200), frame('g')], { viewportWidth: width });
    const bottom = (id: string) => frames[id]!.y + frames[id]!.h;
    expect(frames['f-b']!.y - bottom('f-a')).toBe(200);
    expect(frames.g!.y - bottom('f-b')).toBe(200);
  });

  it('less than the usual gap changes nothing', () => {
    const plain = layout([frame('f'), frame('g')]).frames;
    expect(layout([frame('f', 20), frame('g', 20)]).frames).toEqual(plain);
  });

  it('a frame added later lands where a full layout puts it', () => {
    const step = relayout(layout([frame('f', 300)]), { kind: 'add-frame', frame: frame('g') });
    expect(step.frames).toEqual(layout([frame('f', 300), frame('g')]).frames);
  });
});
