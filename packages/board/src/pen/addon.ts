// Pen add-on over Excalidraw's freedraw tool (SPIKE-05, ADR 0005). Excalidraw 0.18.1 itself:
//   + Pointer Events, setPointerCapture; `simulatePressure = pressure === 0.5` at pointerdown;
//   - pointermove goes through `throttleRAF` without trailing calls and never reads
//     `getCoalescedEvents()` → a 133–240 Hz pen gives at most ~60 points/s;
//   - no pointerId filter → mouse/touchpad moves during a pen stroke are appended to it;
//   - pressure 0 on pointerdown stays 0 (thin dot at the start), and pointerup appends a point
//     with the event's pressure (0 for a pen) → thin tail at the end.
// The add-on fixes all four from the outside, with window capture-phase listeners that run
// before Excalidraw's handlers (no fork, no patch):
//   1. foreign pointers during a stroke are stopped (stopImmediatePropagation);
//   2. moves of the stroke's own pointer are taken over: every coalesced sample is appended to
//      the live freedraw element (`appState.newElement`) with `mutateElement` (re-renders it);
//   3. leading zero pressures are back-filled with the first real value;
//   4. after Excalidraw finalises the stroke on pointerup, a trailing zero pressure takes the
//      last real value (a bubble listener registered *after* Excalidraw's own pointerup
//      listener, so it runs in the same dispatch, before the history entry is committed).
// Relies on Excalidraw internals (newElement is mutable, mutateElement re-renders): the version
// is pinned exactly and the `pen:*` checks of the self-test guard upgrades.
import { mutateElement, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawFreeDrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { appendSamples, fixTailPressure, type Sample } from './samples';

export interface PenStats {
  strokes: number;
  injected: number;
  rejectedForeign: number;
  backfilled: number;
  tailsFixed: number;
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

const zeroStats = (): PenStats => ({
  strokes: 0,
  injected: 0,
  rejectedForeign: 0,
  backfilled: 0,
  tailsFixed: 0,
  moves: 0,
  coalesced: 0,
});

export function installPenAddon(host: Host, target: Window = window): PenAddon {
  const stats = zeroStats();
  let enabled = true;
  let active: { id: number; buffer: Sample[]; elementId: string | null } | null = null;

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
      active = { id: e.pointerId, buffer: [], elementId: null };
      stats.strokes++;
      // Excalidraw registers its window pointerup listener while handling this pointerdown;
      // ours, added after the event, runs after it in the pointerup dispatch.
      setTimeout(() => target.addEventListener('pointerup', onUpAfter, { once: true }), 0);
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
    const next = appendSamples(el, [...active.buffer, ...samples]);
    active.buffer = [];
    if (!next.added && !next.backfilled) return;
    stats.injected += next.added;
    if (next.backfilled) stats.backfilled++;
    // informMutation=true: bumps the version, drops the shape cache, triggers a re-render.
    // The store records the stroke once, when Excalidraw finalises it on pointerup.
    mutateElement(el, { points: next.points, pressures: next.pressures }, true);
  };

  let lastStrokeId: string | null = null;
  const onUp = (e: PointerEvent) => {
    if (!enabled || !active) return;
    if (e.pointerId !== active.id) {
      stats.rejectedForeign++;
      e.stopImmediatePropagation();
      return;
    }
    lastStrokeId = active.elementId ?? (host.getAppState().newElement?.id || null);
    active = null;
  };

  const onUpAfter = () => {
    const id = lastStrokeId;
    lastStrokeId = null;
    if (!enabled || !id) return;
    const el = host.getSceneElements().find((x) => x.id === id) as
      ExcalidrawFreeDrawElement | undefined;
    if (!el || el.type !== 'freedraw') return;
    const pressures = fixTailPressure(el);
    if (!pressures) return;
    stats.tailsFixed++;
    mutateElement(el, { pressures }, true);
  };

  const opts = { capture: true } as const;
  target.addEventListener('pointerdown', onDown, opts);
  target.addEventListener('pointermove', onMove, opts);
  target.addEventListener('pointerup', onUp, opts);
  target.addEventListener('pointercancel', onUp, opts);

  return {
    stats,
    get enabled() {
      return enabled;
    },
    setEnabled(v: boolean) {
      enabled = v;
      active = null;
    },
    reset() {
      Object.assign(stats, zeroStats());
    },
    dispose() {
      enabled = false;
      active = null;
      target.removeEventListener('pointerdown', onDown, opts);
      target.removeEventListener('pointermove', onMove, opts);
      target.removeEventListener('pointerup', onUp, opts);
      target.removeEventListener('pointercancel', onUp, opts);
      target.removeEventListener('pointerup', onUpAfter);
    },
  };
}
