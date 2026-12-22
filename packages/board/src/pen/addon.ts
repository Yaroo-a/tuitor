// Pen add-on over Excalidraw's freedraw tool (SPIKE-05, BOARD-02, ADR 0001, ADR 0005).
// Excalidraw 0.18.1 itself:
//   + Pointer Events, setPointerCapture; `simulatePressure = pressure === 0.5` at pointerdown;
//   - pointermove goes through `throttleRAF` without trailing calls and never reads
//     `getCoalescedEvents()` → a 133–240 Hz pen gives at most ~60 points/s;
//     (we read `getCoalescedEvents()` on `pointermove` instead of also ingesting
//     `pointerrawupdate`, because both carry the same samples and using both would duplicate them)
//   - no pointerId filter → mouse/touchpad moves during a pen stroke are appended to it;
//   - pressure 0 on pointerdown stays 0 (thin dot at the start), mid-stroke zero dropouts pinch
//     the line, and pointerup appends a point with the event's pressure (0 for a pen) → thin tail;
//   - a pen starting with 0.5 followed by real pressure stays simulated, and a pen starting with
//     0 followed by constant 0.5 (no pressure sensor) stays non-simulated.
// The add-on fixes these from the outside, with window capture-phase listeners that run before
// Excalidraw's handlers (no fork, no patch):
//   1. foreign pointers during a stroke are stopped (stopImmediatePropagation);
//   2. moves of the stroke's own pointer are taken over: every coalesced sample is merged at
//      1 CSS px (zoom-adjusted) and appended to `appState.newElement` via `mutateElement`;
//   3. leading zero pressures are back-filled with the first real value, mid-stroke zero dropouts
//      hold the last real value, and out-of-range pressures are clamped to [0, 1];
//   4. a pen stroke that started at 0.5 promotes to real pressure on the first non-fake sample;
//   5. after Excalidraw finalises the stroke on pointerup, `finalizeStrokePressure` repairs any
//      trailing zero tail and falls back to `simulatePressure: true` for all-zero / constant-0.5 /
//      constant-1 strokes (registered during the capture phase of that pointerup, so it runs after
//      Excalidraw's own pointerup listener in the same dispatch, before the history entry commits).
// Relies on Excalidraw internals (newElement is mutable, mutateElement re-renders): the version
// is pinned exactly and the `pen:*` checks of the self-test guard upgrades.
import { mutateElement, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawFreeDrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  clampPressure,
  detectStrokeInput,
  minDistanceInScene,
  type StrokeInputKind,
} from './config';
import { appendSamples, finalizeStrokePressure, type Sample } from './samples';

export interface PenStats {
  strokes: number;
  injected: number;
  rejectedForeign: number;
  backfilled: number;
  tailsFixed: number;
  promoted: number;
  simulatedFallbacks: number;
  moves: number;
  coalesced: number;
}

export interface PenAddon {
  readonly stats: PenStats;
  readonly enabled: boolean;
  setEnabled(v: boolean): void;
  reset(): void;
  dispose(): void;
}

type Host = Pick<ExcalidrawImperativeAPI, 'getAppState' | 'getSceneElements'>;

interface ActiveStroke {
  id: number;
  kind: StrokeInputKind;
  initialPressure: number;
  buffer: Sample[];
  elementId: string | null;
  captureTarget: Element | null;
}

interface PendingCapture {
  target: Element;
  pointerId: number;
}

const isCanvasTarget = (eventTarget: EventTarget | null): eventTarget is Element =>
  eventTarget instanceof Element &&
  (eventTarget.tagName === 'CANVAS' || eventTarget.classList.contains('interactive')) &&
  eventTarget.closest('[data-tutor-interactive]') === null;

function capturePointer(target: Element, pointerId: number): Element | null {
  if (typeof target.setPointerCapture !== 'function') return null;
  try {
    target.setPointerCapture(pointerId);
    return target;
  } catch {
    // Synthetic or already-ended pointers cannot be captured.
    return null;
  }
}

function releaseCapture(target: Element | null, pointerId: number): void {
  if (!target || typeof target.releasePointerCapture !== 'function') return;
  try {
    if (typeof target.hasPointerCapture === 'function' && !target.hasPointerCapture(pointerId)) {
      return;
    }
    target.releasePointerCapture(pointerId);
  } catch {
    // Capture may already have been lost or released by the browser.
  }
}

const zeroStats = (): PenStats => ({
  strokes: 0,
  injected: 0,
  rejectedForeign: 0,
  backfilled: 0,
  tailsFixed: 0,
  promoted: 0,
  simulatedFallbacks: 0,
  moves: 0,
  coalesced: 0,
});

export function installPenAddon(host: Host, target: Window = window): PenAddon {
  const stats = zeroStats();
  let enabled = true;
  let active: ActiveStroke | null = null;
  let lastStroke: { id: string; kind: StrokeInputKind } | null = null;
  let pendingCapture: PendingCapture | null = null;
  // Space + drag is Excalidraw's pan with any tool: it is not a stroke, its moves must get through.
  let spaceHeld = false;

  const toScene = (e: PointerEvent, st: AppState): Sample => {
    const { x, y } = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, st);
    return { x, y, p: e.pressure };
  };

  const releaseActiveCapture = () => {
    if (!active) return;
    releaseCapture(active.captureTarget, active.id);
    active.captureTarget = null;
  };

  const clearPendingUp = () => {
    lastStroke = null;
    if (pendingCapture) {
      releaseCapture(pendingCapture.target, pendingCapture.pointerId);
      pendingCapture = null;
    }
    target.removeEventListener('pointerup', onUpAfter);
  };

  const onDown = (e: PointerEvent) => {
    if (!enabled) return;
    if (active && e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (
      host.getAppState().activeTool.type === 'freedraw' &&
      e.button === 0 &&
      !spaceHeld &&
      isCanvasTarget(e.target)
    ) {
      const kind = detectStrokeInput(e.pointerType, e.pressure);
      const captureTarget = capturePointer(e.target, e.pointerId);
      active = {
        id: e.pointerId,
        kind,
        initialPressure: clampPressure(e.pressure),
        buffer: [],
        elementId: null,
        captureTarget,
      };
      stats.strokes++;
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!enabled || !active) return;
    // Neither foreign pointers nor our own moves reach Excalidraw during a stroke.
    e.stopImmediatePropagation();
    if (e.pointerId !== active.id) {
      stats.rejectedForeign++;
      return;
    }
    stats.moves++;
    const st = host.getAppState();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const samples = (list.length ? list : [e]).map((c) => toScene(c, st));
    stats.coalesced += samples.length;
    const el = st.newElement as ExcalidrawFreeDrawElement | null;
    if (!el || el.type !== 'freedraw') {
      // pointerdown's setState has not landed yet: keep the samples for the next move.
      active.buffer.push(...samples);
      return;
    }
    active.elementId = el.id;
    const next = appendSamples(el, [...active.buffer, ...samples], {
      minDistance: minDistanceInScene(st.zoom.value),
      allowPromote: active.kind === 'pen',
      initialPressure: active.initialPressure,
    });
    active.buffer = [];
    if (!next.added && !next.backfilled && !next.promoted && !next.pressureUpdated) return;
    stats.injected += next.added;
    if (next.backfilled) stats.backfilled++;
    if (next.promoted) stats.promoted++;
    // informMutation=true: bumps the version, drops the shape cache, triggers a re-render.
    // The store records the stroke once, when Excalidraw finalises it on pointerup.
    mutateElement(
      el,
      next.promoted
        ? {
            points: next.points,
            pressures: next.pressures,
            simulatePressure: next.simulatePressure,
          }
        : { points: next.points, pressures: next.pressures },
      true,
    );
  };

  const onUp = (e: PointerEvent) => {
    if (!enabled || !active) return;
    if (e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      return;
    }
    const finishedStroke = active;
    const id = finishedStroke.elementId ?? (host.getAppState().newElement?.id || null);
    lastStroke = id ? { id, kind: finishedStroke.kind } : null;
    active = null;
    // Excalidraw added its window `pointerup` listener (bubble phase) while handling this
    // stroke's `pointerdown`. A bubble listener added now, during the capture phase of the same
    // event, is appended after it: it sees the finalised stroke, before the history commit.
    // (Adding it at `pointerdown` via a microtask does not work: for trusted events microtasks
    // run between listeners, i.e. before Excalidraw has registered its own.)
    if (lastStroke) {
      pendingCapture = finishedStroke.captureTarget
        ? { target: finishedStroke.captureTarget, pointerId: finishedStroke.id }
        : null;
      target.addEventListener('pointerup', onUpAfter, { once: true });
    } else {
      releaseCapture(finishedStroke.captureTarget, finishedStroke.id);
    }
  };

  const onCancel = (e: PointerEvent) => {
    if (!enabled || !active) return;
    if (e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      return;
    }
    releaseActiveCapture();
    active = null;
    clearPendingUp();
  };

  const onUpAfter = () => {
    const finished = lastStroke;
    lastStroke = null;
    if (pendingCapture) {
      releaseCapture(pendingCapture.target, pendingCapture.pointerId);
      pendingCapture = null;
    }
    if (!enabled || !finished) return;
    const el = host.getSceneElements().find((x) => x.id === finished.id) as
      ExcalidrawFreeDrawElement | undefined;
    if (!el || el.type !== 'freedraw') return;
    const result = finalizeStrokePressure(el, finished.kind);
    if (!result) return;
    if (result.tailFixed) stats.tailsFixed++;
    if (result.simulatePressure && !el.simulatePressure) stats.simulatedFallbacks++;
    mutateElement(
      el,
      { pressures: result.pressures, simulatePressure: result.simulatePressure },
      true,
    );
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space') spaceHeld = true;
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') spaceHeld = false;
  };
  const onBlur = () => {
    spaceHeld = false;
  };

  const opts = { capture: true } as const;
  target.addEventListener('keydown', onKeyDown, opts);
  target.addEventListener('keyup', onKeyUp, opts);
  target.addEventListener('blur', onBlur);
  target.addEventListener('pointerdown', onDown, opts);
  target.addEventListener('pointermove', onMove, opts);
  target.addEventListener('pointerup', onUp, opts);
  target.addEventListener('pointercancel', onCancel, opts);

  return {
    stats,
    get enabled() {
      return enabled;
    },
    setEnabled(v: boolean) {
      enabled = v;
      releaseActiveCapture();
      active = null;
      if (!v) clearPendingUp();
    },
    reset() {
      Object.assign(stats, zeroStats());
    },
    dispose() {
      enabled = false;
      releaseActiveCapture();
      active = null;
      clearPendingUp();
      target.removeEventListener('keydown', onKeyDown, opts);
      target.removeEventListener('keyup', onKeyUp, opts);
      target.removeEventListener('blur', onBlur);
      target.removeEventListener('pointerdown', onDown, opts);
      target.removeEventListener('pointermove', onMove, opts);
      target.removeEventListener('pointerup', onUp, opts);
      target.removeEventListener('pointercancel', onCancel, opts);
    },
  };
}
