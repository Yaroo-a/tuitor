import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Verdict } from '@tutor/contracts';
import type { BoardController } from '../controller';
import { BoardApiError } from '../errors';
import {
  DEFAULT_VERDICT_LABELS,
  MIN_VERDICT_REGION_PX,
  VERDICT_BADGE_PX,
  VERDICT_PANEL_GAP_PX,
  VERDICT_PANEL_MAX_BOARD_SHARE,
  VERDICT_PANEL_MAX_HEIGHT_PX,
  VERDICT_PANEL_MAX_WIDTH_PX,
  VERDICT_PANEL_MIN_WIDTH_PX,
  VERDICT_PANEL_VISIBLE_COMMENTS,
  VerdictFrameView,
  VerdictOverlay,
  computeVerdictPanelRect,
  computeVerdictRegionLayout,
  normalizeVerdictRegion,
  parseVerdictInput,
  reconcileVerdicts,
  resolveVerdictLabels,
  verdictRegionToContainerRect,
  verdictRegionToSceneRect,
  type VerdictEntry,
} from './index';

function expectBoardError(fn: () => unknown, code: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(BoardApiError);
  expect((caught as BoardApiError).code).toBe(code);
}

describe('verdict region geometry', () => {
  const frameScene = { x: 100, y: 200, w: 400, h: 300 };

  it('clamps the contract 1.0001 float overshoot strictly into [0..1]', () => {
    const region = normalizeVerdictRegion({ x: 0.9, y: 0.85, width: 0.1001, height: 0.1501 });
    expect(region).toMatchObject({ x: 0.9, y: 0.85 });
    expect(region.width).toBeCloseTo(0.1, 10);
    expect(region.height).toBeCloseTo(0.15, 10);
    expect(region.x + region.width).toBeLessThanOrEqual(1);
    expect(region.y + region.height).toBeLessThanOrEqual(1);
  });

  it('maps normalized [0..1] regions to exact scene coordinates without padding', () => {
    const region = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
    expect(verdictRegionToSceneRect(frameScene, region)).toEqual({
      x: 200,
      y: 350,
      w: 200,
      h: 75,
    });
  });

  it.each([
    {
      name: 'zoom 1, no pan',
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      offset: { x: 0, y: 0 },
      expected: { x: 180, y: 290, w: 160, h: 75 },
    },
    {
      name: 'zoom 1.5 with pan and canvas offset',
      viewport: { scrollX: -20, scrollY: 10, zoom: 1.5 },
      offset: { x: 12, y: 8 },
      expected: { x: 252, y: 458, w: 240, h: 112.5 },
    },
    {
      name: 'zoom 0.5 with positive pan',
      viewport: { scrollX: 40, scrollY: -60, zoom: 0.5 },
      offset: { x: 0, y: 0 },
      expected: { x: 110, y: 115, w: 80, h: 37.5 },
    },
  ])('maps region to container coords under $name', ({ viewport, offset, expected }) => {
    const region = { x: 0.2, y: 0.3, width: 0.4, height: 0.25 };
    expect(verdictRegionToContainerRect(frameScene, region, viewport, offset)).toEqual(expected);
  });

  it('keeps normal region displayRect equal to exactRect', () => {
    const viewport = { scrollX: 0, scrollY: 0, zoom: 1 };
    const layout = computeVerdictRegionLayout(
      frameScene,
      frameScene,
      { x: 0.2, y: 0.3, width: 0.4, height: 0.25 },
      viewport,
    );
    expect(layout.clampedMinSize).toBe(false);
    expect(layout.displayRect).toEqual(layout.exactRect);
    expect(layout.badge.left + layout.displayRect.x).toBeGreaterThanOrEqual(frameScene.x);
    expect(layout.badge.left + layout.displayRect.x + VERDICT_BADGE_PX).toBeLessThanOrEqual(
      frameScene.x + frameScene.w,
    );
    expect(layout.badge.top + layout.displayRect.y).toBeGreaterThanOrEqual(frameScene.y);
  });

  it('enlarges tiny regions symmetrically to MIN_VERDICT_REGION_PX and clamps at edges', () => {
    const viewport = { scrollX: 0, scrollY: 0, zoom: 1 };
    const tinyCenter = computeVerdictRegionLayout(
      frameScene,
      frameScene,
      { x: 0.5, y: 0.5, width: 0.001, height: 0.001 },
      viewport,
    );
    expect(tinyCenter.clampedMinSize).toBe(true);
    expect(tinyCenter.displayRect.w).toBe(MIN_VERDICT_REGION_PX);
    expect(tinyCenter.displayRect.h).toBe(MIN_VERDICT_REGION_PX);
    expect(tinyCenter.displayRect.w).toBeLessThan(frameScene.w * 0.1);

    const tinyCorner = computeVerdictRegionLayout(
      frameScene,
      frameScene,
      { x: 0.995, y: 0.995, width: 0.005, height: 0.005 },
      viewport,
    );
    expect(tinyCorner.clampedMinSize).toBe(true);
    expect(tinyCorner.displayRect.x + tinyCorner.displayRect.w).toBeCloseTo(
      frameScene.x + frameScene.w,
      6,
    );
    expect(tinyCorner.displayRect.y + tinyCorner.displayRect.h).toBeCloseTo(
      frameScene.y + frameScene.h,
      6,
    );
    expect(tinyCorner.badge.left + tinyCorner.displayRect.x + VERDICT_BADGE_PX).toBeLessThanOrEqual(
      frameScene.x + frameScene.w,
    );
    expect(tinyCorner.badge.top + tinyCorner.displayRect.y + VERDICT_BADGE_PX).toBeLessThanOrEqual(
      frameScene.y + frameScene.h,
    );
  });

  it('caps displayRect to frame size when the zoomed frame itself is smaller than MIN_VERDICT_REGION_PX', () => {
    const viewport = { scrollX: 0, scrollY: 0, zoom: 0.02 };
    const tinyFrame = { x: 2, y: 4, w: 8, h: 6 };
    const layout = computeVerdictRegionLayout(
      frameScene,
      tinyFrame,
      { x: 0.2, y: 0.2, width: 0.1, height: 0.1 },
      viewport,
    );
    expect(layout.displayRect.w).toBeLessThanOrEqual(tinyFrame.w);
    expect(layout.displayRect.h).toBeLessThanOrEqual(tinyFrame.h);
    expect(layout.displayRect.x).toBeGreaterThanOrEqual(tinyFrame.x);
    expect(layout.displayRect.y).toBeGreaterThanOrEqual(tinyFrame.y);
  });

  it('places the verdict panel directly below the frame with clamped width', () => {
    expect(computeVerdictPanelRect({ x: 10, y: 20, w: 120, h: 100 })).toEqual({
      x: 10,
      y: 120 + VERDICT_PANEL_GAP_PX,
      width: VERDICT_PANEL_MIN_WIDTH_PX,
    });
    expect(computeVerdictPanelRect({ x: 10, y: 20, w: 800, h: 100 })).toEqual({
      x: 10,
      y: 120 + VERDICT_PANEL_GAP_PX,
      width: VERDICT_PANEL_MAX_WIDTH_PX,
    });
    expect(computeVerdictPanelRect({ x: 10, y: 20, w: 320, h: 100 })).toEqual({
      x: 10,
      y: 120 + VERDICT_PANEL_GAP_PX,
      width: 320,
    });
  });
});

describe('parseVerdictInput and reconcileVerdicts', () => {
  const baseVerdict: Verdict = {
    taskId: 'mt-1',
    frameId: 'a1',
    status: 'partial',
    summary: 'Майже правильно.',
    checkedBy: 'model',
    comments: [{ text: 'Перевір знак' }],
  };

  it('accepts valid verdicts with frameId on payload or explicit argument', () => {
    expect(parseVerdictInput(baseVerdict)).toEqual({ frameId: 'a1', verdict: baseVerdict });
    const withoutFrameId: Verdict = {
      taskId: 'mt-1',
      status: 'correct',
      summary: 'Добре.',
      checkedBy: 'code',
    };
    expect(parseVerdictInput(withoutFrameId, 'a2')).toEqual({
      frameId: 'a2',
      verdict: withoutFrameId,
    });
  });

  it('rejects invalid verdicts, missing frameId, and conflicting frameId arguments', () => {
    expectBoardError(() => parseVerdictInput({ taskId: 'mt-1' }), 'invalid_input');
    expectBoardError(() => parseVerdictInput({ ...baseVerdict, extra: 1 }), 'invalid_input');
    expectBoardError(
      () =>
        parseVerdictInput({
          ...baseVerdict,
          frameId: undefined,
        }),
      'invalid_input',
    );
    expectBoardError(() => parseVerdictInput(baseVerdict, 'other-frame'), 'invalid_input');
    expectBoardError(() => parseVerdictInput(baseVerdict, '../bad'), 'invalid_input');
    expectBoardError(
      () =>
        parseVerdictInput({
          ...baseVerdict,
          comments: Array.from({ length: 21 }, (_, i) => ({ text: `c${i}` })),
        }),
      'invalid_input',
    );
    expectBoardError(
      () =>
        parseVerdictInput({
          ...baseVerdict,
          comments: [{ text: 'out', region: { x: 0.8, y: 0, width: 0.5, height: 0.2 } }],
        }),
      'invalid_input',
    );
  });

  it('drops verdicts for removed or reset frames only', () => {
    const map = new Map<string, VerdictEntry>([
      ['a1', { verdict: baseVerdict, stale: false }],
      ['a2', { verdict: { ...baseVerdict, frameId: 'a2' }, stale: false }],
      ['a3', { verdict: { ...baseVerdict, frameId: 'a3' }, stale: false }],
    ]);
    const removed = reconcileVerdicts(map, new Set(['a1', 'a2']), ['a2']);
    expect(removed).toBe(true);
    expect([...map.keys()]).toEqual(['a1']);
    expect(reconcileVerdicts(map, new Set(['a1']), [])).toBe(false);
  });
});

describe('resolveVerdictLabels', () => {
  it('merges partial status and symbol overrides without dropping defaults', () => {
    const labels = resolveVerdictLabels({
      status: { wrong: 'Спробуй ще' },
      statusSymbol: { correct: 'OK' },
      moreComments: (n) => `+${n}`,
    });
    expect(labels.status).toEqual({ ...DEFAULT_VERDICT_LABELS.status, wrong: 'Спробуй ще' });
    expect(labels.statusSymbol).toEqual({
      ...DEFAULT_VERDICT_LABELS.statusSymbol,
      correct: 'OK',
    });
    expect(labels.moreComments(5)).toBe('+5');
  });

  it('caps maximum panel footprint within the documented board share at 1280×860', () => {
    const share = (VERDICT_PANEL_MAX_WIDTH_PX * VERDICT_PANEL_MAX_HEIGHT_PX) / (1280 * 860);
    expect(share).toBeLessThanOrEqual(VERDICT_PANEL_MAX_BOARD_SHARE);
    expect(share).toBeCloseTo(0.0879, 3);
  });
});

describe('VerdictFrameView SSR rendering', () => {
  it('renders hostile text safely as plain text with role="status", non-color symbol, and ordered comments', () => {
    const hostileSummary = '<script>alert("xss")</script> & <b>bold</b>';
    const hostileComment = '<img src=x onerror=alert(1)>" onclick="evil()"';
    const comments = Array.from({ length: 20 }, (_, i) =>
      i === 0
        ? {
            text: hostileComment,
            region: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
          }
        : i === 19
          ? { text: 'Останній коментар до всього фрейму' }
          : {
              text: `Коментар ${i + 1}`,
              region: {
                x: 0.05 + (i % 4) * 0.2,
                y: 0.1 + Math.floor(i / 4) * 0.15,
                width: 0.1,
                height: 0.08,
              },
            },
    );
    const verdict: Verdict = {
      taskId: 'mt-1',
      frameId: 'a1',
      status: 'wrong',
      summary: hostileSummary,
      comments,
      checkedBy: 'model',
    };

    const html = renderToStaticMarkup(
      createElement(VerdictFrameView, {
        frameId: 'a1',
        verdict,
        stale: true,
        frameSceneRect: { x: 40, y: 40, w: 360, h: 280 },
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        offset: { x: 0, y: 0 },
        labels: DEFAULT_VERDICT_LABELS,
      }),
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('role="group"');
    expect(html).toContain('data-verdict-status="wrong"');
    expect(html).toContain('data-verdict-stale="true"');
    expect(html).toContain(`max-height:${VERDICT_PANEL_MAX_HEIGHT_PX}px`);
    expect(html).toContain(DEFAULT_VERDICT_LABELS.status.wrong);
    expect(html).toContain(DEFAULT_VERDICT_LABELS.statusSymbol.wrong);
    expect(html).toContain(DEFAULT_VERDICT_LABELS.staleNotice);
    expect(html).toContain(DEFAULT_VERDICT_LABELS.wholeFrameLabel);
    expect(html).toContain(
      DEFAULT_VERDICT_LABELS.moreComments(20 - VERDICT_PANEL_VISIBLE_COMMENTS),
    );

    // Dedicated live region sits outside the pan/zoom-transformed panel so viewport moves do not
    // re-announce it; decorative symbols are hidden from assistive technology.
    const panelStart = html.indexOf('data-verdict-panel-for="a1"');
    const statusPos = html.indexOf('role="status"');
    expect(statusPos).toBeGreaterThan(-1);
    expect(statusPos).toBeLessThan(panelStart);
    expect(html).toMatch(/class="tutor-verdict-symbol"[^>]*aria-hidden="true"/);
    expect(html).toMatch(/class="tutor-verdict-more"[^>]*aria-hidden="true"/);

    // Hostile HTML must be escaped as text, never emitted as live tags/attributes.
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>bold</b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // All 20 comments rendered in order inside <ol>; only the first 3 are visually shown while
    // 4..20 remain available to assistive technology via tutor-verdict-sr-only.
    expect(html).toContain('<ol class="tutor-verdict-comments"');
    const indices = [...html.matchAll(/data-comment-index="(\d+)"/g)].map((m) => Number(m[1]));
    expect(indices).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const values = [...html.matchAll(/<li[^>]*value="(\d+)"/g)].map((m) => Number(m[1]));
    expect(values).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const overflowCount = [...html.matchAll(/data-comment-overflow="true"/g)].length;
    expect(overflowCount).toBe(20 - VERDICT_PANEL_VISIBLE_COMMENTS);
    const regionIndices = [...html.matchAll(/data-verdict-region-index="(\d+)"/g)].map((m) =>
      Number(m[1]),
    );
    expect(regionIndices).toHaveLength(19);
    for (const rIdx of regionIndices) {
      expect(html).toContain(`data-comment-scope="region" data-comment-index="${rIdx}"`);
    }
    expect(html).toContain('data-comment-scope="frame"');
    // Region duplicate numeric markers are aria-hidden; the whole-frame marker stays readable.
    expect(html).toMatch(/class="tutor-verdict-comment-marker"[^>]*aria-hidden="true">1<\/span>/);
    expect(html).toContain(
      `<span class="tutor-verdict-comment-marker">${DEFAULT_VERDICT_LABELS.wholeFrameLabel}</span>`,
    );
    expect(html).not.toMatch(/pointer-events\s*:\s*(?!none\b)/i);
  });

  it('keeps pointer-events disabled on overlay root, regions, panel, and comments in SSR and CSS', () => {
    const verdict: Verdict = {
      taskId: 'mt-1',
      frameId: 'a1',
      status: 'partial',
      summary: 'Перевір.',
      comments: [
        { text: 'Область', region: { x: 0.1, y: 0.1, width: 0.3, height: 0.2 } },
        { text: 'Увесь фрейм' },
      ],
      checkedBy: 'model',
    };
    const fakeController = {
      tryScene: () => ({ frames: { a1: { x: 40, y: 40, w: 360, h: 280 } } }),
      verdictEntries: () => new Map<string, VerdictEntry>([['a1', { verdict, stale: false }]]),
      subscribeVerdicts: () => () => {},
      subscribeAnswers: () => () => {},
    } as unknown as BoardController;

    const overlayHtml = renderToStaticMarkup(
      createElement(VerdictOverlay, {
        controller: fakeController,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        offset: { x: 0, y: 0 },
      }),
    );
    expect(overlayHtml).toContain('class="tutor-verdict-overlay"');
    expect(overlayHtml).not.toMatch(/pointer-events\s*:\s*(?!none\b)/i);

    const css = readFileSync(new URL('../board.css', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: m[1]!.trim(),
      body: m[2]!.trim(),
    }));
    const verdictBlocks = blocks.filter((b) => b.selector.includes('.tutor-verdict'));
    expect(verdictBlocks.length).toBeGreaterThan(0);

    for (const block of verdictBlocks) {
      const matches = [...block.body.matchAll(/pointer-events\s*:\s*([^;]+)/gi)];
      for (const match of matches) {
        expect(match[1]!.trim().toLowerCase(), block.selector).toBe('none');
      }
    }

    const requiredNone = [
      '.tutor-verdict-overlay',
      '.tutor-verdict-frame',
      '.tutor-verdict-region',
      '.tutor-verdict-badge',
      '.tutor-verdict-panel',
      '.tutor-verdict-comments',
      '.tutor-verdict-comment',
      '.tutor-verdict-comment-text',
      '.tutor-verdict-summary',
      '.tutor-verdict-more',
      '.tutor-verdict-sr-only',
    ];
    for (const sel of requiredNone) {
      const block = blocks.find((b) => b.selector === sel);
      expect(block, `missing CSS rule for ${sel}`).toBeDefined();
      expect(block!.body, `missing pointer-events: none for ${sel}`).toMatch(
        /pointer-events\s*:\s*none/i,
      );
    }
  });
});
