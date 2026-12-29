import { describe, expect, it } from 'vitest';
import type { PrimitiveKind } from '@tutor/contracts';
import {
  contains,
  layout,
  overlaps,
  relayout,
  type LayoutAnswerFrameInput,
  type LayoutElement,
  type LayoutFrameInput,
  type LayoutOptions,
  type Rect,
  type Size,
} from './index';

/** Small deterministic seeded PRNG (Mulberry32) — zero external dependencies. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pickSize(rng: () => number): Size {
  const mode = rng();
  if (mode < 0.08) return { w: 0, h: 0 };
  if (mode < 0.13) return { w: randInt(rng, 1, 500), h: 0 };
  if (mode < 0.18) return { w: 0, h: randInt(rng, 1, 300) };
  if (mode < 0.24) {
    // Negative dimensions must sanitize cleanly to 0.
    const kind = randInt(rng, 0, 2);
    if (kind === 0) return { w: -randInt(rng, 1, 500), h: randInt(rng, 1, 300) };
    if (kind === 1) return { w: randInt(rng, 1, 500), h: -randInt(rng, 1, 300) };
    return { w: -randInt(rng, 1, 1000), h: -randInt(rng, 1, 1000) };
  }
  if (mode < 0.3) {
    // NaN dimensions must sanitize cleanly to 0.
    const kind = randInt(rng, 0, 2);
    if (kind === 0) return { w: Number.NaN, h: randInt(rng, 1, 300) };
    if (kind === 1) return { w: randInt(rng, 1, 500), h: Number.NaN };
    return { w: Number.NaN, h: Number.NaN };
  }
  if (mode < 0.36) {
    // Infinite dimensions must sanitize cleanly to 0.
    const kind = randInt(rng, 0, 3);
    if (kind === 0) return { w: Number.POSITIVE_INFINITY, h: randInt(rng, 1, 300) };
    if (kind === 1) return { w: randInt(rng, 1, 500), h: Number.POSITIVE_INFINITY };
    if (kind === 2) return { w: Number.NEGATIVE_INFINITY, h: randInt(rng, 1, 300) };
    return { w: Number.POSITIVE_INFINITY, h: Number.NEGATIVE_INFINITY };
  }
  if (mode < 0.44) {
    // Huge elements that must scale down horizontally or expand frame height cleanly
    // while remaining well inside IEEE-754 exact integer range.
    return rng() < 0.5
      ? { w: randInt(rng, 2000, 100_000), h: randInt(rng, 500, 20_000) }
      : { w: randInt(rng, 1_000_000, 1_000_000_000), h: randInt(rng, 100_000, 10_000_000) };
  }
  return { w: randInt(rng, 10, 1200), h: randInt(rng, 10, 800) };
}

/** Item sizes also include extreme `Number.MAX_VALUE` / `1e308` cases scaled by `fitToContentWidth`. */
function pickItemSize(rng: () => number): Size {
  if (rng() < 0.05) {
    const kind = randInt(rng, 0, 2);
    if (kind === 0) return { w: Number.MAX_VALUE, h: Number.MAX_VALUE };
    if (kind === 1) return { w: 1e308, h: 1e307 };
    return { w: 1e308, h: 1 };
  }
  return pickSize(rng);
}

const ITEM_KINDS: readonly PrimitiveKind[] = [
  'text',
  'curve',
  'series',
  'slide',
  'image',
  'diagram',
];

function generateScenario(rng: () => number, caseIndex: number) {
  const frameCount = caseIndex % 25 === 0 ? 0 : randInt(rng, 1, 12);
  const sizes: Record<string, Size> = {};
  const frames: LayoutFrameInput[] = [];

  for (let fi = 0; fi < frameCount; fi++) {
    const itemCount = randInt(rng, 0, 8);
    const items: LayoutElement[] = [];
    for (let ii = 0; ii < itemCount; ii++) {
      const id = `f${fi}_i${ii}`;
      const kind = ITEM_KINDS[randInt(rng, 0, ITEM_KINDS.length - 1)]!;
      sizes[id] = pickItemSize(rng);
      items.push({ id, kind });
    }

    const answerCount = rng() < 0.55 ? randInt(rng, 1, 3) : 0;
    const answers: LayoutAnswerFrameInput[] = [];
    for (let ai = 0; ai < answerCount; ai++) {
      const ansId = `f${fi}_a${ai}`;
      sizes[ansId] = rng() < 0.3 ? pickSize(rng) : { w: 0, h: 0 };
      const ansItemCount = rng() < 0.2 ? randInt(rng, 1, 3) : 0;
      const ansItems: LayoutElement[] = [];
      for (let bi = 0; bi < ansItemCount; bi++) {
        const itemId = `${ansId}_c${bi}`;
        sizes[itemId] = pickItemSize(rng);
        ansItems.push({ id: itemId, kind: 'text' });
      }
      answers.push({ id: ansId, items: ansItems });
    }

    frames.push({ id: `f${fi}`, items, answers });
  }

  const minFrameWidth = randInt(rng, 100, 400);
  const maxFrameWidth = minFrameWidth + randInt(rng, 0, 400);
  const minAnswerWidth = randInt(rng, 100, 320);
  const answerWidth = minAnswerWidth + randInt(rng, 0, 320);
  const options: LayoutOptions = {
    viewportWidth: randInt(rng, 120, 1800),
    origin: { x: randInt(rng, 0, 80), y: randInt(rng, 0, 80) },
    padding: randInt(rng, 0, 40),
    titleGap: randInt(rng, 0, 20),
    childGap: randInt(rng, 0, 32),
    frameGap: randInt(rng, 0, 100),
    answerGapX: randInt(rng, 0, 64),
    answerGapY: randInt(rng, 0, 48),
    minFrameWidth,
    maxFrameWidth,
    minFrameHeight: randInt(rng, 0, 400),
    answerWidth,
    minAnswerWidth,
    minAnswerHeight: randInt(rng, 0, 400),
    measure: (el) => sizes[el.id] ?? { w: 0, h: 0 },
  };

  return { frames, options, sizes };
}

/**
 * The matchers of `expect` for tens of thousands of checks: vitest is asked only when one fails.
 * Building an assertion each time made this test time out on a busy machine.
 */
const check = <T>(actual: T) => ({
  toBe: (e: T) => void (Object.is(actual, e) || expect(actual).toBe(e)),
  toBeGreaterThanOrEqual: (e: number) =>
    void (Number(actual) >= e || expect(actual).toBeGreaterThanOrEqual(e)),
  toBeLessThanOrEqual: (e: number) =>
    void (Number(actual) <= e || expect(actual).toBeLessThanOrEqual(e)),
});

function assertInvariants(frames: readonly LayoutFrameInput[], res: ReturnType<typeof layout>) {
  const opts = res.options;

  // 1. No overlaps between any two top-level sibling rects (tutor frames + answer frames),
  // and every generated rect/total stays finite and non-negative.
  check(Number.isFinite(res.totalWidth)).toBe(true);
  check(Number.isFinite(res.totalHeight)).toBe(true);
  const topRects: [string, Rect][] = Object.entries(res.frames);
  for (let i = 0; i < topRects.length; i++) {
    const [, a] = topRects[i]!;
    check(Number.isFinite(a.x)).toBe(true);
    check(Number.isFinite(a.y)).toBe(true);
    check(Number.isFinite(a.w)).toBe(true);
    check(Number.isFinite(a.h)).toBe(true);
    check(a.w).toBeGreaterThanOrEqual(0);
    check(a.h).toBeGreaterThanOrEqual(0);
    for (let j = i + 1; j < topRects.length; j++) {
      const [, b] = topRects[j]!;
      check(overlaps(a, b)).toBe(false);
    }
  }
  for (const r of Object.values(res.items)) {
    check(Number.isFinite(r.x)).toBe(true);
    check(Number.isFinite(r.y)).toBe(true);
    check(Number.isFinite(r.w)).toBe(true);
    check(Number.isFinite(r.h)).toBe(true);
    check(r.w).toBeGreaterThanOrEqual(0);
    check(r.h).toBeGreaterThanOrEqual(0);
  }

  // 2. Top-to-bottom frame order, horizontal bounds, containment, and child non-overlap.
  let prevRowBottom: number | null = null;
  for (const frame of frames) {
    const fRect = res.frames[frame.id]!;
    check(fRect.x).toBe(opts.origin.x);
    check(fRect.w).toBeGreaterThanOrEqual(opts.minFrameWidth);
    check(fRect.w).toBeLessThanOrEqual(opts.maxFrameWidth);
    if (opts.viewportWidth >= opts.minFrameWidth) {
      check(fRect.x + fRect.w).toBeLessThanOrEqual(opts.origin.x + opts.viewportWidth);
    }
    if (prevRowBottom !== null) {
      check(fRect.y).toBeGreaterThanOrEqual(prevRowBottom + opts.frameGap);
    }

    // Tutor frame children: strictly inside with padding, ordered top-to-bottom, no overlaps.
    const effPadX = Math.min(opts.padding, Math.floor(fRect.w / 2));
    const paddedInner: Rect = {
      x: fRect.x + effPadX,
      y: fRect.y + opts.padding + opts.titleGap,
      w: fRect.w - 2 * effPadX,
      h: Math.max(0, fRect.h - (opts.padding + opts.titleGap + opts.padding)),
    };
    let prevChildBottom: number | null = null;
    for (const item of frame.items) {
      const iRect = res.items[item.id]!;
      check(contains(fRect, iRect)).toBe(true);
      check(contains(paddedInner, iRect)).toBe(true);
      if (prevChildBottom !== null) {
        check(iRect.y).toBeGreaterThanOrEqual(prevChildBottom + opts.childGap);
      }
      prevChildBottom = iRect.y + iRect.h;
    }

    // Answer frames: placed side or below consistently, no overlap with parent, children contained.
    let rowBottom = fRect.y + fRect.h;
    const answers = frame.answers ?? [];
    let prevAnsBottom: number | null = null;
    for (const ans of answers) {
      const aRect = res.frames[ans.id]!;
      const placement = res.answerPlacements[ans.id];
      expect(placement).toBeDefined();
      if (placement === 'side') {
        check(aRect.x).toBeGreaterThanOrEqual(fRect.x + fRect.w + opts.answerGapX);
        check(aRect.y).toBeGreaterThanOrEqual(fRect.y);
        check(aRect.x + aRect.w).toBeLessThanOrEqual(opts.origin.x + opts.viewportWidth);
      } else {
        check(aRect.x).toBe(fRect.x);
        check(aRect.y).toBeGreaterThanOrEqual(fRect.y + fRect.h + opts.answerGapY);
        if (opts.viewportWidth >= opts.minFrameWidth) {
          check(aRect.x + aRect.w).toBeLessThanOrEqual(opts.origin.x + opts.viewportWidth);
        }
      }
      if (prevAnsBottom !== null) {
        check(aRect.y).toBeGreaterThanOrEqual(prevAnsBottom + opts.answerGapY);
      }
      prevAnsBottom = aRect.y + aRect.h;
      rowBottom = Math.max(rowBottom, aRect.y + aRect.h);

      let prevAnsChildBottom: number | null = null;
      for (const item of ans.items ?? []) {
        const iRect = res.items[item.id]!;
        check(contains(aRect, iRect)).toBe(true);
        if (prevAnsChildBottom !== null) {
          check(iRect.y).toBeGreaterThanOrEqual(prevAnsChildBottom + opts.childGap);
        }
        prevAnsChildBottom = iRect.y + iRect.h;
      }
    }
    prevRowBottom = rowBottom;
  }

  // 3. Bounding totals and scrollTarget consistency.
  if (frames.length === 0) {
    check(res.totalHeight).toBe(0);
    check(res.totalWidth).toBe(0);
    expect(res.scrollTarget).toBeNull();
  } else {
    const maxRight = Math.max(...topRects.map(([, r]) => r.x + r.w));
    const maxBottom = Math.max(...topRects.map(([, r]) => r.y + r.h));
    check(res.totalWidth).toBe(maxRight - opts.origin.x);
    check(res.totalHeight).toBe(maxBottom - opts.origin.y);
    expect(res.scrollTarget).toEqual(res.frames[frames[frames.length - 1]!.id]!);
  }
}

describe('layout property tests (seeded PRNG)', () => {
  it('maintains all invariants and determinism across 600 random inputs', () => {
    const rng = createRng(0x5eed2026);
    for (let i = 0; i < 600; i++) {
      const { frames, options } = generateScenario(rng, i);
      const snapshot = JSON.stringify(frames);

      const first = layout(frames, options);
      const second = layout(frames, options);

      // Determinism & input immutability.
      expect(second.rects).toEqual(first.rects);
      expect(second.totalHeight).toBe(first.totalHeight);
      expect(second.totalWidth).toBe(first.totalWidth);
      expect(second.scrollTarget).toEqual(first.scrollTarget);
      expect(JSON.stringify(frames)).toBe(snapshot);

      assertInvariants(frames, first);
    }
  }, 30_000);

  it('keeps relayout(resize) identical to full recomputation across 200 random edits', () => {
    const rng = createRng(0xbeef1234);
    for (let i = 0; i < 200; i++) {
      const { frames, options, sizes } = generateScenario(rng, i + 1);
      const candidateIds: { id: string; frameIndex: number; isAnswerFrame: boolean }[] = [];
      for (let fi = 0; fi < frames.length; fi++) {
        const f = frames[fi]!;
        for (const item of f.items) {
          candidateIds.push({ id: item.id, frameIndex: fi, isAnswerFrame: false });
        }
        for (const ans of f.answers ?? []) {
          candidateIds.push({ id: ans.id, frameIndex: fi, isAnswerFrame: true });
          for (const item of ans.items ?? []) {
            candidateIds.push({ id: item.id, frameIndex: fi, isAnswerFrame: false });
          }
        }
      }
      if (candidateIds.length === 0) continue;

      const target = candidateIds[randInt(rng, 0, candidateIds.length - 1)]!;
      const newSize = target.isAnswerFrame ? pickSize(rng) : pickItemSize(rng);
      const prev = layout(frames, options);
      const next = relayout(prev, { kind: 'resize', id: target.id, size: newSize });

      // Earlier rows must remain identical.
      for (let fi = 0; fi < target.frameIndex; fi++) {
        const f = frames[fi]!;
        expect(next.frames[f.id]).toBe(prev.frames[f.id]);
        for (const ans of f.answers ?? []) {
          expect(next.frames[ans.id]).toBe(prev.frames[ans.id]);
        }
      }

      const fresh = layout(frames, {
        ...options,
        measure: (el) => (el.id === target.id ? newSize : (sizes[el.id] ?? { w: 0, h: 0 })),
      });
      expect(next.rects).toEqual(fresh.rects);
      expect(next.totalHeight).toBe(fresh.totalHeight);
      expect(next.totalWidth).toBe(fresh.totalWidth);
      expect(next.scrollTarget).toEqual(fresh.scrollTarget);
    }
  }, 30_000);
});
