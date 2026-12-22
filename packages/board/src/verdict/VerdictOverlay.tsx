// Neutral HTML verdict overlay layered above the canvas (BOARD-07, QUESTIONS п.18 and п.20).
//
// Rules enforced here:
// - Follows zoom, pan, and container offset exactly like `AnswerFramesOverlay`.
// - NOT Excalidraw elements: never moves/alters strokes, cannot be erased by the student's eraser,
//   never enters undo/redo, and is NOT rasterized into `snapshotFrame` PNGs.
// - Strictly `pointer-events: none` throughout so pen strokes pass straight through to Excalidraw.
// - Container uses `overflow: clip` (never `hidden`) so nothing introduces scroll offsets.
// - All model-supplied text (`summary`, `comment.text`) is rendered as plain text via React
//   (no `dangerouslySetInnerHTML`).
// - Status uses a short neutral Ukrainian label, a distinct symbol, and border style — not color
//   alone — and is announced via `role="status"`.
import type { Verdict } from '@tutor/contracts';
import { useEffect, useMemo, useState } from 'react';
import { sceneRectToContainerRect, type ViewportTransform } from '../answer/geometry';
import type { BoardController } from '../controller';
import type { Rect } from '../layout';
import {
  computeVerdictPanelRect,
  computeVerdictRegionLayout,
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
}

interface IndexedComment {
  readonly number: number;
  readonly text: string;
  readonly hasRegion: boolean;
  readonly layout: VerdictRegionLayout | null;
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
  const statusSymbol = labels.statusSymbol[verdict.status];

  return (
    <div
      className="tutor-verdict-frame"
      data-verdict-frame-id={frameId}
      data-verdict-task-id={verdict.taskId}
      data-verdict-status={verdict.status}
      data-verdict-stale={stale ? 'true' : 'false'}
      aria-label={labels.overlayAria}
    >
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

      <div
        className={`tutor-verdict-panel tutor-verdict-status--${verdict.status}`}
        data-verdict-panel-for={frameId}
        style={{
          transform: `translate(${panel.x}px, ${panel.y}px)`,
          width: `${panel.width}px`,
        }}
      >
        <div role="status" aria-live="polite" className="tutor-verdict-header">
          <span className="tutor-verdict-symbol" aria-hidden="true">
            {statusSymbol}
          </span>
          <span className="tutor-verdict-status-label">{statusText}</span>
          {stale && <span className="tutor-verdict-stale">{labels.staleNotice}</span>}
        </div>
        <p className="tutor-verdict-summary">{verdict.summary}</p>
        {comments.length > 0 && (
          <ol className="tutor-verdict-comments" aria-label={labels.commentsAria}>
            {comments.map((item) => (
              <li
                key={`comment-${item.number}`}
                className="tutor-verdict-comment"
                data-comment-scope={item.hasRegion ? 'region' : 'frame'}
                data-comment-index={item.number}
              >
                <span className="tutor-verdict-comment-marker">
                  {item.hasRegion ? String(item.number) : labels.wholeFrameLabel}
                </span>
                <span className="tutor-verdict-comment-text">{item.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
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
    }[] = [];
    for (const [frameId, entry] of controller.verdictEntries()) {
      const frameSceneRect = frames[frameId];
      if (!frameSceneRect) continue;
      list.push({
        frameId,
        verdict: entry.verdict,
        stale: entry.stale,
        frameSceneRect,
      });
    }
    return list;
  }, [controller, tick]);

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
        />
      ))}
    </div>
  );
}
