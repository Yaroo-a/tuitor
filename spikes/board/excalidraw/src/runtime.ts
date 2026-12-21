// window.boardSpike: hooks for the offscreen self-test (main.cjs) and DevTools. Demo content
// is added through the contract-shaped `TutorLayer.add`, exactly as BoardApi.add would.
import {
  CaptureUpdateAction,
  newElementWith,
  sceneCoordsToViewportCoords,
} from '@excalidraw/excalidraw';
import type { ExcalidrawFreeDrawElement } from '@excalidraw/excalidraw/element/types';
import type { AnimationMode, BoardController } from './board';
import { installPenAddon } from './pen';
import { isTutor } from './tutor/guard';

type Region = { kind: string; x: number; y: number; w: number; h: number };

function stats(xs: readonly number[]) {
  if (!xs.length) return { n: 0, distinct: 0, min: null, max: null, first: null, last: null };
  return {
    n: xs.length,
    distinct: new Set(xs.map((v) => v.toFixed(3))).size,
    min: Math.min(...xs),
    max: Math.max(...xs),
    first: xs[0],
    last: xs.at(-1),
  };
}

// Time spent inside rAF callbacks per frame (Excalidraw renders its canvases in rAF), to tell
// main-thread render cost apart from compositor/capture stalls.
const rafWork = new Map<number, number>();
const nativeRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) =>
  nativeRaf((t) => {
    const s = performance.now();
    try {
      cb(t);
    } finally {
      rafWork.set(t, (rafWork.get(t) ?? 0) + performance.now() - s);
    }
  });

function meter() {
  let times: number[] = [];
  let gen = 0;
  const loop = (g: number) => (t: number) => {
    if (g !== gen) return;
    times.push(t);
    requestAnimationFrame(loop(g));
  };
  // Long tasks (> 50 ms on the main thread) tell main-thread work apart from compositor stalls.
  let longTasks: number[] = [];
  const po = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push(e.duration);
  });
  return {
    start() {
      times = [];
      longTasks = [];
      rafWork.clear();
      po.observe({ type: 'longtask', buffered: false });
      requestAnimationFrame(loop(++gen));
    },
    stop() {
      gen++;
      po.disconnect();
      const work = times.map((t) => rafWork.get(t) ?? 0).sort((a, b) => a - b);
      const wq = (p: number) =>
        work.length
          ? Math.round(work[Math.min(work.length - 1, Math.floor(p * work.length))]! * 10) / 10
          : null;
      rafWork.clear();
      const mainThread = {
        longTasks: longTasks.length,
        longTaskMs: Math.round(longTasks.reduce((a, b) => a + b, 0)),
        rafWorkP50Ms: wq(0.5),
        rafWorkP95Ms: wq(0.95),
        rafWorkMaxMs: wq(1),
      };
      const d = times.slice(1).map((t, i) => t - times[i]!);
      const s = [...d].sort((a, b) => a - b);
      const q = (p: number) =>
        s.length
          ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10
          : null;
      const span = times.length > 1 ? times.at(-1)! - times[0]! : 0;
      return {
        frames: d.length,
        fps: span ? Math.round((d.length / span) * 10000) / 10 : 0,
        p50Ms: q(0.5),
        p95Ms: q(0.95),
        maxMs: q(1),
        over20ms: d.filter((x) => x > 20).length,
        over33ms: d.filter((x) => x > 33).length,
        ...mainThread,
      };
    },
  };
}

export function installRuntime(
  b: BoardController,
  ui: { setTheme: (t: 'light' | 'dark') => void },
) {
  const api = b.api;
  const step = b.tutor.add({ element: { frame: 'Крок 2: зсув попиту' } }).id;
  const formula = b.tutor.add({
    frameId: step,
    element: { text: "P = a - bQ,\\quad a\\uparrow\\ \\Rightarrow\\ D \\to D'", latex: true },
  }).id;
  const curve = b.tutor.add({
    frameId: step,
    element: { curve: 'demand', shift: { from: 0, to: 20 } },
  }).id;
  const answer = b.tutor.add({ frameId: step, element: { answer: 'mt-2', check: 'freehand' } }).id;
  b.sync();
  api.scrollToContent(undefined, { fitToContent: true, animate: false });
  api.setActiveTool({ type: 'freedraw' });
  const pen = installPenAddon(api);
  const m = meter();
  let stopAnim: (() => void) | null = null;
  let updateSceneMs: number[] = [];

  const freedraws = () =>
    api
      .getSceneElements()
      .filter((e) => e.type === 'freedraw') as unknown as ExcalidrawFreeDrawElement[];
  const strokeInfo = (e: ExcalidrawFreeDrawElement) => ({
    id: e.id,
    points: e.points.length,
    simulatePressure: e.simulatePressure,
    pressures: stats(e.pressures),
    frameId: e.frameId,
    bbox: { x: e.x, y: e.y, w: e.width, h: e.height },
    // Test strokes run left → right; a point to the left of its predecessor means samples were
    // reordered (or a foreign pointer leaked in).
    backtracks: e.points.filter((p, i) => i > 0 && p[0] < e.points[i - 1]![0] - 0.5).length,
  });

  const rt = {
    ready: () => b.tutorElements().length > 0 && document.fonts.status === 'loaded',
    ids: () => ({ step, formula, curve, answer }),
    env: () => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.excalidraw__canvas.static');
      const st = api.getAppState();
      return {
        dpr: devicePixelRatio,
        canvasScale: canvas ? canvas.width / canvas.clientWidth : null,
        theme: st.theme,
        themeClass: document.querySelector('.excalidraw')?.classList.contains('theme--dark')
          ? 'dark'
          : 'light',
        colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        penDetected: st.penDetected,
        penMode: st.penMode,
        // UI language: a few visible labels / titles (uk-UA should give Ukrainian strings).
        uiSamples: [...document.querySelectorAll('.App-toolbar [title], .App-toolbar [aria-label]')]
          .slice(0, 6)
          .map((n) => n.getAttribute('title') ?? n.getAttribute('aria-label')),
        fonts: [...document.fonts]
          .map((f) => ({ family: f.family, status: f.status }))
          .filter((f) => f.status === 'loaded'),
        fontStatus: Object.fromEntries(
          [...new Set([...document.fonts].map((f) => f.family))].map((fam) => [
            fam,
            [...document.fonts]
              .filter((f) => f.family === fam)
              .reduce<Record<string, number>>(
                (acc, f) => ({ ...acc, [f.status]: (acc[f.status] ?? 0) + 1 }),
                {},
              ),
          ]),
        ),
        fontResources: performance
          .getEntriesByType('resource')
          .filter((r) => r.name.includes('.woff2'))
          .map((r) => r.name.replace(/^.*\/fonts\//, 'fonts/').replace(/^.*\/assets\//, 'assets/')),
      };
    },
    /** Viewport (CSS px) rect of a scene frame, for driving input. */
    rect: (id: string) => {
      const st = api.getAppState();
      const f = api.getSceneElements().find((e) => e.id === id);
      if (!f) return null;
      const a = sceneCoordsToViewportCoords({ sceneX: f.x, sceneY: f.y }, st);
      const z = sceneCoordsToViewportCoords({ sceneX: f.x + f.width, sceneY: f.y + f.height }, st);
      return { x: a.x, y: a.y, w: z.x - a.x, h: z.y - a.y };
    },
    viewport: () => ({ w: innerWidth, h: innerHeight }),
    /** Can a FontFace load a local font file at all (file:// page, CORS-mode font request)? */
    fontProbe: async () => {
      const url = new URL('fonts/Virgil/Virgil-Regular.woff2', location.href).href;
      const out: Record<string, string> = {};
      try {
        await new FontFace('ProbeVirgil', `url(${url})`).load();
        out.fontFace = 'loaded';
      } catch (e) {
        out.fontFace = String(e);
      }
      // Does a FontFace whose *second* src is remote trigger a CSP check although the first
      // (local) src loads? That is how Excalidraw registers every font (local, then esm.sh).
      let violations = 0;
      const onViolation = () => violations++;
      document.addEventListener('securitypolicyviolation', onViolation);
      const twoSrc = new FontFace(
        'ProbeTwoSrc',
        `url(${url}) format('woff2'), url(https://esm.sh/probe.woff2) format('woff2')`,
      );
      document.fonts.add(twoSrc);
      await new Promise((r) => setTimeout(r, 200));
      out.twoSrcAddedOnlyViolations = String(violations);
      await twoSrc.load().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
      out.twoSrcAfterLoad = `${twoSrc.status}, violations ${violations}`;
      document.removeEventListener('securitypolicyviolation', onViolation);
      document.fonts.delete(twoSrc);
      try {
        const r = await fetch(url);
        out.fetch = `${r.status} ${(await r.arrayBuffer()).byteLength}B`;
      } catch (e) {
        out.fetch = String(e);
      }
      return out;
    },
    tutor: () =>
      b
        .tutorElements()
        .map((e) => ({
          id: e.id,
          version: e.version,
          isDeleted: e.isDeleted,
          locked: e.locked,
          x: e.x,
          y: e.y,
          w: e.width,
          h: e.height,
        })),
    tutorSummary: () => {
      const t = b.tutorElements();
      return {
        count: t.length,
        locked: t.filter((e) => e.locked).length,
        deleted: t.filter((e) => e.isDeleted).length,
        kinds: [...new Set(t.map((e) => e.type))],
      };
    },
    strokes: () => freedraws().map(strokeInfo),
    lastStroke: () => {
      const s = freedraws().at(-1);
      return s ? strokeInfo(s) : null;
    },
    setTool: (type: 'freedraw' | 'eraser' | 'selection') => api.setActiveTool({ type }),
    /** Fit all content into the viewport with room for the toolbars (for screenshots). */
    fit: () =>
      api.scrollToContent(undefined, {
        fitToViewport: true,
        viewportZoomFactor: 0.8,
        animate: false,
      }),
    tool: () => api.getAppState().activeTool.type,
    setPenAddon: (on: boolean) => pen.setEnabled(on),
    penStats: () => ({ ...pen.stats }),
    resetStats: () => pen.reset(),
    guardRestores: () => b.guardRestores,
    /** Tutor adds a formula mid-session (not undoable). */
    addTutorText: (text: string) => {
      const id = b.tutor.add({ frameId: step, element: { text, latex: true } }).id;
      b.sync();
      return id;
    },
    /** Student-side "Unlock all"-like change recorded in history; the guard must revert it. */
    attackUnlock: () => {
      api.updateScene({
        elements: api
          .getSceneElementsIncludingDeleted()
          .map((e) => (isTutor(e) ? newElementWith(e, { locked: false, isDeleted: true }) : e)),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      return b.tutorElements().filter((e) => e.locked && !e.isDeleted).length;
    },
    animate: (mode: AnimationMode, loop = true) => {
      stopAnim?.();
      stopAnim = b.animate(curve, 0, 20, 1200, mode, loop);
    },
    stopAnimation: () => {
      stopAnim?.();
      stopAnim = null;
    },
    demoShift: () => {
      stopAnim?.();
      stopAnim = b.animate(
        curve,
        b.tutor.shifts.get(curve) ?? 0,
        (b.tutor.shifts.get(curve) ?? 0) > 10 ? 0 : 20,
        1200,
        'scene',
        false,
      );
    },
    /** Cost of one scene-replacing frame (updateScene + guard), measured synchronously. */
    measureUpdateScene: (n = 60) => {
      updateSceneMs = [];
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        b.setCurveShift(curve, (i % 20) + 0.5);
        updateSceneMs.push(performance.now() - t0);
      }
      const s = [...updateSceneMs].sort((x, y) => x - y);
      return {
        n,
        p50Ms: Math.round(s[Math.floor(n / 2)]! * 100) / 100,
        p95Ms: Math.round(s[Math.floor(n * 0.95)]! * 100) / 100,
      };
    },
    meterStart: () => m.start(),
    meterStop: () => m.stop(),
    setTheme: (t: 'light' | 'dark') => ui.setTheme(t),
    snapshot: (frameId: string) => b.snapshotFrame(frameId),
    /** Regions (frame-relative scene px) of the formula and the curve inside the step frame. */
    regions: (): Region[] => {
      const s = b.scene();
      const fr = s.frames[step]!;
      const rel = (kind: string, id: string) => {
        const r = s.items[id]!;
        return { kind, x: r.x - fr.x, y: r.y - fr.y, w: r.w, h: r.h };
      };
      return [rel('formula', formula), rel('curve', curve)];
    },
    /** Share of "ink" (non-background) pixels per region and in the whole PNG. */
    analyse: async (b64: string, regions: Region[], scale = 2) => {
      const bmp = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${b64}`)).blob(),
      );
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      const ink = (x: number, y: number, w: number, h: number) => {
        const d = ctx.getImageData(x, y, Math.max(1, w), Math.max(1, h)).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! < 600) n++;
        return Math.round((n / (d.length / 4)) * 10000) / 10000;
      };
      return {
        size: [bmp.width, bmp.height],
        whole: ink(0, 0, bmp.width, bmp.height),
        regions: regions.map((r) => ({
          ...r,
          ink: ink(
            Math.round(r.x * scale),
            Math.round(r.y * scale),
            Math.round(r.w * scale),
            Math.round(r.h * scale),
          ),
        })),
      };
    },
  };
  window.boardSpike = rt;
  return rt;
}

export type BoardSpikeRuntime = ReturnType<typeof installRuntime>;

declare global {
  interface Window {
    boardSpike?: BoardSpikeRuntime;
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
