// Pen add-on over Excalidraw's freedraw tool. What Excalidraw 0.18.1 does by itself
// (dist/dev/index.js, App.handleCanvasPointerDown / onPointerMoveFromPointerDownHandler):
//   + Pointer Events, setPointerCapture on the canvas;
//   + `simulatePressure = event.pressure === 0.5` at pointerdown (constant 0.5 = no data →
//     simulated; pen with 0 on pointerdown → real pressure);
//   + per-point `pressures` → perfect-freehand;
//   - pointermove goes through `throttleRAF` without trailing calls: only the *first* move of
//     each animation frame is used, `getCoalescedEvents()` is never called → a 133–240 Hz pen
//     gives at most ~60 points/s;
//   - no pointerId filter → mouse/touchpad moves during a pen stroke are appended to the stroke;
//   - pressure 0 on pointerdown stays 0 (thin dot at the start), pointerup appends pressure 0.
// The add-on fixes the first three "-" items from the outside, with window capture-phase
// listeners that run before Excalidraw's own handlers (no fork, no patch of the package):
//   1. foreign pointers during a stroke are stopped (stopImmediatePropagation);
//   2. moves of the stroke's own pointer are taken over: Excalidraw's throttled move handler
//      never sees them, every coalesced sample is appended to the live freedraw element
//      (`appState.newElement`) with `mutateElement`, which also triggers the re-render.
//      pointerdown/pointerup stay Excalidraw's (element creation, last point, finalise, history);
//   3. leading zero pressures are back-filled with the first real value.
// Relies on Excalidraw internals (newElement is mutable, mutateElement re-renders it): pin the
// version and keep the self-test (`pen:*` checks) as the guard against upgrades.
import { mutateElement, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawFreeDrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState } from '@excalidraw/excalidraw/types';
import { appendSamples, type Sample } from './pen-samples';

export interface PenStats {
  strokes: number;
  injected: number;
  rejectedForeign: number;
  backfilled: number;
  moves: number;
  coalesced: number;
}

interface Host {
  getAppState: () => AppState;
}

export function installPenAddon(host: Host) {
  const stats: PenStats = {
    strokes: 0,
    injected: 0,
    rejectedForeign: 0,
    backfilled: 0,
    moves: 0,
    coalesced: 0,
  };
  let enabled = true;
  let active: { id: number; buffer: Sample[] } | null = null;

  const toScene = (e: PointerEvent, st: AppState): Sample => {
    const { x, y } = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, st);
    return { x, y, p: e.pressure };
  };

  const onDown = (e: PointerEvent) => {
    if (!enabled) return;
    if (active && e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (host.getAppState().activeTool.type === 'freedraw' && e.button === 0) {
      active = { id: e.pointerId, buffer: [] };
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
    const next = appendSamples(el, [...active.buffer, ...samples]);
    active.buffer = [];
    if (!next.added && !next.backfilled) return;
    stats.injected += next.added;
    if (next.backfilled) stats.backfilled++;
    // informMutation=true: bumps the version, drops the shape cache, triggers a re-render.
    // The store records the stroke once, when Excalidraw finalises it on pointerup.
    mutateElement(el, { points: next.points, pressures: next.pressures }, true);
  };

  const onUp = (e: PointerEvent) => {
    if (!enabled || !active) return;
    if (e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      return;
    }
    active = null;
  };

  const opts = { capture: true } as const;
  window.addEventListener('pointerdown', onDown, opts);
  window.addEventListener('pointermove', onMove, opts);
  window.addEventListener('pointerup', onUp, opts);
  window.addEventListener('pointercancel', onUp, opts);

  return {
    stats,
    setEnabled(v: boolean) {
      enabled = v;
      active = null;
    },
    get enabled() {
      return enabled;
    },
    reset() {
      Object.assign(stats, {
        strokes: 0,
        injected: 0,
        rejectedForeign: 0,
        backfilled: 0,
        moves: 0,
        coalesced: 0,
      });
    },
  };
}
