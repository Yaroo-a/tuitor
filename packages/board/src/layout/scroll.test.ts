import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT_OPTIONS } from './defaults';
import { layout } from './engine';
import {
  DEFAULT_SCROLL_MARGIN_PX,
  computeScrollToShow,
  isUnderInset,
  resolveLayoutWidth,
  type ScrollViewport,
} from './scroll';

const vp = (over: Partial<ScrollViewport> = {}): ScrollViewport => ({
  scrollX: 0,
  scrollY: 0,
  zoom: 1,
  width: 530,
  height: 600,
  ...over,
});

describe('resolveLayoutWidth (BOARD-14)', () => {
  it('falls back to default 1280 for missing, zero, negative, or non-finite width/zoom', () => {
    const fallback = DEFAULT_LAYOUT_OPTIONS.viewportWidth;
    expect(fallback).toBe(1280);
    expect(resolveLayoutWidth(undefined, 1)).toBe(fallback);
    expect(resolveLayoutWidth(0, 1)).toBe(fallback);
    expect(resolveLayoutWidth(-500, 1)).toBe(fallback);
    expect(resolveLayoutWidth(Number.NaN, 1)).toBe(fallback);
    expect(resolveLayoutWidth(Number.POSITIVE_INFINITY, 1)).toBe(fallback);
    expect(resolveLayoutWidth(530, undefined)).toBe(fallback);
    expect(resolveLayoutWidth(530, 0)).toBe(fallback);
    expect(resolveLayoutWidth(530, -2)).toBe(fallback);
    expect(resolveLayoutWidth(530, Number.NaN)).toBe(fallback);
  });

  it('caps wide boards at 1280 so side-by-side layout stays unchanged', () => {
    expect(resolveLayoutWidth(2400, 1, 40)).toBe(1280);
    expect(resolveLayoutWidth(1920, 1, 40)).toBe(1280);

    const w1280 = resolveLayoutWidth(1280, 1, 40);
    const input = [{ id: 'f1', items: [], answers: [{ id: 'a1' }] }];
    const atMeasured = layout(input, { origin: { x: 40, y: 40 }, viewportWidth: w1280 });
    const atDefault = layout(input, {
      origin: { x: 40, y: 40 },
      viewportWidth: DEFAULT_LAYOUT_OPTIONS.viewportWidth,
    });
    expect(atMeasured.frames).toEqual(atDefault.frames);
    expect(atMeasured.answerPlacements).toEqual({ a1: 'side' });
  });

  it('computes usable scene width for narrow boards and respects minFrameWidth lower bound', () => {
    expect(resolveLayoutWidth(530, 1, 40)).toBe(450);
    expect(resolveLayoutWidth(300, 1, 40)).toBe(DEFAULT_LAYOUT_OPTIONS.minFrameWidth);
    expect(resolveLayoutWidth(100, 1, 40)).toBe(DEFAULT_LAYOUT_OPTIONS.minFrameWidth);

    const input = [{ id: 'f1', items: [], answers: [{ id: 'a1' }] }];
    const narrow = layout(input, {
      origin: { x: 40, y: 40 },
      viewportWidth: resolveLayoutWidth(530, 1, 40),
    });
    expect(narrow.answerPlacements.a1).toBe('below');
    expect(narrow.frames.f1!.x + narrow.frames.f1!.w).toBeLessThanOrEqual(530);
    expect(narrow.frames.a1!.x + narrow.frames.a1!.w).toBeLessThanOrEqual(530);
  });

  it('divides container width by zoom before reserving margins', () => {
    expect(resolveLayoutWidth(1060, 2, 40)).toBe(450);
    expect(resolveLayoutWidth(530, 0.5, 40)).toBe(980);
  });
});

describe('computeScrollToShow (BOARD-14)', () => {
  it('returns null when the target is already fully visible (even close to an edge)', () => {
    expect(computeScrollToShow(vp(), { primary: { x: 40, y: 40, w: 450, h: 320 } })).toBeNull();
    expect(computeScrollToShow(vp(), { primary: { x: 4, y: 4, w: 522, h: 592 } })).toBeNull();
  });

  it('returns null for invalid viewports or degenerate rects', () => {
    const valid = { primary: { x: 40, y: 700, w: 400, h: 300 } };
    expect(computeScrollToShow(vp({ width: 0 }), valid)).toBeNull();
    expect(computeScrollToShow(vp({ height: -10 }), valid)).toBeNull();
    expect(computeScrollToShow(vp({ zoom: 0 }), valid)).toBeNull();
    expect(computeScrollToShow(vp({ scrollY: Number.NaN }), valid)).toBeNull();
    expect(computeScrollToShow(vp(), { primary: { x: 0, y: 0, w: 0, h: 100 } })).toBeNull();
    expect(
      computeScrollToShow(vp(), { primary: { x: Number.NaN, y: 0, w: 100, h: 100 } }),
    ).toBeNull();
  });

  it('shifts minimally when the target is partly visible on bottom, right, top, or left', () => {
    // Bottom overflow: y 384..704 in 600 px viewport → bottom at 600 - 24 = 576.
    const bottom = computeScrollToShow(vp(), { primary: { x: 40, y: 384, w: 450, h: 320 } });
    expect(bottom).toEqual({ scrollX: 0, scrollY: 600 - DEFAULT_SCROLL_MARGIN_PX - 704 });

    // Right overflow: x 300..650 in 530 px viewport → right at 530 - 24 = 506.
    const right = computeScrollToShow(vp(), { primary: { x: 300, y: 40, w: 350, h: 200 } });
    expect(right).toEqual({ scrollX: 530 - DEFAULT_SCROLL_MARGIN_PX - 650, scrollY: 0 });

    // Top overflow while scrolled down (scrollY = -200 → visible y 200..800).
    const top = computeScrollToShow(vp({ scrollY: -200 }), {
      primary: { x: 40, y: 120, w: 400, h: 200 },
    });
    expect(top).toEqual({ scrollX: 0, scrollY: DEFAULT_SCROLL_MARGIN_PX - 120 });

    // Left overflow while scrolled right (scrollX = -300 → visible x 300..830).
    const left = computeScrollToShow(vp({ scrollX: -300 }), {
      primary: { x: 180, y: 240, w: 200, h: 150 },
    });
    expect(left).toEqual({ scrollX: DEFAULT_SCROLL_MARGIN_PX - 180, scrollY: 0 });
  });

  it('aligns top-left with margin when the target is larger than the viewport', () => {
    const res = computeScrollToShow(vp({ width: 530, height: 600 }), {
      primary: { x: 100, y: 200, w: 800, h: 900 },
    });
    expect(res).toEqual({
      scrollX: DEFAULT_SCROLL_MARGIN_PX - 100,
      scrollY: DEFAULT_SCROLL_MARGIN_PX - 200,
    });
  });

  it('centers tightly fitting targets so both edges stay inside the viewport', () => {
    const res = computeScrollToShow(vp({ width: 530, height: 600 }), {
      primary: { x: 40, y: 40, w: 500, h: 200 },
    });
    // 500 fits in 530 with 15 px pad on each side: left at 15 → scrollX = 15 - 40 = -25.
    expect(res).toEqual({ scrollX: -25, scrollY: 0 });
  });

  it('handles exact-fit targets without clipping by the margin', () => {
    const res = computeScrollToShow(vp({ width: 530, height: 600 }), {
      primary: { x: 40, y: 10, w: 450, h: 600 },
    });
    expect(res).toEqual({ scrollX: 0, scrollY: -10 });
  });

  it('converts scene units and margin correctly when zoom != 1', () => {
    // At zoom = 2, viewport 1000×800 covers 500×400 scene units; 24 CSS px margin = 12 scene px.
    const zoomedIn = computeScrollToShow(
      { scrollX: 0, scrollY: 0, zoom: 2, width: 1000, height: 800 },
      { primary: { x: 400, y: 300, w: 200, h: 150 } },
    );
    expect(zoomedIn).toEqual({
      scrollX: 500 - 12 - 600,
      scrollY: 400 - 12 - 450,
    });

    // At zoom = 0.5, viewport 530×600 covers 1060×1200 scene units → frame fits already.
    const zoomedOut = computeScrollToShow(
      { scrollX: 0, scrollY: 0, zoom: 0.5, width: 530, height: 600 },
      { primary: { x: 40, y: 40, w: 560, h: 700 } },
    );
    expect(zoomedOut).toBeNull();
  });

  it('shows both tutor and answer frames when they fit together, otherwise only the answer frame', () => {
    const tutor = { x: 40, y: 40, w: 450, h: 320 };
    const answer = { x: 40, y: 384, w: 450, h: 320 };

    // Viewport height 720 fits union (664 px): scrolled down to y=100..820 → pulls top back to show both.
    const bothFit = computeScrollToShow(vp({ width: 530, height: 720, scrollY: -100 }), {
      primary: answer,
      context: tutor,
    });
    expect(bothFit).toEqual({ scrollX: 0, scrollY: DEFAULT_SCROLL_MARGIN_PX - 40 });

    // Viewport height 600 cannot fit union (664 px) → scrolls to show the answer frame only.
    const onlyAnswer = computeScrollToShow(vp({ width: 530, height: 600, scrollY: 0 }), {
      primary: answer,
      context: tutor,
    });
    expect(onlyAnswer).toEqual({ scrollX: 0, scrollY: 600 - DEFAULT_SCROLL_MARGIN_PX - 704 });

    // Already showing both → null (no move).
    expect(
      computeScrollToShow(vp({ width: 530, height: 750, scrollY: 0 }), {
        primary: answer,
        context: tutor,
      }),
    ).toBeNull();
  });
});

describe('properties panel inset (BOARD-14)', () => {
  const frame = { x: 40, y: 40, w: 460, h: 200 };
  const board = { scrollX: 0, scrollY: 0, zoom: 1, width: 900, height: 600, insets: { left: 216 } };

  it('subtracts the inset from the layout width below 1280 only', () => {
    expect(resolveLayoutWidth(900, 1, 40, 216)).toBe(604);
    expect(resolveLayoutWidth(540, 1, 40, 216)).toBe(DEFAULT_LAYOUT_OPTIONS.minFrameWidth);
    expect(resolveLayoutWidth(1280, 1, 40, 216)).toBe(resolveLayoutWidth(1280, 1, 40));
    expect(resolveLayoutWidth(1600, 1, 40, 216)).toBe(1280);
    for (const bad of [0, -5, Number.NaN, 900]) {
      expect(resolveLayoutWidth(900, 1, 40, bad)).toBe(820);
    }
  });

  it('treats the covered area as not visible, in screen px at any zoom', () => {
    expect(computeScrollToShow(board, { primary: frame })).toEqual({ scrollX: 200, scrollY: 0 });
    expect(computeScrollToShow({ ...board, zoom: 2, width: 1400 }, { primary: frame })).toEqual({
      scrollX: (216 + DEFAULT_SCROLL_MARGIN_PX) / 2 - 40,
      scrollY: 0,
    });
    expect(computeScrollToShow({ ...board, scrollX: 200 }, { primary: frame })).toBeNull();
  });

  it('puts the left edge of a frame wider than the free area right after the margin', () => {
    const next = computeScrollToShow({ ...board, width: 530 }, { primary: frame })!;
    expect(frame.x + next.scrollX).toBe(216 + DEFAULT_SCROLL_MARGIN_PX);
  });

  it('keeps the target inside all four insets', () => {
    const view = {
      ...board,
      insets: { left: 100, top: 60, right: 80, bottom: 50 },
    };
    const margin = DEFAULT_SCROLL_MARGIN_PX;
    // Under the left and top bars.
    expect(computeScrollToShow(view, { primary: { x: 0, y: 0, w: 300, h: 200 } })).toEqual({
      scrollX: 100 + margin,
      scrollY: 60 + margin,
    });
    // Under the right and bottom bars.
    expect(computeScrollToShow(view, { primary: { x: 600, y: 400, w: 300, h: 200 } })).toEqual({
      scrollX: 900 - 80 - margin - 900,
      scrollY: 600 - 50 - margin - 600,
    });
  });

  it('gives the answer frame the bottom of the free area when the condition does not fit too', () => {
    const view = { ...board, height: 540, insets: { top: 60, bottom: 50 } };
    const context = { x: 40, y: 40, w: 460, h: 236 };
    const primary = { x: 40, y: 348, w: 460, h: 320 };
    const bottomPad = 8;
    const next = computeScrollToShow(view, { primary, context, answer: true })!;
    expect(primary.y + primary.h + next.scrollY).toBe(540 - 50 - bottomPad);
    // Already visible answer: still moved down, so more of the condition shows.
    const seen = { ...view, scrollY: -250 };
    expect(computeScrollToShow(seen, { primary, context, answer: true })!.scrollY).toBe(
      next.scrollY,
    );
    // Taller than the free area: the bottom («Перевір») wins, the top is cut.
    const tall = computeScrollToShow({ ...view, height: 340 }, { primary, answer: true })!;
    expect(primary.y + primary.h + tall.scrollY).toBe(340 - 50);
    // A tall condition on its own still aligns by its top.
    const condition = computeScrollToShow({ ...view, height: 300 }, { primary })!;
    expect(primary.y + condition.scrollY).toBe(60 + DEFAULT_SCROLL_MARGIN_PX);
  });

  it('brings out a condition beside the answer only as far as the answer allows', () => {
    const view = { ...board, width: 1000, insets: { left: 216 } };
    const context = { x: 40, y: 40, w: 560, h: 300 };
    const primary = { x: 648, y: 40, w: 300, h: 300 };
    const next = computeScrollToShow(view, { primary, context, answer: true })!;
    expect(primary.x + primary.w + next.scrollX).toBe(1000);
    expect(context.x + next.scrollX).toBe(92);
  });

  it('tells whether a panel lies over a rect that is on screen', () => {
    expect(isUnderInset(board, frame, ['left'])).toBe(true);
    expect(isUnderInset(board, frame, ['top'])).toBe(false);
    expect(isUnderInset({ ...board, scrollX: 200 }, frame, ['left'])).toBe(false);
    expect(isUnderInset({ ...board, scrollY: -900 }, frame, ['left'])).toBe(false);
    expect(isUnderInset({ ...board, insets: { bottom: 400 } }, frame, ['bottom'])).toBe(true);
  });
});
