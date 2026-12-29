// Pure, deterministic layout engine (BOARD-03).
//
// Rules:
// - Tutor frames are stacked top-to-bottom in input order without overlaps.
// - Children inside every frame are stacked top-to-bottom with padding and scaled down to fit
//   the frame's content width while preserving aspect ratio.
// - Answer frames linked to a tutor frame via contract `parentId` are placed to the right of
//   their parent tutor frame when `minFrameWidth + answerGapX + minAnswerWidth <= viewportWidth`;
//   otherwise they fall back below their parent tutor frame (single-column layout).
// - When a single answer frame is placed beside its tutor frame, its height is at least the tutor
//   frame's height so the pair visually aligns. Multiple answer frames stack vertically with
//   `answerGapY` inside the side column (or below column) without ever overlapping.
// - `relayout(prev, change)` performs incremental updates: changing an element's size recomputes
//   only its containing row and shifts following rows by `deltaY` (earlier rows stay identical
//   object references). Full recomputation via `layout(input, options)` yields the exact same result.
import { primitiveKind, type BoardElement } from '@tutor/contracts';
import { resolveLayoutOptions } from './defaults';
import { fitToContentWidth, sanitizeSize, shiftRect } from './geometry';
import type {
  AnswerPlacement,
  LayoutAnswerFrameInput,
  LayoutChange,
  LayoutElement,
  LayoutFrameInput,
  LayoutOptions,
  LayoutResult,
  MeasureFn,
  Rect,
  ResolvedLayoutOptions,
  RowMetrics,
  Size,
} from './types';

const defaultMeasure: MeasureFn = (el) => el.size ?? { w: 0, h: 0 };

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Clamp inner padding so a narrow frame (`frameW < 2 * padding`) still keeps every child
 * strictly inside its horizontal bounds.
 */
function effectivePaddingX(frameW: number, padding: number): number {
  return Math.min(padding, Math.floor(frameW / 2));
}

interface RowWidthPlan {
  readonly tutorW: number;
  readonly answerW: number;
  readonly placement: AnswerPlacement;
}

/** Decide frame widths and side-vs-below placement for one tutor frame row. */
function planRowWidths(hasAnswers: boolean, opts: ResolvedLayoutOptions): RowWidthPlan {
  if (!hasAnswers) {
    return {
      tutorW: clamp(opts.viewportWidth, opts.minFrameWidth, opts.maxFrameWidth),
      answerW: 0,
      placement: 'below',
    };
  }

  const minSidePair = opts.minFrameWidth + opts.answerGapX + opts.minAnswerWidth;
  if (minSidePair <= opts.viewportWidth) {
    const tutorW = clamp(
      opts.viewportWidth - opts.answerGapX - opts.minAnswerWidth,
      opts.minFrameWidth,
      opts.maxFrameWidth,
    );
    const answerW = Math.min(opts.answerWidth, opts.viewportWidth - opts.answerGapX - tutorW);
    return { tutorW, answerW, placement: 'side' };
  }

  const tutorW = clamp(opts.viewportWidth, opts.minFrameWidth, opts.maxFrameWidth);
  const answerW = Math.min(opts.answerWidth, tutorW);
  return { tutorW, answerW, placement: 'below' };
}

function measureWithOverrides(
  baseMeasure: MeasureFn,
  overrides: ReadonlyMap<string, Size>,
  element: LayoutElement,
  maxContentWidth: number,
): Size {
  const override = overrides.get(element.id);
  if (override !== undefined) return override;
  return baseMeasure(element, maxContentWidth);
}

interface LaidOutRow {
  readonly row: RowMetrics;
  readonly frames: Record<string, Rect>;
  readonly items: Record<string, Rect>;
  readonly answerPlacements: Record<string, AnswerPlacement>;
}

/** Lay out one tutor frame, its children, and its linked answer frames starting at `y`. */
function layoutRow(
  frame: LayoutFrameInput,
  y: number,
  opts: ResolvedLayoutOptions,
  baseMeasure: MeasureFn,
  overrides: ReadonlyMap<string, Size>,
): LaidOutRow {
  const answers = frame.answers ?? [];
  const widthPlan = planRowWidths(answers.length > 0, opts);
  const frames: Record<string, Rect> = {};
  const items: Record<string, Rect> = {};
  const answerPlacements: Record<string, AnswerPlacement> = {};

  // Tutor frame and its children
  const tutorX = opts.origin.x;
  const tutorPadX = effectivePaddingX(widthPlan.tutorW, opts.padding);
  const tutorContentW = Math.max(0, widthPlan.tutorW - 2 * tutorPadX);
  let cy = y + opts.padding + opts.titleGap;

  for (let i = 0; i < frame.items.length; i++) {
    const item = frame.items[i]!;
    const raw = measureWithOverrides(baseMeasure, overrides, item, tutorContentW);
    const fitted = fitToContentWidth(raw, tutorContentW);
    items[item.id] = { x: tutorX + tutorPadX, y: cy, w: fitted.w, h: fitted.h };
    cy += fitted.h + (i < frame.items.length - 1 ? opts.childGap : 0);
  }

  const tutorH = Math.max(opts.minFrameHeight, cy - y + opts.padding);
  frames[frame.id] = { x: tutorX, y, w: widthPlan.tutorW, h: tutorH };

  // Linked answer frames
  let rowBottom = y + tutorH;
  if (answers.length > 0) {
    const ansW = widthPlan.answerW;
    const ansPadX = effectivePaddingX(ansW, opts.padding);
    const ansContentW = Math.max(0, ansW - 2 * ansPadX);
    const isSide = widthPlan.placement === 'side';
    const ansX = isSide ? tutorX + widthPlan.tutorW + opts.answerGapX : tutorX;
    let ay = isSide ? y : y + tutorH + opts.answerGapY;

    for (let i = 0; i < answers.length; i++) {
      const ans = answers[i]!;
      const ansItems = ans.items ?? [];
      let contentH: number;

      if (ansItems.length > 0) {
        let icy = ay + opts.padding + opts.titleGap;
        for (let j = 0; j < ansItems.length; j++) {
          const item = ansItems[j]!;
          const raw = measureWithOverrides(baseMeasure, overrides, item, ansContentW);
          const fitted = fitToContentWidth(raw, ansContentW);
          items[item.id] = { x: ansX + ansPadX, y: icy, w: fitted.w, h: fitted.h };
          icy += fitted.h + (j < ansItems.length - 1 ? opts.childGap : 0);
        }
        contentH = icy - ay + opts.padding;
      } else {
        const raw = measureWithOverrides(
          baseMeasure,
          overrides,
          { id: ans.id, kind: 'answer', element: ans.element, size: ans.size },
          ansContentW,
        );
        contentH = sanitizeSize(raw).h;
      }

      const baseMinH = isSide && answers.length === 1 ? tutorH : opts.minAnswerHeight;
      const ansH = Math.max(baseMinH, contentH);
      frames[ans.id] = { x: ansX, y: ay, w: ansW, h: ansH };
      answerPlacements[ans.id] = widthPlan.placement;
      const space = Math.max(0, ans.spaceBelow ?? 0);
      rowBottom = Math.max(rowBottom, ay + ansH + Math.max(0, space - opts.frameGap));
      ay += ansH + Math.max(opts.answerGapY, space);
    }
  }

  return {
    row: { frameId: frame.id, y, height: rowBottom - y },
    frames,
    items,
    answerPlacements,
  };
}

function buildResult(
  input: readonly LayoutFrameInput[],
  frames: Record<string, Rect>,
  items: Record<string, Rect>,
  answerPlacements: Record<string, AnswerPlacement>,
  rows: readonly RowMetrics[],
  opts: ResolvedLayoutOptions,
  baseMeasure: MeasureFn,
  sizeOverrides: ReadonlyMap<string, Size>,
  requestedScrollTargetId: string | null,
): LayoutResult {
  const rects: Record<string, Rect> = { ...items, ...frames };
  const order = input.map((f) => f.id);

  let maxRight = opts.origin.x;
  let maxBottom = opts.origin.y;
  for (const r of Object.values(frames)) {
    maxRight = Math.max(maxRight, r.x + r.w);
    maxBottom = Math.max(maxBottom, r.y + r.h);
  }

  const totalWidth = rows.length === 0 ? 0 : Math.max(0, maxRight - opts.origin.x);
  const totalHeight = rows.length === 0 ? 0 : Math.max(0, maxBottom - opts.origin.y);

  let scrollTargetId: string | null = null;
  if (rows.length > 0) {
    if (requestedScrollTargetId !== null && frames[requestedScrollTargetId] !== undefined) {
      scrollTargetId = requestedScrollTargetId;
    } else {
      scrollTargetId = order[order.length - 1] ?? null;
    }
  }
  const scrollTarget = scrollTargetId !== null ? (frames[scrollTargetId] ?? null) : null;

  return {
    rects,
    frames,
    items,
    answerPlacements,
    order,
    totalWidth,
    totalHeight,
    scrollTarget,
    scrollTargetId,
    options: opts,
    input,
    rows,
    baseMeasure,
    sizeOverrides,
  };
}

function runLayout(
  input: readonly LayoutFrameInput[],
  opts: ResolvedLayoutOptions,
  baseMeasure: MeasureFn,
  sizeOverrides: ReadonlyMap<string, Size>,
  scrollTargetId: string | null,
): LayoutResult {
  const frames: Record<string, Rect> = {};
  const items: Record<string, Rect> = {};
  const answerPlacements: Record<string, AnswerPlacement> = {};
  const rows: RowMetrics[] = [];

  let y = opts.origin.y;
  for (let i = 0; i < input.length; i++) {
    const frame = input[i]!;
    const laid = layoutRow(frame, y, opts, baseMeasure, sizeOverrides);
    Object.assign(frames, laid.frames);
    Object.assign(items, laid.items);
    Object.assign(answerPlacements, laid.answerPlacements);
    rows.push(laid.row);
    y += laid.row.height + (i < input.length - 1 ? opts.frameGap : 0);
  }

  return buildResult(
    input,
    frames,
    items,
    answerPlacements,
    rows,
    opts,
    baseMeasure,
    sizeOverrides,
    scrollTargetId,
  );
}

function claimUniqueId(seen: Set<string>, id: string): void {
  if (seen.has(id)) {
    throw new Error(`Duplicate element id "${id}"`);
  }
  seen.add(id);
}

function assertUniqueIds(input: readonly LayoutFrameInput[]): void {
  const seen = new Set<string>();
  for (const frame of input) {
    claimUniqueId(seen, frame.id);
    for (const item of frame.items) claimUniqueId(seen, item.id);
    for (const ans of frame.answers ?? []) {
      claimUniqueId(seen, ans.id);
      for (const item of ans.items ?? []) claimUniqueId(seen, item.id);
    }
  }
}

function assertNewIdsUnique(
  existing: Readonly<Record<string, Rect>>,
  ids: readonly string[],
): void {
  const seen = new Set<string>(Object.keys(existing));
  for (const id of ids) claimUniqueId(seen, id);
}

function collectFrameIds(frame: LayoutFrameInput): string[] {
  const ids: string[] = [frame.id];
  for (const item of frame.items) ids.push(item.id);
  for (const ans of frame.answers ?? []) {
    ids.push(ans.id);
    for (const item of ans.items ?? []) ids.push(item.id);
  }
  return ids;
}

function collectAnswerIds(answer: LayoutAnswerFrameInput): string[] {
  const ids: string[] = [answer.id];
  for (const item of answer.items ?? []) ids.push(item.id);
  return ids;
}

/**
 * Compute a pure, deterministic top-to-bottom layout with no overlaps.
 * Never mutates `input` or `options`.
 * Throws when two elements (frames, answer frames, or items) share the same id.
 */
export function layout(input: readonly LayoutFrameInput[], options?: LayoutOptions): LayoutResult {
  assertUniqueIds(input);
  const opts = resolveLayoutOptions(options);
  const measure = options?.measure ?? defaultMeasure;
  const overrides: ReadonlyMap<string, Size> = new Map<string, Size>();
  return runLayout([...input], opts, measure, overrides, options?.scrollTargetId ?? null);
}

function findOwnerFrameIndex(input: readonly LayoutFrameInput[], targetId: string): number {
  for (let i = 0; i < input.length; i++) {
    const frame = input[i]!;
    if (frame.items.some((item) => item.id === targetId)) return i;
    const answers = frame.answers ?? [];
    for (const ans of answers) {
      if (ans.id === targetId) return i;
      if (ans.items?.some((item) => item.id === targetId)) return i;
    }
  }
  return -1;
}

/**
 * Incrementally recompute only the affected row and shift following rows by `deltaY`.
 * Rows before the changed row keep their exact previous rect object references.
 * Returns `prev` unchanged when a targeted id does not exist.
 */
function relayoutFromRow(
  prev: LayoutResult,
  nextInput: readonly LayoutFrameInput[],
  rowIndex: number,
  nextOverrides: ReadonlyMap<string, Size>,
  nextScrollTargetId: string | null,
): LayoutResult {
  const oldRow = prev.rows[rowIndex];
  const nextFrame = nextInput[rowIndex];
  if (!oldRow || !nextFrame) return prev;

  const frames: Record<string, Rect> = { ...prev.frames };
  const items: Record<string, Rect> = { ...prev.items };
  const answerPlacements: Record<string, AnswerPlacement> = { ...prev.answerPlacements };

  // Remove stale entries owned by the previous version of row `rowIndex`.
  const oldFrame = prev.input[rowIndex];
  if (oldFrame) {
    for (const item of oldFrame.items) delete items[item.id];
    for (const ans of oldFrame.answers ?? []) {
      delete frames[ans.id];
      delete answerPlacements[ans.id];
      for (const item of ans.items ?? []) delete items[item.id];
    }
    delete frames[oldFrame.id];
  }

  const laid = layoutRow(nextFrame, oldRow.y, prev.options, prev.baseMeasure, nextOverrides);
  Object.assign(frames, laid.frames);
  Object.assign(items, laid.items);
  Object.assign(answerPlacements, laid.answerPlacements);

  const deltaY = laid.row.height - oldRow.height;
  const rows: RowMetrics[] = prev.rows.slice(0, rowIndex);
  rows.push(laid.row);

  for (let i = rowIndex + 1; i < nextInput.length; i++) {
    const f = nextInput[i]!;
    const r = prev.rows[i]!;
    if (deltaY !== 0) {
      const fRect = prev.frames[f.id];
      if (fRect) frames[f.id] = shiftRect(fRect, 0, deltaY);
      for (const item of f.items) {
        const iRect = prev.items[item.id];
        if (iRect) items[item.id] = shiftRect(iRect, 0, deltaY);
      }
      for (const ans of f.answers ?? []) {
        const aRect = prev.frames[ans.id];
        if (aRect) frames[ans.id] = shiftRect(aRect, 0, deltaY);
        for (const item of ans.items ?? []) {
          const iRect = prev.items[item.id];
          if (iRect) items[item.id] = shiftRect(iRect, 0, deltaY);
        }
      }
      rows.push({ frameId: r.frameId, y: r.y + deltaY, height: r.height });
    } else {
      rows.push(r);
    }
  }

  return buildResult(
    nextInput,
    frames,
    items,
    answerPlacements,
    rows,
    prev.options,
    prev.baseMeasure,
    nextOverrides,
    nextScrollTargetId,
  );
}

/**
 * Incrementally update a previous `LayoutResult`.
 *
 * - `resize`: overrides the intrinsic size of an item (or answer frame), recomputes only its
 *   owning row, and shifts strictly following rows by `deltaY`. Earlier rows stay untouched.
 * - `add-frame`: appends a new frame below the last row without touching any existing rect, and
 *   moves `scrollTarget` to the newly added frame.
 * - `add-item` / `add-answer`: updates only the target frame row and shifts following rows.
 * - `remove-item`: removes a child item or answer frame, shrinks its row if needed, and shifts
 *   following rows up.
 * - `set-viewport`: recomputes the layout for the new viewport width (side ↔ below may flip).
 *
 * Alternatively, callers can always recompute from scratch with `layout(input, options)` and
 * obtain identical coordinates.
 */
export function relayout(prev: LayoutResult, change: LayoutChange): LayoutResult {
  switch (change.kind) {
    case 'set-viewport': {
      const nextOpts = resolveLayoutOptions({
        ...prev.options,
        viewportWidth: change.viewportWidth,
      });
      return runLayout(
        prev.input,
        nextOpts,
        prev.baseMeasure,
        prev.sizeOverrides,
        prev.scrollTargetId,
      );
    }

    case 'add-frame': {
      assertNewIdsUnique(prev.rects, collectFrameIds(change.frame));
      const last = prev.rows[prev.rows.length - 1];
      const y = last ? last.y + last.height + prev.options.frameGap : prev.options.origin.y;
      const laid = layoutRow(change.frame, y, prev.options, prev.baseMeasure, prev.sizeOverrides);
      const nextInput = [...prev.input, change.frame];
      const frames: Record<string, Rect> = { ...prev.frames, ...laid.frames };
      const items: Record<string, Rect> = { ...prev.items, ...laid.items };
      const answerPlacements: Record<string, AnswerPlacement> = {
        ...prev.answerPlacements,
        ...laid.answerPlacements,
      };
      const rows: RowMetrics[] = [...prev.rows, laid.row];
      return buildResult(
        nextInput,
        frames,
        items,
        answerPlacements,
        rows,
        prev.options,
        prev.baseMeasure,
        prev.sizeOverrides,
        change.frame.id,
      );
    }

    case 'resize': {
      const rowIndex = findOwnerFrameIndex(prev.input, change.id);
      if (rowIndex < 0) return prev;
      const nextOverrides = new Map(prev.sizeOverrides);
      nextOverrides.set(change.id, change.size);
      return relayoutFromRow(prev, prev.input, rowIndex, nextOverrides, prev.scrollTargetId);
    }

    case 'add-item': {
      const rowIndex = prev.input.findIndex((f) => f.id === change.frameId);
      if (rowIndex < 0) return prev;
      assertNewIdsUnique(prev.rects, [change.item.id]);
      const target = prev.input[rowIndex]!;
      const updated: LayoutFrameInput = { ...target, items: [...target.items, change.item] };
      const nextInput = prev.input.map((f, i) => (i === rowIndex ? updated : f));
      return relayoutFromRow(prev, nextInput, rowIndex, prev.sizeOverrides, prev.scrollTargetId);
    }

    case 'add-answer': {
      const rowIndex = prev.input.findIndex((f) => f.id === change.frameId);
      if (rowIndex < 0) return prev;
      assertNewIdsUnique(prev.rects, collectAnswerIds(change.answer));
      const target = prev.input[rowIndex]!;
      const updated: LayoutFrameInput = {
        ...target,
        answers: [...(target.answers ?? []), change.answer],
      };
      const nextInput = prev.input.map((f, i) => (i === rowIndex ? updated : f));
      return relayoutFromRow(prev, nextInput, rowIndex, prev.sizeOverrides, change.answer.id);
    }

    case 'remove-item': {
      const rowIndex = findOwnerFrameIndex(prev.input, change.id);
      if (rowIndex < 0) return prev;
      const target = prev.input[rowIndex]!;
      const updated: LayoutFrameInput = {
        ...target,
        items: target.items.filter((item) => item.id !== change.id),
        answers: (target.answers ?? [])
          .filter((ans) => ans.id !== change.id)
          .map((ans) =>
            ans.items?.some((item) => item.id === change.id)
              ? { ...ans, items: ans.items.filter((item) => item.id !== change.id) }
              : ans,
          ),
      };
      const nextInput = prev.input.map((f, i) => (i === rowIndex ? updated : f));
      const nextOverrides = new Map(prev.sizeOverrides);
      nextOverrides.delete(change.id);
      const nextScrollTarget = prev.scrollTargetId === change.id ? target.id : prev.scrollTargetId;
      return relayoutFromRow(prev, nextInput, rowIndex, nextOverrides, nextScrollTarget);
    }
  }
}

interface MutableAnswerBucket {
  readonly id: string;
  readonly element: BoardElement;
  readonly items: LayoutElement[];
}

interface MutableFrameBucket {
  readonly id: string;
  readonly element: BoardElement;
  readonly items: LayoutElement[];
  readonly answers: MutableAnswerBucket[];
}

/**
 * Group contract `BoardElement[]` into ordered `LayoutFrameInput[]`.
 *
 * - Top-level tutor frames (`kind === 'frame'`, `parentId === null`, `author === 'tutor'`) keep
 *   their insertion order.
 * - Answer frames attach logically to their parent tutor frame via `parentId` (per ADR 0005 /
 *   `packages/contracts/src/board.ts`).
 * - Elements whose `parentId` references an answer frame are attached to that answer frame's
 *   `items` instead of being silently dropped (regardless of input array order).
 * - Annotations are skipped because they attach to target elements instead of taking flow space.
 */
export function groupBoardElements(
  elements: readonly BoardElement[],
  spaceBelow?: ReadonlyMap<string, number>,
): LayoutFrameInput[] {
  const buckets: MutableFrameBucket[] = [];
  const byFrame = new Map<string, MutableFrameBucket>();
  const byAnswer = new Map<string, MutableAnswerBucket>();

  for (const el of elements) {
    if (el.author === 'tutor' && el.parentId === null && primitiveKind(el.primitive) === 'frame') {
      const bucket: MutableFrameBucket = { id: el.id, element: el, items: [], answers: [] };
      buckets.push(bucket);
      byFrame.set(el.id, bucket);
    }
  }

  for (const el of elements) {
    if (el.parentId === null || primitiveKind(el.primitive) !== 'answer') continue;
    const bucket = byFrame.get(el.parentId);
    if (!bucket) continue;
    const answerBucket: MutableAnswerBucket = { id: el.id, element: el, items: [] };
    bucket.answers.push(answerBucket);
    byAnswer.set(el.id, answerBucket);
  }

  for (const el of elements) {
    if (el.parentId === null) continue;
    const kind = primitiveKind(el.primitive);
    if (kind === 'annotation' || kind === 'answer') continue;
    const frameBucket = byFrame.get(el.parentId);
    if (frameBucket) {
      frameBucket.items.push({ id: el.id, kind, element: el });
      continue;
    }
    const answerBucket = byAnswer.get(el.parentId);
    if (answerBucket) {
      answerBucket.items.push({ id: el.id, kind, element: el });
    }
  }

  return buckets.map((b) => ({
    id: b.id,
    element: b.element,
    items: b.items,
    answers: b.answers.map((a) => {
      const space = spaceBelow?.get(a.id);
      return space === undefined ? a : { ...a, spaceBelow: space };
    }),
  }));
}

/** Convenience wrapper: group contract `BoardElement[]` and run `layout`. */
export function layoutFromBoardElements(
  elements: readonly BoardElement[],
  options?: LayoutOptions,
  spaceBelow?: ReadonlyMap<string, number>,
): LayoutResult {
  return layout(groupBoardElements(elements, spaceBelow), options);
}
