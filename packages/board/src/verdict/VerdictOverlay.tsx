// Neutral HTML verdict overlay layered above the canvas (BOARD-07, QUESTIONS п.18 and п.20).
//
// Rules enforced here:
// - Follows zoom, pan, and container offset exactly like `AnswerFramesOverlay`.
// - NOT Excalidraw elements: never moves/alters strokes, cannot be erased by the student's eraser,
//   never enters undo/redo, and is NOT rasterized into `snapshotFrame` PNGs.
// - `pointer-events: none` so pen strokes pass straight through to Excalidraw; the one exception is
//   the button that unfolds a verdict too long for its place (BOARD-29).
// - Never covers a frame below: the panel folds to the room there is, see `verdictPanelMaxHeight`.
// - Container uses `overflow: clip` (never `hidden`) so nothing introduces scroll offsets.
// - All model-supplied text (`summary`, `comment.text`) is rendered as plain text via React
//   (no `dangerouslySetInnerHTML`).
// - Status uses a short neutral Ukrainian label, a distinct symbol, and border style — not color
//   alone — and is announced via `role="status"`.
import type { Verdict } from '@tutor/contracts';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sceneRectToContainerRect, type ViewportTransform } from '../answer/geometry';
import type { BoardController } from '../controller';
import type { Rect } from '../layout';
import {
  VERDICT_PANEL_MAX_HEIGHT_PX,
  VERDICT_PANEL_VISIBLE_COMMENTS,
  computeVerdictPanelRect,
  computeVerdictRegionLayout,
  verdictPanelMaxHeight,
  type VerdictPanelRect,
  type VerdictRegionLayout,
} from './geometry';
import { resolveVerdictLabels, type PartialVerdictLabels, type VerdictLabels } from './labels';

export interface VerdictFrameViewProps {
  readonly frameId: string;
  readonly verdict: Verdict;
  readonly stale: boolean;
  readonly frameSceneRect: Rect;
  readonly viewport: ViewportTransform;
  readonly offset: { readonly x: number; readonly y: number };
  readonly labels: VerdictLabels;
  /** Room for the folded panel (CSS px), see `verdictPanelMaxHeight`. */
  readonly maxHeight?: number | undefined;
  /** Called with the rendered height of the panel whenever it may have changed. */
  readonly onPanelResize?: ((frameId: string, height: number) => void) | undefined;
}

interface IndexedComment {
  readonly number: number;
  readonly text: string;
  readonly hasRegion: boolean;
  readonly layout: VerdictRegionLayout | null;
}

interface VerdictStatusAnnouncementProps {
  readonly statusText: string;
  readonly summary: string;
  readonly stale: boolean;
  readonly staleNotice: string;
}

/**
 * Dedicated live region outside the pan/zoom-transformed panel and memoized on announcement text
 * only, so viewport re-renders never re-announce the status. Updates only when a verdict appears,
 * changes status/summary, or flips `stale`.
 */
const VerdictStatusAnnouncement = memo(function VerdictStatusAnnouncement({
  statusText,
  summary,
  stale,
  staleNotice,
}: VerdictStatusAnnouncementProps) {
  const announcement = stale ? `${statusText}. ${staleNotice}` : `${statusText}. ${summary}`;
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="tutor-verdict-sr-only">
      {announcement}
    </div>
  );
});

interface VerdictPanelProps {
  readonly frameId: string;
  readonly verdict: Verdict;
  readonly stale: boolean;
  readonly comments: readonly IndexedComment[];
  readonly rect: VerdictPanelRect;
  readonly maxHeight: number;
  readonly labels: VerdictLabels;
  readonly onResize?: ((frameId: string, height: number) => void) | undefined;
}

/**
 * Summary and comments. Folded, it takes at most `maxHeight`; what does not fit fades out and the
 * header gets a button, the only part of the overlay that takes the pointer.
 */
function VerdictPanel({
  frameId,
  verdict,
  stale,
  comments,
  rect,
  maxHeight,
  labels,
  onResize,
}: VerdictPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [openFor, setOpenFor] = useState<Verdict | null>(null);
  const [cut, setCut] = useState(false);
  // A new verdict starts folded again.
  const open = openFor === verdict;
  const hiddenCount = open ? 0 : Math.max(0, comments.length - VERDICT_PANEL_VISIBLE_COMMENTS);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const panel = panelRef.current;
    if (!body || !panel) return;
    setCut(body.scrollHeight > body.clientHeight + 1);
    onResize?.(frameId, panel.offsetHeight);
  }, [frameId, verdict, stale, open, cut, maxHeight, rect.width, labels, onResize]);

  return (
    <div
      ref={panelRef}
      className={`tutor-verdict-panel tutor-verdict-status--${verdict.status}`}
      data-verdict-panel-for={frameId}
      data-verdict-open={open ? 'true' : 'false'}
      data-verdict-cut={cut ? 'true' : 'false'}
      style={{
        transform: `translate(${rect.x}px, ${rect.y}px)`,
        width: `${rect.width}px`,
        maxHeight: open ? 'none' : `${maxHeight}px`,
      }}
    >
      <div className="tutor-verdict-header">
        <span className="tutor-verdict-symbol" aria-hidden="true">
          {labels.statusSymbol[verdict.status]}
        </span>
        <span className="tutor-verdict-status-label">{labels.status[verdict.status]}</span>
        {stale && <span className="tutor-verdict-stale">{labels.staleNotice}</span>}
        {(open || cut || hiddenCount > 0) && (
          <button
            type="button"
            className="tutor-verdict-fold"
            data-tutor-interactive="true"
            aria-expanded={open}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            }}
            onClick={(e) => {
              setOpenFor(open ? null : verdict);
              // Clicked, not pressed: give the keys back to the board.
              if (e.detail > 0) e.currentTarget.blur();
            }}
          >
            {open ? labels.collapse : labels.expand}
          </button>
        )}
      </div>
      <div ref={bodyRef} className="tutor-verdict-body">
        <p className="tutor-verdict-summary">{verdict.summary}</p>
        {comments.length > 0 && (
          <ol className="tutor-verdict-comments" aria-label={labels.commentsAria}>
            {comments.map((item, idx) => {
              const isOverflow = !open && idx >= VERDICT_PANEL_VISIBLE_COMMENTS;
              return (
                <li
                  key={`comment-${item.number}`}
                  value={item.number}
                  className={
                    isOverflow
                      ? 'tutor-verdict-comment tutor-verdict-sr-only'
                      : 'tutor-verdict-comment'
                  }
                  data-comment-scope={item.hasRegion ? 'region' : 'frame'}
                  data-comment-index={item.number}
                  data-comment-overflow={isOverflow ? 'true' : undefined}
                >
                  <span
                    className="tutor-verdict-comment-marker"
                    aria-hidden={item.hasRegion ? true : undefined}
                  >
                    {item.hasRegion ? String(item.number) : labels.wholeFrameLabel}
                  </span>
                  <span className="tutor-verdict-comment-text">{item.text}</span>
                </li>
              );
            })}
          </ol>
        )}
        {hiddenCount > 0 && (
          <p className="tutor-verdict-more" aria-hidden="true">
            {labels.moreComments(hiddenCount)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Pure presentational view for one frame's verdict overlay. Exported for direct SSR rendering tests
 * without needing a mounted Excalidraw instance.
 */
export function VerdictFrameView({
  frameId,
  verdict,
  stale,
  frameSceneRect,
  viewport,
  offset,
  labels,
  maxHeight = VERDICT_PANEL_MAX_HEIGHT_PX,
  onPanelResize,
}: VerdictFrameViewProps) {
  const localFrame = sceneRectToContainerRect(frameSceneRect, viewport);
  const frameRect: Rect = {
    x: localFrame.x + offset.x,
    y: localFrame.y + offset.y,
    w: localFrame.w,
    h: localFrame.h,
  };
  const panel = computeVerdictPanelRect(frameRect);
  const comments: IndexedComment[] = (verdict.comments ?? []).map((comment, idx) => ({
    number: idx + 1,
    text: comment.text,
    hasRegion: comment.region !== undefined,
    layout: comment.region
      ? computeVerdictRegionLayout(frameSceneRect, frameRect, comment.region, viewport, offset)
      : null,
  }));
  const regionComments = comments.filter(
    (c): c is IndexedComment & { readonly layout: VerdictRegionLayout } => c.layout !== null,
  );
  const statusText = labels.status[verdict.status];

  return (
    <div
      className="tutor-verdict-frame"
      role="group"
      data-verdict-frame-id={frameId}
      data-verdict-task-id={verdict.taskId}
      data-verdict-status={verdict.status}
      data-verdict-stale={stale ? 'true' : 'false'}
      aria-label={labels.overlayAria}
    >
      <VerdictStatusAnnouncement
        statusText={statusText}
        summary={verdict.summary}
        stale={stale}
        staleNotice={labels.staleNotice}
      />

      {regionComments.map((item) => (
        <div
          key={`region-${item.number}`}
          className={`tutor-verdict-region tutor-verdict-status--${verdict.status}`}
          data-verdict-region-index={item.number}
          data-region-clamped={item.layout.clampedMinSize ? 'true' : 'false'}
          aria-hidden="true"
          style={{
            transform: `translate(${item.layout.displayRect.x}px, ${item.layout.displayRect.y}px)`,
            width: `${item.layout.displayRect.w}px`,
            height: `${item.layout.displayRect.h}px`,
          }}
        >
          <span
            className="tutor-verdict-badge"
            style={{
              left: `${item.layout.badge.left}px`,
              top: `${item.layout.badge.top}px`,
            }}
          >
            {item.number}
          </span>
        </div>
      ))}

      <VerdictPanel
        frameId={frameId}
        verdict={verdict}
        stale={stale}
        comments={comments}
        rect={panel}
        maxHeight={maxHeight}
        labels={labels}
        onResize={onPanelResize}
      />
    </div>
  );
}

export interface VerdictOverlayProps {
  readonly controller: BoardController;
  readonly viewport: ViewportTransform;
  /** Offset between Excalidraw's canvas origin and the `.tutor-board` container origin. */
  readonly offset: { readonly x: number; readonly y: number };
  readonly labels?: PartialVerdictLabels | undefined;
}

export function VerdictOverlay({
  controller,
  viewport,
  offset,
  labels: labelOverrides,
}: VerdictOverlayProps) {
  const labels = useMemo(() => resolveVerdictLabels(labelOverrides), [labelOverrides]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const rerender = () => setTick((t) => t + 1);
    const unsubVerdicts = controller.subscribeVerdicts(rerender);
    // Scene frame geometry updates when the tutor layer re-syncs.
    const unsubAnswers = controller.subscribeAnswers(rerender);
    rerender();
    return () => {
      unsubVerdicts();
      unsubAnswers();
    };
  }, [controller]);

  const entries = useMemo(() => {
    void tick;
    const frames = controller.tryScene()?.frames;
    if (!frames) return [];
    const list: {
      frameId: string;
      verdict: Verdict;
      stale: boolean;
      frameSceneRect: Rect;
      maxHeight: number;
    }[] = [];
    for (const [frameId, entry] of controller.verdictEntries()) {
      const frameSceneRect = frames[frameId];
      if (!frameSceneRect) continue;
      list.push({
        frameId,
        verdict: entry.verdict,
        stale: entry.stale,
        frameSceneRect,
        maxHeight: verdictPanelMaxHeight(frames, frameId, viewport.zoom),
      });
    }
    return list;
  }, [controller, tick, viewport.zoom]);

  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const onPanelResize = useCallback(
    (frameId: string, height: number) => {
      const item = entriesRef.current.find((e) => e.frameId === frameId);
      if (!item) return;
      const { width } = computeVerdictPanelRect(
        sceneRectToContainerRect(item.frameSceneRect, viewportRef.current),
      );
      controller.verdictPanelRendered(frameId, { width, height });
    },
    [controller],
  );

  if (entries.length === 0) return null;

  return (
    <div className="tutor-verdict-overlay">
      {entries.map((item) => (
        <VerdictFrameView
          key={item.frameId}
          frameId={item.frameId}
          verdict={item.verdict}
          stale={item.stale}
          frameSceneRect={item.frameSceneRect}
          viewport={viewport}
          offset={offset}
          labels={labels}
          maxHeight={item.maxHeight}
          onPanelResize={onPanelResize}
        />
      ))}
    </div>
  );
}
