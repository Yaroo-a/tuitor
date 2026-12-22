// Self-test page: the real <Board/> plus `window.boardTest` hooks for the offscreen Electron
// driver (selftest/main.cjs). Demo content goes through the validated BoardApi, exactly as the
// MCP server will call it.
import { sceneCoordsToViewportCoords, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type {
  ExcalidrawFreeDrawElement,
  ExcalidrawLinearElement,
} from '@excalidraw/excalidraw/element/types';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Board,
  curveElementIds,
  formulaShifts,
  isBoardApiError,
  linearElementGeometry,
  plotArea,
  semanticKey,
  seriesLabelOffset,
  seriesPointsInPlot,
  type BoardHandle,
} from '../src/index';

// Every CSP violation of the page (a blocked load is an attempted load that never reaches the
// network layer, so `onBeforeRequest` in main.cjs cannot see it).
const cspViolations: { directive: string; blockedURI: string; source: string; sample: string }[] =
  [];
document.addEventListener('securitypolicyviolation', (e) => {
  cspViolations.push({
    directive: e.effectiveDirective,
    blockedURI: e.blockedURI,
    source: `${e.sourceFile.replace(/^.*\//, '')}:${e.lineNumber}:${e.columnNumber}`,
    sample: e.sample,
  });
});

let handle: BoardHandle | null = null;
const ids: Record<string, string> = {};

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

const visible = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
};

async function setup(h: BoardHandle) {
  instrumentShift(h);
  const { api } = h;
  ids.step = (await api.add({ element: { frame: 'Крок 2: зсув попиту' } })).id;
  ids.formula = (
    await api.add({
      frameId: ids.step,
      element: { text: "P = a - bQ,\\quad a\\uparrow\\ \\Rightarrow\\ D \\to D'", latex: true },
    })
  ).id;
  ids.note = (
    await api.add({
      frameId: ids.step,
      element: { text: 'Попит зростає: крива зсувається праворуч. Що станеться з ціною?' },
    })
  ).id;
  ids.answer = (
    await api.add({ frameId: ids.step, element: { answer: 'mt-2', check: 'freehand' } })
  ).id;
  h.excalidraw.scrollToContent(undefined, {
    fitToViewport: true,
    viewportZoomFactor: 0.8,
    animate: false,
  });
  handle = h;
}

const H = () => {
  if (!handle) throw new Error('board not ready');
  return handle;
};

const freedraws = () =>
  H()
    .excalidraw.getSceneElements()
    .filter((e) => e.type === 'freedraw') as unknown as ExcalidrawFreeDrawElement[];

const strokeInfo = (e: ExcalidrawFreeDrawElement) => ({
  id: e.id,
  points: e.points.length,
  simulatePressure: e.simulatePressure,
  pressures: stats(e.pressures),
  frameId: e.frameId,
  bbox: { x: e.x, y: e.y, w: e.width, h: e.height },
  backtracks: (e.points as readonly (readonly [number, number])[]).filter(
    (p, i, all) => i > 0 && p[0] < all[i - 1]![0] - 0.5,
  ).length,
});

// Time spent inside rAF callbacks per frame (Excalidraw renders its canvases in rAF; the curve
// animator ticks in rAF), and inside `setCurveShift` alone: tells main-thread cost apart from
// compositor/offscreen-capture stalls (ADR 0005, BOARD-05 fps investigation).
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
let shiftWork: number[] = [];

function quantile(xs: readonly number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 100) / 100;
}

function createFrameMeter() {
  let times: number[] = [];
  let gen = 0;
  let longTasks: number[] = [];
  const po =
    typeof PerformanceObserver === 'function'
      ? new PerformanceObserver((list) => {
          for (const e of list.getEntries()) longTasks.push(e.duration);
        })
      : null;
  const loop = (g: number) => (t: number) => {
    if (g !== gen) return;
    times.push(t);
    requestAnimationFrame(loop(g));
  };
  return {
    start() {
      times = [];
      longTasks = [];
      shiftWork = [];
      rafWork.clear();
      po?.observe({ type: 'longtask', buffered: false });
      requestAnimationFrame(loop(++gen));
    },
    stop() {
      gen++;
      po?.disconnect();
      const work = times.map((t) => rafWork.get(t) ?? 0);
      rafWork.clear();
      const d = times.slice(1).map((t, i) => t - times[i]!);
      const span = times.length > 1 ? times.at(-1)! - times[0]! : 0;
      const q1 = (xs: readonly number[], p: number) => {
        const v = quantile(xs, p);
        return v === null ? null : Math.round(v * 10) / 10;
      };
      return {
        frames: d.length,
        fps: span ? Math.round((d.length / span) * 10000) / 10 : 0,
        p50Ms: q1(d, 0.5),
        p95Ms: q1(d, 0.95),
        maxMs: q1(d, 1),
        over20ms: d.filter((x) => x > 20).length,
        over33ms: d.filter((x) => x > 33).length,
        longTasks: longTasks.length,
        rafWorkP50Ms: quantile(work, 0.5),
        rafWorkP95Ms: quantile(work, 0.95),
        rafWorkMaxMs: quantile(work, 1),
        shiftCalls: shiftWork.length,
        shiftWorkP50Ms: quantile(shiftWork, 0.5),
        shiftWorkP95Ms: quantile(shiftWork, 0.95),
        shiftWorkMaxMs: quantile(shiftWork, 1),
      };
    },
  };
}

/** Times every `setCurveShift` (animation frame → scene update) for the frame meter. */
function instrumentShift(h: BoardHandle) {
  const c = h.controller;
  const original = c.setCurveShift.bind(c);
  c.setCurveShift = (curveId: string, shift: number) => {
    const s = performance.now();
    try {
      original(curveId, shift);
    } finally {
      shiftWork.push(performance.now() - s);
    }
  };
}

const meter = createFrameMeter();

const curveElements = (curveId: string) =>
  H()
    .controller.tutorElements()
    .filter((e) => e.customData?.boardId === curveId);

const curveMatchesShift = (curveId: string, targetShift: number, eps = 1e-3): boolean => {
  const c = H().controller;
  const el = c.doc.get(curveId);
  if (!el || !('curve' in el.primitive)) return false;
  const def = c.catalog.get(el.primitive.curve);
  const rect = c.scene().items[curveId];
  if (!def || !rect) return false;

  const plot = plotArea({ x: 0, y: 0, w: rect.w, h: rect.h });
  const all = H().excalidraw.getSceneElements();
  for (let i = 0; i < def.series.length; i++) {
    const series = def.series[i]!;
    if (!formulaShifts(series.formula)) continue;
    const pts = seriesPointsInPlot(def, series, targetShift, plot);
    if (pts.length >= 2) {
      const lineId = curveElementIds.seriesLine(curveId, series.id);
      const live = all.find((e) => e.id === lineId) as ExcalidrawLinearElement | undefined;
      if (!live) return false;
      const expected = linearElementGeometry(pts, rect.x, rect.y);
      if (
        Math.abs(live.x - expected.x) > eps ||
        Math.abs(live.y - expected.y) > eps ||
        Math.abs(live.width - expected.width) > eps ||
        Math.abs(live.height - expected.height) > eps ||
        live.points.length !== expected.points.length
      ) {
        return false;
      }
      const livePoints = live.points as unknown as readonly (readonly [number, number])[];
      for (let j = 0; j < expected.points.length; j++) {
        const lp = livePoints[j]!;
        const ep = expected.points[j]!;
        if (Math.abs(lp[0] - ep[0]) > eps || Math.abs(lp[1] - ep[1]) > eps) return false;
      }
    }
    if (series.label.trim().length > 0) {
      const labelId = curveElementIds.seriesLabel(curveId, series.id);
      const liveLabel = all.find((e) => e.id === labelId);
      if (!liveLabel) return false;
      const pos = seriesLabelOffset(pts, plot, i);
      if (
        Math.abs(liveLabel.x - (rect.x + pos.x)) > eps ||
        Math.abs(liveLabel.y - (rect.y + pos.y)) > eps
      ) {
        return false;
      }
    }
  }
  return true;
};

async function errorCode(p: Promise<unknown>) {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return isBoardApiError(e) ? e.code : `untyped: ${String(e)}`;
  }
}

const rt = {
  ready: () =>
    handle !== null &&
    H().controller.tutorElements().length > 0 &&
    document.fonts.status === 'loaded',
  ids: () => ids,
  cspViolations: () => [...cspViolations],
  env: () => {
    const st = H().excalidraw.getAppState();
    return {
      dpr: devicePixelRatio,
      theme: st.theme,
      themeClass: document.querySelector('.excalidraw')?.classList.contains('theme--dark')
        ? 'dark'
        : 'light',
      uiSamples: [...document.querySelectorAll('.App-toolbar [title], .App-toolbar [aria-label]')]
        .slice(0, 6)
        .map((n) => n.getAttribute('title') ?? n.getAttribute('aria-label')),
      fonts: [
        ...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family)),
      ],
      fontResources: performance
        .getEntriesByType('resource')
        .filter((r) => r.name.includes('.woff2'))
        .map((r) => r.name.replace(/^.*\/fonts\//, 'fonts/')),
    };
  },
  /** Viewport (CSS px) rect of a scene element. */
  rect: (id: string) => {
    const st = H().excalidraw.getAppState();
    const f = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === id);
    if (!f) return null;
    const a = sceneCoordsToViewportCoords({ sceneX: f.x, sceneY: f.y }, st);
    const z = sceneCoordsToViewportCoords({ sceneX: f.x + f.width, sceneY: f.y + f.height }, st);
    return { x: a.x, y: a.y, w: z.x - a.x, h: z.y - a.y };
  },
  viewport: () => ({ w: innerWidth, h: innerHeight }),
  /** A viewport point on the bare canvas: no UI over it, no scene element under it. */
  emptyPoint: () => {
    const st = H().excalidraw.getAppState();
    const els = H().excalidraw.getSceneElements();
    for (let y = Math.round(innerHeight * 0.3); y < innerHeight * 0.85; y += 40) {
      for (let x = Math.round(innerWidth * 0.3); x < innerWidth * 0.9; x += 40) {
        const hit = document.elementFromPoint(x, y);
        if (!hit?.classList.contains('interactive')) continue;
        const s = viewportCoordsToSceneCoords({ clientX: x, clientY: y }, st);
        const pad = 20;
        if (
          els.some(
            (e) =>
              s.x > e.x - pad &&
              s.x < e.x + e.width + pad &&
              s.y > e.y - pad &&
              s.y < e.y + e.height + pad,
          )
        )
          continue;
        return { x, y };
      }
    }
    return null;
  },
  /** Center the view on an element (the left properties island must not cover it). */
  focus: (id: string) => {
    const el = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === id);
    if (el) H().excalidraw.scrollToContent(el, { animate: false });
  },
  /** Semantic state of the tutor layer (what the student sees), independent of versions. */
  tutor: () =>
    H()
      .controller.tutorElements()
      .map((e) => semanticKey(e))
      .sort(),
  tutorSummary: () => {
    const t = H().controller.tutorElements();
    return {
      count: t.length,
      locked: t.filter((e) => e.locked).length,
      deleted: t.filter((e) => e.isDeleted).length,
      kinds: [...new Set(t.map((e) => e.type))].sort(),
      ids: t.map((e) => e.id).sort(),
    };
  },
  strokes: () => freedraws().map(strokeInfo),
  lastStroke: () => {
    const s = freedraws().at(-1);
    return s ? strokeInfo(s) : null;
  },
  setTool: (type: 'freedraw' | 'eraser' | 'selection') => H().excalidraw.setActiveTool({ type }),
  tool: () => H().excalidraw.getAppState().activeTool.type,
  setPenAddon: (on: boolean) => H().pen.setEnabled(on),
  penStats: () => ({ ...H().pen.stats }),
  resetPen: () => H().pen.reset(),
  guardStats: () => ({ ...H().controller.guardStats }),
  fit: () =>
    H().excalidraw.scrollToContent(undefined, {
      fitToViewport: true,
      viewportZoomFactor: 0.8,
      animate: false,
    }),
  /** Negative and positive BoardApi calls, through the real facade. */
  apiProbe: async () => {
    const { api } = H();
    const series = await errorCode(
      api.add({
        frameId: ids.step!,
        element: { series: 'inflation', country: 'UA', years: [2015, 2025] },
      }),
    );
    const unknownCurve = await errorCode(
      api.add({ frameId: ids.step!, element: { curve: 'nonexistent-curve' } }),
    );
    const coords = await errorCode(
      api.add({ frameId: ids.step!, element: { text: 'a', x: 1, y: 2 } as never }),
    );
    const annotate = await errorCode(api.annotate({ annotate: ids.formula!, kind: 'arrow' }));
    const kind = await errorCode(api.update({ id: ids.note!, element: { frame: 'x' } }));
    let badLatexId = '';
    const badLatex = await errorCode(
      api.add({ frameId: ids.step!, element: { text: '\\frac{', latex: true } }).then((r) => {
        badLatexId = r.id;
      }),
    );
    const badLatexEl = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === badLatexId) as { type?: string; text?: string } | undefined;
    const badLatexWarning = H()
      .controller.scene()
      .warnings.some((w) => w.id === badLatexId && w.kind === 'latex_error');
    const missing = await errorCode(api.snapshotFrame({ frameId: 'nope' }));
    const before = H().controller.tutorElements().length;
    const update = await errorCode(
      api.update({
        id: ids.note!,
        element: { text: 'Попит зростає: крива зсувається праворуч. Ціна?' },
      }),
    );
    const note = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === ids.note) as { text?: string } | undefined;
    return {
      series,
      unknownCurve,
      coords,
      annotate,
      kind,
      badLatex,
      badLatexType: badLatexEl?.type,
      badLatexText: badLatexEl?.text,
      badLatexWarning,
      missing,
      update,
      updatedText: note?.text,
      before,
      after: H().controller.tutorElements().length,
    };
  },
  /** Tutor adds a formula mid-session (not undoable by the student). */
  addTutorFormula: async (tex: string) =>
    (await H().api.add({ frameId: ids.step!, element: { text: tex, latex: true } })).id,
  /** Add a curve primitive via BoardApi and return its contract id. */
  addCurve: async (curve: string, shift?: { from: number; to: number }) => {
    const res = await H().api.add({
      frameId: ids.step!,
      element: shift ? { curve, shift } : { curve },
    });
    ids.curve = res.id;
    return res.id;
  },
  replayCurve: (curveId: string) => H().api.replay(curveId),
  isCurveAnimating: (curveId: string) => H().controller.isAnimating(curveId),
  curveShift: (curveId: string) => H().controller.curveShift(curveId) ?? null,
  curveSummary: (curveId: string) => {
    const els = curveElements(curveId);
    return {
      count: els.length,
      locked: els.filter((e) => e.locked).length,
      deleted: els.filter((e) => e.isDeleted).length,
      kinds: [...new Set(els.map((e) => e.type))].sort(),
    };
  },
  curveTutor: (curveId: string) =>
    curveElements(curveId)
      .map((e) => semanticKey(e))
      .sort(),
  curveState: (curveId: string, targetShift?: number) => {
    const c = H().controller;
    const el = c.doc.get(curveId);
    const def = el && 'curve' in el.primitive ? c.catalog.get(el.primitive.curve) : undefined;
    const firstShifting = def?.series.find((s) => formulaShifts(s.formula));
    const lineId = firstShifting ? curveElementIds.seriesLine(curveId, firstShifting.id) : null;
    const live = lineId
      ? (H()
          .excalidraw.getSceneElements()
          .find((e) => e.id === lineId) as ExcalidrawLinearElement | undefined)
      : undefined;
    return {
      shift: c.curveShift(curveId) ?? null,
      animating: c.isAnimating(curveId),
      matchesTarget: targetShift !== undefined ? curveMatchesShift(curveId, targetShift) : null,
      line: live
        ? {
            x: live.x,
            y: live.y,
            width: live.width,
            height: live.height,
            pointsCount: live.points.length,
          }
        : null,
    };
  },
  curveRect: (curveId: string) => {
    const r = H().controller.scene().items[curveId];
    if (!r) return null;
    const st = H().excalidraw.getAppState();
    const a = sceneCoordsToViewportCoords({ sceneX: r.x, sceneY: r.y }, st);
    const z = sceneCoordsToViewportCoords({ sceneX: r.x + r.w, sceneY: r.y + r.h }, st);
    return { x: a.x, y: a.y, w: z.x - a.x, h: z.y - a.y };
  },
  focusCurve: (curveId: string) => {
    const els = curveElements(curveId);
    if (els.length > 0) H().excalidraw.scrollToContent(els, { animate: false });
  },
  meterStart: () => meter.start(),
  meterStop: () => meter.stop(),
  /** UI audit for QUESTIONS п.19: external links, library, help, embeds. */
  ui: () => {
    const links = [...document.querySelectorAll('a[href]')]
      .filter((a) => /^https?:/i.test(a.getAttribute('href') ?? '') && visible(a))
      .map((a) => a.getAttribute('href'));
    const q = (sel: string) => [...document.querySelectorAll(sel)].some(visible);
    return {
      externalLinks: links,
      libraryTrigger: q('.default-sidebar-trigger'),
      libraryPanel: q('.layer-ui__library'),
      helpButton: q('.help-icon'),
      helpDialog: q('.HelpDialog'),
      embeddableTool: q('[data-testid="toolbar-embeddable"]'),
      extraToolsOpen: q('.App-toolbar__extra-tools-dropdown'),
      menuItems: [
        ...document.querySelectorAll(
          '.main-menu .dropdown-menu-item, .dropdown-menu .dropdown-menu-item',
        ),
      ]
        .filter(visible)
        .map((n) => n.textContent?.trim()),
      contextMenu: [...document.querySelectorAll('.context-menu .context-menu-item__label')].map(
        (n) => n.textContent?.trim(),
      ),
      openSidebar: H().excalidraw.getAppState().openSidebar,
      openDialog: H().excalidraw.getAppState().openDialog,
    };
  },
  closeDialog: () => H().excalidraw.updateScene({ appState: { openDialog: null } }),
  /** Center (viewport px) of a visible element matching a selector, optionally by its text. */
  center: (selector: string, text?: string) => {
    const el = [...document.querySelectorAll(selector)].find(
      (n) => visible(n) && (text === undefined || n.textContent?.trim().includes(text)),
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  },
  openLibrary: () =>
    H().excalidraw.updateScene({ appState: { openSidebar: { name: 'default', tab: 'library' } } }),
  snapshot: async (frameId: string) => {
    const t0 = performance.now();
    const s = await H().api.snapshotFrame({ frameId });
    const bmp = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${s.image.data}`)).blob(),
    );
    const f = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === frameId)!;
    return {
      snapshot: s,
      width: bmp.width,
      height: bmp.height,
      frame: { w: f.width, h: f.height },
      ms: Math.round(performance.now() - t0),
    };
  },
  /** Share of "ink" (non-background) pixels, whole PNG and in a frame-relative region. */
  analyse: async (
    b64: string,
    region?: { x: number; y: number; w: number; h: number },
    scale = 2,
  ) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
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
      whole: ink(0, 0, bmp.width, bmp.height),
      region: region
        ? ink(
            Math.round(region.x * scale),
            Math.round(region.y * scale),
            Math.round(region.w * scale),
            Math.round(region.h * scale),
          )
        : null,
    };
  },
  /** Formula rect relative to its frame (scene px), for the snapshot analysis. */
  formulaInFrame: () => {
    const s = H().controller.scene();
    const fr = s.frames[ids.step!]!;
    const r = s.items[ids.formula!]!;
    return { x: r.x - fr.x, y: r.y - fr.y, w: r.w, h: r.h };
  },
};

declare global {
  interface Window {
    boardTest?: typeof rt;
  }
}
window.boardTest = rt;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Board onReady={(h) => void setup(h)} />
  </StrictMode>,
);
