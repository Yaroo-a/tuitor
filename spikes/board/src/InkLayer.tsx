// Student ink: two Canvas2D layers (committed strokes + the live stroke), DPR-aware.
// Input: Pointer Events with getCoalescedEvents(); pointerrawupdate is only counted.
import { useEffect, useRef } from 'react';
import type { Stroke } from './model/document';
import { outlineToSvgPath, strokeOutline } from './pen/freehand';
import { isEraserButton, StrokeCapture, type PointerSample } from './pen/input';
import { doc, inkStats, range } from './runtime';

export type Tool = 'pen' | 'eraser';
export const STROKE_WIDTH = 3.5;
const ERASER_RADIUS = 10;

const sample = (e: PointerEvent, origin: DOMRect): PointerSample => ({
  pointerId: e.pointerId,
  pointerType: e.pointerType,
  x: e.clientX - origin.left,
  y: e.clientY - origin.top,
  pressure: e.pressure,
  buttons: e.buttons,
  t: e.timeStamp,
});

function setup(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

const inkColor = () => getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#111';

function fillStroke(ctx: CanvasRenderingContext2D, s: Pick<Stroke, 'points' | 'input' | 'simulatePressure' | 'width'>, last: boolean): void {
  const d = outlineToSvgPath(strokeOutline(s.points, s.input, s.simulatePressure, s.width, last));
  if (d) ctx.fill(new Path2D(d));
}

export function InkLayer({ width, height, tool }: { width: number; height: number; tool: Tool }) {
  const committedRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const toolRef = useRef(tool);
  toolRef.current = tool;

  useEffect(() => {
    const committed = committedRef.current!;
    const live = liveRef.current!;
    let cctx = setup(committed, width, height);
    let lctx = setup(live, width, height);
    let capture: StrokeCapture | null = null;
    let firstRaw = { pressure: 0, pointerType: '' };
    let counts = { events: 0, coalesced: 0 };
    let erasing: number | null = null;
    let liveFrame = 0;

    const redrawCommitted = () => {
      cctx.clearRect(0, 0, width, height);
      cctx.fillStyle = inkColor();
      for (const s of doc.strokesList()) fillStroke(cctx, s, true);
    };
    const redrawLive = () => {
      liveFrame = 0;
      const t0 = performance.now();
      lctx.clearRect(0, 0, width, height);
      if (!capture) return;
      const { points, pressure } = capture.points();
      lctx.fillStyle = inkColor();
      fillStroke(lctx, { points, input: capture.kind, simulatePressure: pressure.simulate, width: STROKE_WIDTH }, false);
      inkStats.liveRenderMs.push(performance.now() - t0);
    };
    const scheduleLive = () => {
      if (!liveFrame) liveFrame = requestAnimationFrame(redrawLive);
    };

    // DPR changes (moving between monitors, Wayland scale): re-setup and redraw.
    let dprQuery: MediaQueryList;
    const watchDpr = () => {
      dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener('change', onDpr, { once: true });
    };
    const onDpr = () => {
      cctx = setup(committed, width, height);
      lctx = setup(live, width, height);
      redrawCommitted();
      redrawLive();
      watchDpr();
    };
    watchDpr();
    const theme = matchMedia('(prefers-color-scheme: dark)');
    theme.addEventListener('change', redrawCommitted);

    const origin = () => live.getBoundingClientRect();
    const down = (e: PointerEvent) => {
      if (capture) {
        // A second pointer while a stroke is active (palm, mouse, touchpad): ignore it.
        inkStats.ignoredForeignDown++;
        return;
      }
      const s = sample(e, origin());
      if (toolRef.current === 'eraser' || isEraserButton(e)) {
        erasing = e.pointerId;
        doc.eraseAt(s.x, s.y, ERASER_RADIUS);
      } else {
        capture = new StrokeCapture(s);
        firstRaw = { pressure: e.pressure, pointerType: e.pointerType };
        counts = { events: 1, coalesced: 0 };
      }
      live.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      const o = origin();
      if (erasing === e.pointerId) {
        for (const c of e.getCoalescedEvents()) {
          const s = sample(c, o);
          doc.eraseAt(s.x, s.y, ERASER_RADIUS);
        }
        return;
      }
      if (!capture) return;
      if (!capture.accepts(e)) {
        capture.rejected++;
        return;
      }
      const coalesced = e.getCoalescedEvents();
      counts.events++;
      counts.coalesced += coalesced.length;
      capture.push((coalesced.length ? coalesced : [e]).map((c) => sample(c, o)));
      scheduleLive();
    };
    const up = (e: PointerEvent) => {
      if (erasing === e.pointerId) {
        erasing = null;
        return;
      }
      if (!capture || !capture.accepts(e)) return;
      const c = capture;
      capture = null;
      const { points, pressure } = c.points();
      const stroke = doc.addStroke({ input: c.kind, simulatePressure: pressure.simulate, width: STROKE_WIDTH, points });
      inkStats.strokes.push({
        id: stroke.id,
        input: c.kind,
        pointerType: firstRaw.pointerType,
        firstRawPressure: firstRaw.pressure,
        rawPressures: range(c.pressures),
        pressure: pressure.reason,
        simulate: pressure.simulate,
        firstPressure: points[0]?.[2] ?? 0,
        points: points.length,
        storedPressures: range(points.map((p) => p[2])),
        events: counts.events,
        coalescedSamples: counts.coalesced,
        rejected: c.rejected,
        merged: c.merged,
      });
      lctx.clearRect(0, 0, width, height);
    };
    const raw = () => {
      inkStats.rawUpdates++;
    };

    live.addEventListener('pointerdown', down);
    live.addEventListener('pointermove', move);
    live.addEventListener('pointerup', up);
    live.addEventListener('pointercancel', up);
    live.addEventListener('pointerrawupdate', raw);
    const unsubscribe = doc.subscribe(redrawCommitted);
    redrawCommitted();
    return () => {
      live.removeEventListener('pointerdown', down);
      live.removeEventListener('pointermove', move);
      live.removeEventListener('pointerup', up);
      live.removeEventListener('pointercancel', up);
      live.removeEventListener('pointerrawupdate', raw);
      dprQuery.removeEventListener('change', onDpr);
      theme.removeEventListener('change', redrawCommitted);
      unsubscribe();
      cancelAnimationFrame(liveFrame);
    };
  }, [width, height]);

  return (
    <>
      <canvas ref={committedRef} className="ink" />
      <canvas ref={liveRef} className="ink live" style={{ cursor: tool === 'eraser' ? 'cell' : 'crosshair' }} />
    </>
  );
}
