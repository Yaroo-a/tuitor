// Self-test page: the real <Board/> plus `window.boardTest` hooks for the offscreen Electron
// driver (selftest/main.cjs). Demo content goes through the validated BoardApi, exactly as the
// MCP server will call it.
import {
  convertToExcalidrawElements,
  exportToBlob,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type {
  ExcalidrawElement,
  ExcalidrawFreeDrawElement,
  ExcalidrawLinearElement,
  ExcalidrawTextElement,
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { AnswerFramePrimitive, PenColor, Verdict } from '@tutor/contracts';
import { Activity, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Board,
  curveElementIds,
  formulaShifts,
  isBoardApiError,
  isBoardSaveError,
  linearElementGeometry,
  plotArea,
  semanticKey,
  seriesLabelOffset,
  seriesPointsInPlot,
  type AnswerCheckPayload,
  type BoardHandle,
} from '../src/index';

interface ExportStrokeOptions {
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  exportPadding: number;
  mimeType: 'image/png';
  getDimensions: (w: number, h: number) => { width: number; height: number; scale: number };
  appState: Partial<AppState>;
}
const exportBlob = exportToBlob as unknown as (opts: ExportStrokeOptions) => Promise<Blob>;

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

// Pointer capture taken / released anywhere on the page.
const captureLog: { type: 'got' | 'lost'; pointerId: number; tag: string }[] = [];
for (const type of ['got', 'lost'] as const) {
  document.addEventListener(`${type}pointercapture`, (e) => {
    const pe = e;
    captureLog.push({ type, pointerId: pe.pointerId, tag: (pe.target as Element).tagName });
  });
}

// Where the last pen-downs landed: printed when a stroke does not appear.
const pointerLog: { x: number; y: number; type: string; target: string }[] = [];
document.addEventListener(
  'pointerdown',
  (e) => {
    const t = e.target as Element;
    pointerLog.push({
      x: e.clientX,
      y: e.clientY,
      type: e.pointerType,
      target: `${t.tagName}.${String(t.getAttribute('class') ?? '')}`,
    });
  },
  true,
);

let handle: BoardHandle | null = null;
const ids: Record<string, string> = {};
const checkPayloads: AnswerCheckPayload[] = [];
let setPendingFn: (v: boolean) => void = () => {};
let setHostModeFn: (v: boolean) => void = () => {};
let setPenColorFn: (v: PenColor) => void = () => {};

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

// BOARD-12: `?restore=1` is the "application restart": the page opens with the save its previous
// load left behind and restores it straight from `onReady`, while Excalidraw is still starting.
const SAVE_KEY = 'board-selftest-save';
const restoreMode = new URLSearchParams(location.search).has('restore');
/** `?lang=en`: pictures for the review in English. */
const startInEnglish = new URLSearchParams(location.search).get('lang') === 'en';
let setEnglishFn: (v: boolean) => void = () => {};
const ENGLISH = {
  langCode: 'en',
  labels: {
    answerFrameAria: 'Your answer',
    confidenceGroupLabel: 'Confidence',
    confidence: { confident: 'Sure', unsure: 'Not quite', guessing: 'Guessing' },
    checkButton: 'Check',
  },
  verdictLabels: {
    status: { correct: 'Correct', partial: 'Partly', wrong: 'Not yet' },
    wholeFrameLabel: 'Whole answer',
    moreComments: (n: number) => `More comments: ${n}`,
  },
} as const;
const restoreInfo = { startedWhileLoading: false, done: false, error: '' };

async function setup(h: BoardHandle) {
  instrumentShift(h);
  if (restoreMode) {
    handle = h;
    restoreInfo.startedWhileLoading = h.excalidraw.getAppState().isLoading;
    try {
      await h.restore(sessionStorage.getItem(SAVE_KEY));
      restoreInfo.done = true;
    } catch (e) {
      restoreInfo.error = String(e);
    }
    return;
  }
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

let inkObjects: readonly unknown[] = [];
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

/**
 * Both layers bottom to top: tutor by meaning, student field by field, without the bookkeeping
 * Excalidraw renews when it loads a scene.
 */
const layers = () =>
  H()
    .excalidraw.getSceneElements()
    .map((e) => {
      if (e.customData?.author === 'tutor') return semanticKey(e);
      const { index: _i, version: _v, versionNonce: _n, updated: _u, ...rest } = e;
      return JSON.stringify(rest, Object.keys(rest).sort());
    });

const round = (ms: number) => Math.round(ms * 10) / 10;
const nextFrames = (n: number) =>
  new Promise<void>((done) => {
    const tick = (left: number) => (left ? requestAnimationFrame(() => tick(left - 1)) : done());
    tick(n);
  });

/** JSON of a save regardless of the order of keys. */
const sameData = (a: string, b: string) => {
  const sorted = (text: string) =>
    JSON.stringify(JSON.parse(text), (_key, value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)))
        : value,
    );
  return sorted(a) === sorted(b);
};

const rt = {
  // BOARD-12 save/restore hooks.
  /** A second board through StrictMode, hiding, showing and unmounting (real Excalidraw). */
  boardLife: async () => {
    const json = H().serialize().json;
    const box = document.body.appendChild(document.createElement('div'));
    box.style.cssText = 'position:fixed;inset:0;z-index:10;background:#fff';
    const root = createRoot(box);
    const timeout = async <T,>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_r, reject) =>
          setTimeout(() => reject(new Error('board life: timeout')), 10_000),
        ),
      ]);
    const look = (h: BoardHandle) => {
      const unsaved = h.hasUnsavedChanges();
      try {
        const save = h.serialize().json;
        return { unsaved, save: sameData(save, json) ? 'same' : 'different' };
      } catch (e) {
        return { unsaved, save: isBoardSaveError(e) ? e.code : String(e) };
      }
    };
    const show = (mode: 'visible' | 'hidden', onReady: (h: BoardHandle) => void) =>
      root.render(
        <StrictMode>
          <Activity mode={mode}>
            <Board onReady={onReady} />
          </Activity>
        </StrictMode>,
      );
    let onReady: (h: BoardHandle) => void = () => {};
    const ready = new Promise<BoardHandle>((resolve) => (onReady = resolve));
    try {
      show('visible', onReady);
      const h = await timeout(ready);
      const starting = look(h);
      await timeout(h.restore(json));
      const restored = look(h);
      await nextFrames(3);
      const drawn = look(h);
      show('hidden', onReady);
      await nextFrames(3);
      const hidden = look(h);
      show('visible', onReady);
      await new Promise((r) => setTimeout(r, 500));
      const shown = look(h);
      root.unmount();
      const unmounted = look(h);
      return { starting, restored, drawn, hidden, shown, unmounted };
    } finally {
      root.unmount();
      box.remove();
    }
  },
  restoreInfo: () => ({ ...restoreInfo, shiftCalls: shiftWork.length }),
  layers,
  unsaved: () => H().hasUnsavedChanges(),
  /** Leave the save for the next load of the page. */
  saveForRestart: () => {
    const { json, skipped, revision } = H().serialize();
    sessionStorage.setItem(SAVE_KEY, json);
    H().markSaved(revision);
    return { json, skipped };
  },
  saveJson: () => H().serialize().json,
  restoreError: async (json: string) => {
    try {
      await H().restore(json);
      return 'ok';
    } catch (e) {
      return isBoardSaveError(e) ? e.code : `untyped: ${String(e)}`;
    }
  },
  /** A grouped pair, a labelled box and an image, one of them sent below the tutor layer. */
  addStudentVariety: () => {
    const built = convertToExcalidrawElements([
      { type: 'rectangle', x: -400, y: 0, width: 160, height: 80, label: { text: 'попит' } },
      { type: 'ellipse', x: -400, y: 120, width: 60, height: 60, groupIds: ['g1'] },
      { type: 'diamond', x: -320, y: 120, width: 60, height: 60, groupIds: ['g1'] },
      {
        type: 'image',
        x: -400,
        y: 220,
        width: 80,
        height: 80,
        fileId: 'selftest-photo' as never,
        status: 'saved',
      },
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 4);
    H().excalidraw.addFiles([
      {
        id: 'selftest-photo' as never,
        mimeType: 'image/png',
        dataURL: canvas.toDataURL('image/png') as never,
        created: 1,
      },
    ]);
    const [first, ...rest] = built;
    H().excalidraw.updateScene({
      elements: [first!, ...H().excalidraw.getSceneElementsIncludingDeleted(), ...rest],
    });
  },
  /** Save and reopen a long lesson; coordinates carry full precision, as at a fractional zoom. */
  bigLesson: async (steps: number, strokes: number, pointsPerStroke: number) => {
    const { api, excalidraw } = H();
    for (let i = 0; i < steps; i++) {
      const frameId = (await api.add({ element: { frame: `Крок ${i + 1}` } })).id;
      await api.add({ frameId, element: { text: `P_{${i}} = a - bQ`, latex: true } });
      await api.add({ frameId, element: { text: 'Попит зростає: що станеться з ціною?' } });
      await api.add({ frameId, element: { curve: 'demand', shift: { from: 0, to: 20 } } });
      await api.add({ frameId, element: { answer: `mt-big-${i}`, check: 'freehand' } });
    }
    await new Promise((r) => setTimeout(r, 900));
    const sample = freedraws().find((e) => !e.simulatePressure)!;
    const ink = Array.from({ length: strokes }, (_, i) => ({
      ...sample,
      id: `big-${i}`,
      frameId: null,
      versionNonce: i + 1,
      x: (i % 40) * 61.803398875,
      y: Math.floor(i / 40) * 61.803398875,
      width: 50,
      height: 50,
      points: Array.from({ length: pointsPerStroke }, (_p, j) => [
        25 + 25 * Math.sin(i + j / 9),
        25 + 25 * Math.cos(i + j / 7),
      ]),
      pressures: Array.from({ length: pointsPerStroke }, (_p, j) => 0.5 + 0.4 * Math.sin(j / 5)),
    })) as unknown as ExcalidrawElement[];
    excalidraw.updateScene({
      elements: [...excalidraw.getSceneElementsIncludingDeleted(), ...ink],
    });
    await nextFrames(3);
    const before = layers();
    const t0 = performance.now();
    const { json } = H().serialize();
    const t1 = performance.now();
    // The next autosave after a tutor command, which copies every element.
    await api.add({ element: { frame: 'Далі' } });
    const t1b = performance.now();
    H().serialize();
    const t2 = performance.now();
    for (let i = 0; i < 20; i++) H().controller.trackChanges();
    const t3 = performance.now();
    await H().restore(json);
    const t4 = performance.now();
    await nextFrames(2);
    const t5 = performance.now();
    const after = layers();
    return {
      elements: before.length,
      strokes,
      pointsPerStroke,
      megabytes: Math.round((new Blob([json]).size / 1e6) * 100) / 100,
      firstSerializeMs: round(t1 - t0),
      nextSerializeMs: round(t2 - t1b),
      trackChangesMs: Math.round(((t3 - t2) / 20) * 1000) / 1000,
      restoreMs: round(t4 - t3),
      firstFramesMs: round(t5 - t4),
      identical: before.length === after.length && before.every((e, i) => e === after[i]),
    };
  },
  ready: () =>
    handle !== null &&
    (!restoreMode || restoreInfo.done) &&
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
  focusAll: (idList: string[]) => {
    const els = H()
      .excalidraw.getSceneElements()
      .filter((e) => idList.includes(e.id));
    H().excalidraw.scrollToContent(els, { animate: false });
  },
  setTool: (type: 'freedraw' | 'eraser' | 'selection' | 'hand' | 'rectangle' | 'text') =>
    H().excalidraw.setActiveTool({ type }),
  tool: () => H().excalidraw.getAppState().activeTool.type,
  // BOARD-20: tools stay selected, arrows, stroke widths.
  toolButton: (type: string) => {
    const input = document.querySelector(`[data-testid="toolbar-${type}"]`);
    const r = input?.closest('.ToolIcon')?.getBoundingClientRect();
    return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null;
  },
  arrows: () => {
    const st = H().excalidraw.getAppState();
    return H()
      .excalidraw.getSceneElements()
      .filter((e): e is typeof e & ExcalidrawLinearElement => e.type === 'arrow')
      .map((e) => {
        const [dx, dy] = (e.points as readonly (readonly [number, number])[]).at(-1)!;
        const at = (k: number) => ({
          x: Math.round((e.x + dx * k + st.scrollX) * st.zoom.value + st.offsetLeft),
          y: Math.round((e.y + dy * k + st.scrollY) * st.zoom.value + st.offsetTop),
        });
        return {
          id: e.id,
          x: e.x,
          y: e.y,
          points: e.points.length,
          size: [Math.round(dx), Math.round(dy)],
          from: at(0),
          middle: at(0.5),
          to: at(1),
          strokeWidth: e.strokeWidth,
          bound: [e.startBinding?.elementId ?? null, e.endBinding?.elementId ?? null],
        };
      });
  },
  /** The eraser button of a pen: CDP cannot press it, so the events are made in the page. */
  eraserButton: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const canvas = document.querySelector('.excalidraw__canvas.interactive')!;
    // The browser knows no pointer 77 to capture.
    canvas.setPointerCapture = () => {};
    const fire = (type: string, x: number, y: number, button: number, buttons: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: 'pen',
          clientX: x,
          clientY: y,
          pressure: buttons ? 0.5 : 0,
          button,
          buttons,
        }),
      );
    fire('pointerdown', from.x, from.y, 5, 32);
    await nextFrames(2);
    const during = H().excalidraw.getAppState().activeTool.type;
    for (let i = 1; i <= 8; i++) {
      const k = i / 8;
      fire('pointermove', from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k, -1, 32);
      await nextFrames(1);
    }
    fire('pointerup', to.x, to.y, 5, 0);
    delete (canvas as Partial<Element>).setPointerCapture;
    await nextFrames(3);
    return { during, after: H().excalidraw.getAppState().activeTool.type };
  },
  widthButtons: () =>
    ['thin', 'bold', 'extraBold'].map((name) => {
      const input = document.querySelector<HTMLInputElement>(`[data-testid="strokeWidth-${name}"]`);
      return { name, there: input !== null, checked: input?.checked ?? false };
    }),
  strokeWidth: () => H().excalidraw.getAppState().currentItemStrokeWidth,
  /** «P = 14» written small with old widths (first row) and new ones, in an answer frame. */
  widthSheet: async (rows: number[][]) => {
    const step = (await H().api.add({ element: { frame: 'Товщина ліній' } })).id;
    const id = (
      await H().api.add({ frameId: step, element: { answer: 'mt-widths', check: 'freehand' } })
    ).id;
    const f = H().controller.scene().frames[id]!;
    const glyphs = [
      [
        [0, 24],
        [0, 0],
        [10, 1],
        [13, 7],
        [9, 12],
        [0, 13],
      ],
      [
        [22, 9],
        [34, 9],
      ],
      [
        [22, 15],
        [34, 15],
      ],
      [
        [44, 6],
        [50, 0],
        [50, 24],
      ],
      [
        [68, 24],
        [68, 0],
        [58, 16],
        [74, 16],
      ],
    ];
    const sample = freedraws().find((e) => !e.simulatePressure)!;
    const ink = rows.flatMap((widths, row) =>
      widths.flatMap((strokeWidth, col) =>
        glyphs.map((g, i) => {
          const points = g.slice(1).flatMap((b, k) => {
            const a = g[k]!;
            return Array.from({ length: 8 }, (_, j) => [
              a[0]! - g[0]![0]! + ((b[0]! - a[0]!) * (j + (k ? 1 : 0))) / (k ? 8 : 7),
              a[1]! - g[0]![1]! + ((b[1]! - a[1]!) * (j + (k ? 1 : 0))) / (k ? 8 : 7),
            ]);
          });
          return {
            ...sample,
            id: `width-${id}-${row}-${col}-${i}`,
            frameId: id,
            strokeWidth,
            x: f.x + 40 + col * 140 + g[0]![0]!,
            y: f.y + 50 + row * 70 + g[0]![1]!,
            width: 20,
            height: 24,
            points,
            pressures: points.map((_, j) => 0.35 + 0.15 * Math.sin(j / 4)),
          };
        }),
      ),
    ) as unknown as ExcalidrawElement[];
    H().excalidraw.updateScene({
      elements: [...H().excalidraw.getSceneElementsIncludingDeleted(), ...ink],
    });
    await nextFrames(3);
    return id;
  },
  inkWidths: (frameId: string) =>
    freedraws()
      .filter((e) => e.frameId === frameId)
      .map((e) => e.strokeWidth),
  /** Zoom 1, to the right of everything on the board. */
  emptyView: () => {
    const right = Math.max(
      ...H()
        .excalidraw.getSceneElements()
        .map((e) => e.x + e.width),
    );
    H().excalidraw.updateScene({
      appState: { zoom: { value: 1 } as AppState['zoom'], scrollX: -right - 200, scrollY: 0 },
    });
  },
  hintVisible: () => {
    const hint = document.querySelector('.HintViewer');
    return hint !== null && visible(hint);
  },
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
    let badLatexWarningCode: string | null = null;
    let badLatexWarningMessage: string | null = null;
    const badLatex = await errorCode(
      api.add({ frameId: ids.step!, element: { text: '\\frac{', latex: true } }).then((r) => {
        badLatexId = r.id;
        badLatexWarningCode = r.warning?.code ?? null;
        badLatexWarningMessage = r.warning?.message ?? null;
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
      badLatexWarningCode,
      badLatexWarningMessage,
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
  /** Rasterise a single freedraw stroke to a white-background PNG (×2) via Excalidraw's renderer. */
  exportStrokePng: async (strokeId: string, padding = 20) => {
    const el = freedraws().find((e) => e.id === strokeId);
    if (!el) throw new Error(`stroke not found: ${strokeId}`);
    const standalone: ExcalidrawFreeDrawElement = { ...el, frameId: null };
    const scale = 2;
    const blob = await exportBlob({
      elements: [standalone],
      files: H().excalidraw.getFiles(),
      exportPadding: padding,
      mimeType: 'image/png',
      getDimensions: (w: number, h: number) => ({
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
        scale,
      }),
      appState: {
        exportBackground: true,
        viewBackgroundColor: '#ffffff',
        exportWithDarkMode: false,
      },
    });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { data: btoa(bin), scale };
  },
  /**
   * Measure vertical pixel thickness of a horizontal dark-on-white stroke PNG at several
   * fractional positions along its horizontal ink span `[xMin, xMax]`. Uses darkness-weighted
   * ink coverage averaged across a 3-column window for sub-pixel precision, and also reports
   * integer binary pixel counts (`r + g + b < 600`).
   */
  measureStrokeWidth: async (
    b64: string,
    fractions: readonly number[] = [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92],
  ) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, bmp.width, bmp.height);
    const sumAt = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return data[i]! + data[i + 1]! + data[i + 2]!;
    };
    let xMin = width;
    let xMax = -1;
    let minSum = 765;
    for (let x = 0; x < width; x++) {
      let hasInk = false;
      for (let y = 0; y < height; y++) {
        const s = sumAt(x, y);
        if (s < minSum) minSum = s;
        if (s < 600) hasInk = true;
      }
      if (hasInk) {
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
      }
    }
    const bgSum = 765;
    const denom = Math.max(1, bgSum - minSum);
    const colThickness = (x: number) => {
      let cov = 0;
      let bin = 0;
      for (let y = 0; y < height; y++) {
        const s = sumAt(x, y);
        if (s < 600) bin++;
        const alpha = (bgSum - s) / denom;
        if (alpha > 0.02) cov += Math.min(1, alpha);
      }
      return { cov, bin };
    };
    const span = Math.max(0, xMax - xMin);
    const samples = fractions.map((f) => {
      const cx = Math.round(xMin + f * span);
      let covSum = 0;
      let binSum = 0;
      let cols = 0;
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx;
        if (x < 0 || x >= width) continue;
        const t = colThickness(x);
        covSum += t.cov;
        binSum += t.bin;
        cols++;
      }
      return {
        f,
        x: cx,
        widthPx: cols ? Math.round((covSum / cols) * 100) / 100 : 0,
        binaryPx: cols ? Math.round((binSum / cols) * 100) / 100 : 0,
      };
    });
    const widths = samples.map((s) => s.widthPx);
    const min = widths.length ? Math.min(...widths) : 0;
    const max = widths.length ? Math.max(...widths) : 0;
    const ratio = min > 0 ? Math.round((max / min) * 100) / 100 : null;
    return {
      pngWidth: width,
      pngHeight: height,
      inkSpanPx: span,
      xMin,
      xMax,
      samples,
      min,
      max,
      ratio,
    };
  },
  /** Formula rect relative to its frame (scene px), for the snapshot analysis. */
  formulaInFrame: () => {
    const s = H().controller.scene();
    const fr = s.frames[ids.step!]!;
    const r = s.items[ids.formula!]!;
    return { x: r.x - fr.x, y: r.y - fr.y, w: r.w, h: r.h };
  },
  // BOARD-06 answer-frame overlay, check payloads, pending flag, and snapshot isolation hooks.
  checkPayloads: () => [...checkPayloads],
  clearCheckPayloads: () => {
    checkPayloads.length = 0;
  },
  setPending: (v: boolean) => setPendingFn(v),
  setHostMode: (v: boolean) => setHostModeFn(v),
  submitCheck: (frameId?: string) => H().submitCheck(frameId),
  submitCheckWithConfidence: (
    frameId: string | undefined,
    confidence: 'confident' | 'unsure' | 'guessing',
  ) => H().submitCheck(frameId, { confidence }),
  answerStatus: (frameId?: string) => H().answerStatus(frameId),
  addTutorFrame: async (title: string) => (await H().api.add({ element: { frame: title } })).id,
  addDiagramTo: async (frameId: string, blocks: string[], arrows: [number, number, string?][]) =>
    (
      await H().api.add({
        frameId,
        element: {
          diagram: 'blocks',
          blocks: blocks.map((label, i) => ({ id: `b${i}`, label })),
          arrows: arrows.map(([from, to, label]) => ({
            from: `b${from}`,
            to: `b${to}`,
            ...(label ? { label } : {}),
          })),
        },
      })
    ).id,
  /** The real text sizes against the boxes the layout reserved with its estimate. */
  diagramFit: (id: string) => {
    const parts = H()
      .excalidraw.getSceneElements()
      .filter((e) => e.id.startsWith(`${id}::`));
    const ctx = document.createElement('canvas').getContext('2d')!;
    const texts = parts.filter((e): e is typeof e & ExcalidrawTextElement => e.type === 'text');
    return {
      parts: parts.length,
      locked: parts.every((e) => e.locked),
      blocks: parts.filter((e) => e.type === 'rectangle').length,
      overflow: texts
        .map((t) => {
          ctx.font = `${t.fontSize}px Excalifont`;
          const real = Math.max(...t.text.split('\n').map((l) => ctx.measureText(l).width));
          return { id: t.id, real: Math.round(real), box: Math.round(t.width) };
        })
        .filter((t) => t.real > t.box),
    };
  },
  /** One Mermaid diagram through the facade, and what it leaves on the board and in the page. */
  mermaid: async (frameId: string, src: string) => {
    const layer = () =>
      JSON.stringify(
        H()
          .controller.tutorElements()
          .map((e) => [e.id, e.x, e.y]),
      );
    const page = () => ({
      body: document.body.childElementCount,
      head: document.head.querySelectorAll('style, script:not([src])').length,
      leftovers: document.querySelectorAll('[id*="mermaid"], .mermaidTooltip, foreignObject')
        .length,
    });
    const before = layer();
    const pageBefore = page();
    const t0 = performance.now();
    let id: string | null = null;
    let error: { code?: string; message?: string; details?: { reason?: string } } | null = null;
    try {
      id = (await H().api.add({ frameId, element: { diagram: 'mermaid', src } })).id;
    } catch (e) {
      error = e as Error;
    }
    const element = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === id);
    const file =
      element?.type === 'image' ? H().excalidraw.getFiles()[element.fileId ?? ''] : undefined;
    const svg = file
      ? new TextDecoder().decode(
          Uint8Array.from(atob(file.dataURL.split(',')[1]!), (c) => c.charCodeAt(0)),
        )
      : '';
    return {
      id,
      size: element ? [Math.round(element.width), Math.round(element.height)] : null,
      locked: element?.locked ?? null,
      code: error ? (error.code ?? 'untyped') : null,
      reason: error?.details?.reason ?? null,
      message: error?.message ?? null,
      unchanged: layer() === before,
      clean: JSON.stringify(page()) === JSON.stringify(pageBefore) && page().leftovers === 0,
      unsafe: /<script|foreignObject|<image|<a[\s>]|\son\w+=|https?:\/\/(?!www\.w3\.org)/i.exec(
        svg,
      )?.[0],
      svg: svg.replace(/base64,[^)"]*/g, 'base64,'),
      ms: Math.round(performance.now() - t0),
    };
  },
  /** At half a pixel Excalidraw draws every cached element jagged; not what these shots are of. */
  wholePixelScroll: () => {
    const { scrollX, scrollY } = H().excalidraw.getAppState();
    H().excalidraw.updateScene({
      appState: { scrollX: Math.floor(scrollX), scrollY: Math.floor(scrollY) },
    });
  },
  /** Lazy scripts loaded so far (Vite preloads each through a link). */
  scripts: () =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map((l) =>
      l.href.replace(/^.*\//, ''),
    ),
  addCurveTo: async (frameId: string, curve: string, shift?: { from: number; to: number }) =>
    (await H().api.add({ frameId, element: { curve, ...(shift ? { shift } : {}) } })).id,
  setPenColor: (v: PenColor) => setPenColorFn(v),
  /** Stroke colours of the student's elements, in drawing order. */
  studentColors: () =>
    H()
      .excalidraw.getSceneElements()
      .filter((e) => !e.locked && e.type !== 'frame')
      .map((e) => e.strokeColor),
  /** Backgrounds of the student's elements, in drawing order. */
  studentBackgrounds: () =>
    H()
      .excalidraw.getSceneElements()
      .filter((e) => !e.locked && e.type !== 'frame')
      .map((e) => [e.type, e.backgroundColor]),
  /** Excalidraw's properties panel as the student sees it (BOARD-18). */
  penPanel: () => {
    const panel = document.querySelector<HTMLElement>('.App-menu__left');
    const column = panel?.querySelector('.panelColumn');
    if (!panel || !column) return null;
    const box = panel.getBoundingClientRect();
    const picks = [...column.querySelectorAll<HTMLElement>('[data-testid^="color-top-pick-"]')];
    const shown = picks.filter(visible);
    return {
      picks: shown.map((e) => (e.dataset.testid ?? '').slice('color-top-pick-'.length)),
      active: shown
        .filter((e) => e.classList.contains('active'))
        .map((e) => (e.dataset.testid ?? '').slice('color-top-pick-'.length)),
      names: shown.map((e) => e.title),
      background: shown.some((e) => e.dataset.testid === 'color-top-pick-transparent'),
      layers: [...column.querySelectorAll('.zIndexButton')].some(visible),
      opacity: [...column.querySelectorAll('input[type="range"]')].some(visible),
      scrolls: panel.scrollHeight > panel.clientHeight || panel.scrollWidth > panel.clientWidth,
      cut: shown.some((e) => {
        const r = e.getBoundingClientRect();
        return r.left < box.left || r.right > box.right || r.width < 20;
      }),
      height: box.height,
      inWindow: box.bottom <= innerHeight && box.right <= innerWidth,
    };
  },
  currentStrokeColor: () => H().excalidraw.getAppState().currentItemStrokeColor,
  setStrokeColor: (color: string) =>
    H().excalidraw.updateScene({ appState: { currentItemStrokeColor: color } }),
  lastStudentStrokeColor: () => freedraws().at(-1)?.strokeColor ?? null,
  /** Stands in for a host stylesheet (`null` removes it). */
  injectCss: (css: string | null) => {
    document.getElementById('host-css')?.remove();
    if (css === null) return;
    const style = document.createElement('style');
    style.id = 'host-css';
    style.textContent = css;
    document.head.append(style);
  },
  computedVar: (selector: string, name: string) => {
    const el = document.querySelector(selector);
    return el ? getComputedStyle(el).getPropertyValue(name).trim().toLowerCase() : null;
  },
  /**
   * Visible elements painted in a purple hue (Excalidraw's own brand colour). Colour swatches are
   * left out: they are the palette the student draws with, not chrome.
   */
  purpleAudit: () => {
    const isPurple = (value: string) =>
      [...value.matchAll(/rgba?\(([^)]*)\)/g)].some((m) => {
        const [r = 0, g = 0, b = 0, a = 1] = (m[1] ?? '')
          .split(/[ ,/]+/)
          .filter(Boolean)
          .map(Number);
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        if (a === 0 || max - min < 8) return false;
        const l = (max + min) / 510;
        const sat = (max - min) / 255 / (1 - Math.abs(2 * l - 1));
        const hue =
          max === r
            ? (60 * ((g - b) / (max - min)) + 360) % 360
            : max === g
              ? 60 * ((b - r) / (max - min)) + 120
              : 60 * ((r - g) / (max - min)) + 240;
        return hue >= 232 && hue <= 300 && sat > 0.15;
      });
    const found = new Set<string>();
    for (const el of document.querySelectorAll('body *')) {
      if (!visible(el) || el.closest('.color-picker__button, .color-picker-content')) continue;
      for (const pseudo of [undefined, '::before', '::after']) {
        const cs = getComputedStyle(el, pseudo);
        if (pseudo && (cs.content === 'none' || cs.content === 'normal')) continue;
        const painted: [string, string][] = [
          ['color', cs.color],
          ['background', cs.backgroundColor],
          ['border', parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopColor : ''],
          ['outline', cs.outlineStyle === 'none' ? '' : cs.outlineColor],
          ['fill', el instanceof SVGElement ? cs.fill : ''],
          ['stroke', el instanceof SVGElement ? cs.stroke : ''],
          ['shadow', cs.boxShadow],
        ];
        for (const [what, value] of painted) {
          if (value && isPurple(value)) {
            const name = typeof el.className === 'string' ? el.className : el.tagName;
            found.add(`${el.tagName}.${name}${pseudo ?? ''} ${what}: ${value}`);
          }
        }
      }
    }
    return [...found].slice(0, 30);
  },
  /** Everything Excalidraw and the host put along the edges of the board. */
  chromeRects: () => {
    const rects = (selector: string) =>
      [...document.querySelectorAll(selector)].filter(visible).map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
      });
    return {
      board: rects('.tutor-board'),
      slot: rects('.tutor-board-top-left-inner'),
      tools: rects('.App-toolbar .ToolIcon, .App-toolbar .dropdown-menu-button'),
      toolbar: rects('.App-toolbar-container .App-toolbar, .App-top-bar .App-toolbar'),
      panel: rects('.App-menu__left'),
      footer: rects(
        '.layer-ui__wrapper__footer-left .Island, .layer-ui__wrapper__footer-left button',
      ),
      bottomBar: rects('.App-bottom-bar .App-toolbar'),
      menuColumn: rects('.App-menu_top__left > *'),
      contextMenu: rects('.context-menu'),
      dialog: rects('.excalidraw-modal-container .Modal__content'),
    };
  },
  clearStudentLayer: () => H().clearStudentLayer(),
  setCanvasBackground: (color: string | null) => H().setCanvasBackground(color),
  chromeAudit: (frameId?: string) => {
    const rectOf = (el: Element | null) => {
      if (!el || !visible(el)) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    };
    const menuTriggers = [
      ...document.querySelectorAll('.main-menu-trigger, [data-testid="main-menu-trigger"]'),
    ];
    const menuVisible = menuTriggers.some(visible);
    const menuFocusable = menuTriggers.some((el) => {
      if (!visible(el)) return false;
      const htmlEl = el as HTMLElement;
      return htmlEl.tabIndex >= 0 && !htmlEl.hasAttribute('disabled');
    });
    const toolbarEl = [...document.querySelectorAll('.App-toolbar')].find(visible) ?? null;
    const panelEl = [...document.querySelectorAll('.App-menu__left')].find(visible) ?? null;
    const slotEl = document.querySelector('.tutor-board-top-left-inner');
    const excalidrawEl = document.querySelector('.excalidraw');
    const frameRoot = frameId
      ? document.querySelector(`[data-answer-frame-id="${frameId}"]`)
      : null;
    return {
      menuVisible,
      menuFocusable,
      slotRect: rectOf(slotEl),
      toolbarRect: rectOf(toolbarEl),
      panelRect: rectOf(panelEl),
      primaryVar: excalidrawEl
        ? getComputedStyle(excalidrawEl).getPropertyValue('--color-primary').trim().toLowerCase()
        : null,
      frameControls: frameRoot
        ? {
            hasSubmit: frameRoot.querySelector('.tutor-answer-submit') !== null,
            hasConfidence: frameRoot.querySelector('.tutor-answer-confidence') !== null,
            hasFooter: frameRoot.querySelector('.tutor-answer-footer') !== null,
            hasLabel: frameRoot.querySelector('.tutor-answer-frame-label') !== null,
          }
        : null,
    };
  },
  answerState: (frameId: string) => ({ ...H().controller.answerState(frameId) }),
  frameContentIds: (frameId: string) =>
    H()
      .controller.frameContent(frameId)
      .elements.map((e) => e.id),
  strokeById: (strokeId: string) => {
    const s = freedraws().find((e) => e.id === strokeId);
    return s ? strokeInfo(s) : null;
  },
  viewportToSceneX: (clientX: number) =>
    viewportCoordsToSceneCoords({ clientX, clientY: 0 }, H().excalidraw.getAppState()).x,
  viewportRightSceneX: () => {
    const st = H().excalidraw.getAppState();
    return viewportCoordsToSceneCoords({ clientX: innerWidth, clientY: innerHeight / 2 }, st).x;
  },
  answerUi: (frameId: string) => {
    const root = document.querySelector(`[data-answer-frame-id="${frameId}"]`);
    if (!root) return null;
    const submit = root.querySelector<HTMLButtonElement>(`[data-submit-frame-id="${frameId}"]`);
    const input = root.querySelector<HTMLInputElement>('.tutor-answer-input');
    const error = root.querySelector<HTMLElement>('.tutor-answer-error');
    const checkedConf = root.querySelector<HTMLInputElement>(
      '.tutor-answer-confidence input[type="radio"]:checked',
    );
    const directionBtns = [...root.querySelectorAll<HTMLButtonElement>('[data-direction]')].map(
      (b) => b.dataset.direction ?? '',
    );
    const choiceRadios = [
      ...root.querySelectorAll<HTMLInputElement>('.tutor-answer-choice-option input[type="radio"]'),
    ].map((r) => r.value);
    return {
      submitDisabled: submit?.disabled ?? null,
      submitBusy: submit?.getAttribute('aria-busy') === 'true',
      hasNumberInput: input !== null,
      numberValue: input?.value ?? null,
      numberInvalid: input?.getAttribute('aria-invalid') === 'true',
      errorText: error?.textContent ?? null,
      directions: directionBtns,
      choices: choiceRadios,
      confidenceChecked: checkedConf?.value ?? null,
    };
  },
  addAnswerDemoFrame: async (kind: 'freehand' | 'number' | 'direction' | 'choice') => {
    const { api } = H();
    const frameId = (await api.add({ element: { frame: `Тест ${kind}` } })).id;
    await api.add({ frameId, element: { text: `Умова (${kind})` } });
    const element: AnswerFramePrimitive =
      kind === 'number'
        ? { answer: `mt-${kind}`, check: 'number', unit: 'грн' }
        : kind === 'direction'
          ? { answer: `mt-${kind}`, check: 'direction', directions: ['left', 'right'] }
          : kind === 'choice'
            ? {
                answer: `mt-${kind}`,
                check: 'choice',
                options: [
                  { id: 'a', label: 'Зросте' },
                  { id: 'b', label: 'Зменшиться' },
                ],
              }
            : { answer: `mt-${kind}`, check: 'freehand' };
    const answerId = (await api.add({ frameId, element })).id;
    return { frameId, answerId };
  },
  clearPointerLog: () => {
    pointerLog.length = 0;
  },
  /**
   * The part of an answer frame that is on screen and clear of the properties panel, with what a
   * pen would hit at its left, middle and right.
   */
  freeArea: (answerId: string) => {
    const frame = rt.rect(answerId)!;
    const board = document.querySelector('.tutor-board')!.getBoundingClientRect();
    const panel = document.querySelector('.App-menu__left')?.getBoundingClientRect();
    const panelRight = panel && panel.width > 0 ? panel.right : board.left;
    const x = Math.max(frame.x, panelRight);
    const w = Math.min(frame.x + frame.w, board.right) - x;
    const y = frame.y + frame.h / 2;
    return {
      inset: panelRight - board.left,
      frame,
      boardRight: board.right,
      x,
      w,
      y,
      hits: [0.02, 0.5, 0.98].map((f) => {
        const el = document.elementFromPoint(x + w * f, y);
        return el?.classList.contains('interactive') === true ? 'canvas' : (el?.className ?? null);
      }),
    };
  },
  inputDiagnostics: () => {
    const st = H().excalidraw.getAppState();
    return {
      pointerDowns: [...pointerLog],
      tool: st.activeTool.type,
      penMode: st.penMode,
      cursorButton: st.cursorButton,
      newElement: st.newElement?.type ?? null,
      scroll: [Math.round(st.scrollX), Math.round(st.scrollY)],
      focused: document.activeElement?.tagName ?? null,
      pen: { ...H().pen.stats },
    };
  },
  /** Top-left of a viewport rect where every probed point is the bare canvas (no widget, no UI). */
  bareCanvas: (w: number, h: number) => {
    const bare = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.classList.contains('interactive') === true;
    for (let y = innerHeight - h - 80; y >= 80; y -= 20) {
      for (let x = Math.round(innerWidth * 0.3); x + w < innerWidth - 20; x += 20) {
        let free = true;
        for (let dy = 0; free && dy <= h; dy += 10)
          for (let dx = 0; free && dx <= w; dx += 10) free = bare(x + dx, y + dy);
        if (free) return { x, y, w, h };
      }
    }
    return null;
  },
  panBy: (dx: number, dy: number) => {
    const st = H().excalidraw.getAppState();
    H().excalidraw.updateScene({
      appState: { scrollX: st.scrollX + dx, scrollY: st.scrollY + dy },
    });
  },
  setZoom: (value: number) =>
    H().excalidraw.updateScene({
      appState: { zoom: { value: value as AppState['zoom']['value'] } },
    }),
  zoom: () => H().excalidraw.getAppState().zoom.value,
  setScroll: (x: number, y: number) =>
    H().excalidraw.updateScene({
      appState: { scrollX: x, scrollY: y },
    }),
  sceneFrameRects: () => ({ ...H().controller.scene().frames }),
  resetTutorDoc: () => {
    H().controller.doc.clear();
    H().controller.sync();
  },
  addTextToFrame: async (frameId: string, text: string) =>
    (await H().api.add({ frameId, element: { text } })).id,
  /** Add a student `text` or `arrow` element inside a frame via Excalidraw's element builder. */
  addStudentAnswerMark: (frameId: string, kind: 'text' | 'arrow', text = 'P = 10') => {
    const fr = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === frameId && e.type === 'frame');
    if (!fr) throw new Error(`frame not found: ${frameId}`);
    const x = fr.x + 60;
    const y = fr.y + Math.round(fr.height * 0.4);
    const arrowW = Math.min(180, Math.round(fr.width * 0.45));
    const built = convertToExcalidrawElements(
      [
        kind === 'text'
          ? {
              type: 'text',
              x,
              y,
              text,
              fontSize: 24,
              strokeColor: '#1e1e1e',
            }
          : {
              type: 'arrow',
              x,
              y,
              width: arrowW,
              height: 24,
              strokeColor: '#1e1e1e',
              strokeWidth: 2,
            },
      ],
      { regenerateIds: true },
    );
    const raw = built[0];
    if (!raw) throw new Error(`failed to build student ${kind} element`);
    const next: ExcalidrawElement = { ...raw, frameId, locked: false };
    H().excalidraw.updateScene({
      elements: [...H().excalidraw.getSceneElementsIncludingDeleted(), next],
    });
    const relX = Math.max(0, next.x - fr.x);
    const relY = Math.max(0, next.y - fr.y);
    const relW = Math.max(1, Math.min(fr.width - relX, next.width));
    const relH = Math.max(1, Math.min(fr.height - relY, next.height));
    return {
      id: next.id,
      type: next.type,
      frameId: next.frameId,
      rel: { x: relX, y: relY, w: relW, h: relH },
    };
  },
  /** Add a free-canvas transparent rectangle wrapping completely around a frame. */
  addTransparentRectAroundFrame: (frameId: string) => {
    const fr = H()
      .excalidraw.getSceneElements()
      .find((e) => e.id === frameId && e.type === 'frame');
    if (!fr) throw new Error(`frame not found: ${frameId}`);
    const pad = 40;
    const built = convertToExcalidrawElements(
      [
        {
          type: 'rectangle',
          x: fr.x - pad,
          y: fr.y - pad,
          width: fr.width + pad * 2,
          height: fr.height + pad * 2,
          strokeColor: '#1e1e1e',
          backgroundColor: 'transparent',
        },
      ],
      { regenerateIds: true },
    );
    const raw = built[0];
    if (!raw) throw new Error('failed to build transparent rectangle');
    const next: ExcalidrawElement = { ...raw, frameId: null, locked: false };
    H().excalidraw.updateScene({
      elements: [...H().excalidraw.getSceneElementsIncludingDeleted(), next],
    });
    return { id: next.id, type: next.type };
  },
  focusElement: (selector: string) => document.querySelector<HTMLElement>(selector)?.focus(),
  /** Widget overlay vs its scene frame, and every scroll offset that could shift it. */
  overlayAlignment: (frameId: string) => {
    const section = document.querySelector(`[data-answer-frame-id="${frameId}"]`)!;
    const box = section.getBoundingClientRect();
    const frame = rt.rect(frameId)!;
    const scrolled: string[] = [];
    for (let el: Element | null = section; el; el = el.parentElement) {
      if (el.scrollLeft || el.scrollTop)
        scrolled.push(`${el.tagName}.${el.className}: ${el.scrollLeft},${el.scrollTop}`);
    }
    return {
      dx: Math.round(box.x - frame.x),
      dy: Math.round(box.y - frame.y),
      offscreen: box.x > innerWidth || box.y > innerHeight || box.right < 0 || box.bottom < 0,
      focusInside: section.contains(document.activeElement),
      scrolled,
    };
  },
  /** Whether the centre of an element is really clickable (not clipped or covered). */
  hittable: (selector: string) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return hit !== null && el.contains(hit);
  },
  captureLog: () => [...captureLog],
  clearCaptureLog: () => {
    captureLog.length = 0;
  },
  scroll: () => {
    const st = H().excalidraw.getAppState();
    return { x: st.scrollX, y: st.scrollY };
  },
  /** Narrow the board inside the window (`null` restores), so a drag can leave the board. */
  setBoardWidth: (px: number | null) => {
    document.getElementById('root')!.style.width = px === null ? '' : `${px}px`;
  },
  setBoardHeight: (px: number | null) => {
    document.getElementById('root')!.style.height = px === null ? '' : `${px}px`;
  },
  /** «Перевір» of a frame: its centre, and whether a click there would reach it. */
  submitButton: (answerId: string) => {
    const button = document.querySelector(`[data-submit-frame-id="${answerId}"]`)!;
    const r = button.getBoundingClientRect();
    const x = Math.round(r.x + r.width / 2);
    const y = Math.round(r.y + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    return { x, y, reachable: hit !== null && button.contains(hit), frame: rt.rect(answerId) };
  },
  boardRight: () => document.querySelector('.tutor-board')!.getBoundingClientRect().right,
  /** Everything that lives on the canvas: all scene elements and binary files. */
  sceneJson: () =>
    JSON.stringify([H().excalidraw.getSceneElementsIncludingDeleted(), H().excalidraw.getFiles()]),
  tutorContainsText: (needle: string) =>
    JSON.stringify(H().controller.tutorElements()).includes(needle),
  /** Normalized share of dark pixels inside a fractional rect `[x0, y0, x1, y1]` of a PNG. */
  analyseFraction: async (b64: string, x0: number, y0: number, x1: number, y1: number) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const sx = Math.max(0, Math.floor(bmp.width * x0));
    const sy = Math.max(0, Math.floor(bmp.height * y0));
    const sw = Math.max(1, Math.min(bmp.width - sx, Math.ceil(bmp.width * (x1 - x0))));
    const sh = Math.max(1, Math.min(bmp.height - sy, Math.ceil(bmp.height * (y1 - y0))));
    const d = ctx.getImageData(sx, sy, sw, sh).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! < 600) n++;
    return {
      width: bmp.width,
      height: bmp.height,
      ink: Math.round((n / (d.length / 4)) * 10000) / 10000,
    };
  },
  // BOARD-07 verdict overlay hooks.
  showVerdict: (verdict: Verdict, frameId?: string) => H().showVerdict(verdict, frameId),
  clearVerdict: (frameId: string) => H().clearVerdict(frameId),
  elementPositions: () =>
    H()
      .excalidraw.getSceneElements()
      .map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  verdictUi: (frameId: string) => {
    const overlay = document.querySelector<HTMLElement>('.tutor-verdict-overlay');
    const root = document.querySelector(`[data-verdict-frame-id="${frameId}"]`);
    if (!root) return null;
    const status = root.querySelector('[role="status"]');
    const panel = root.querySelector<HTMLElement>(`[data-verdict-panel-for="${frameId}"]`);
    const panelRect = panel ? panel.getBoundingClientRect() : null;
    const regions = [...root.querySelectorAll<HTMLElement>('[data-verdict-region-index]')].map(
      (el) => {
        const r = el.getBoundingClientRect();
        return {
          index: Number(el.dataset.verdictRegionIndex),
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          pointerEvents: getComputedStyle(el).pointerEvents,
        };
      },
    );
    const commentEls = [...root.querySelectorAll<HTMLElement>('.tutor-verdict-comment')];
    const comments = commentEls.map((el) => ({
      index: Number(el.dataset.commentIndex),
      scope: el.dataset.commentScope ?? null,
      text: el.querySelector('.tutor-verdict-comment-text')?.textContent ?? '',
    }));
    const visibleCommentsCount = commentEls.filter(
      (el) => !el.classList.contains('tutor-verdict-sr-only'),
    ).length;
    return {
      status: root.getAttribute('data-verdict-status'),
      stale: root.getAttribute('data-verdict-stale') === 'true',
      statusText: status?.textContent ?? '',
      overlayPointerEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
      panelPointerEvents: panel ? getComputedStyle(panel).pointerEvents : null,
      panelRect: panelRect
        ? { x: panelRect.x, y: panelRect.y, w: panelRect.width, h: panelRect.height }
        : null,
      commentPointerEvents: commentEls.map((el) => getComputedStyle(el).pointerEvents),
      visibleCommentsCount,
      regions,
      comments,
    };
  },
  setEnglish: (v: boolean) => setEnglishFn(v),
  /** The student's elements with what a cut stroke loses (BOARD-31). */
  studentInk: () =>
    H()
      .excalidraw.getSceneElements()
      .filter((e) => !e.locked && e.type !== 'frame')
      .map((e) => ({
        id: e.id,
        type: e.type,
        x: Math.round(e.x),
        y: Math.round(e.y),
        width: Math.round(e.width),
        text: e.type === 'text' ? e.text : '',
        points: 'points' in e ? e.points.length : 0,
      })),
  tutorCount: () =>
    H()
      .excalidraw.getSceneElements()
      .filter((e) => e.locked).length,
  /** Whether Excalidraw still draws an element, and whether that one is the one in the scene. */
  /** Remembers the very objects of the ink; the next call tells whether they are still there. */
  rememberInk: () => {
    inkObjects = H()
      .excalidraw.getSceneElements()
      .filter((e) => !e.locked && e.type !== 'frame');
    return inkObjects.length;
  },
  sameInk: () => {
    const now = new Set<unknown>(H().excalidraw.getSceneElements());
    return inkObjects.length > 0 && inkObjects.every((e) => now.has(e));
  },
  drawing: () => {
    const drawn = H().excalidraw.getAppState().newElement;
    if (!drawn) return null;
    return H()
      .excalidraw.getSceneElements()
      .includes(drawn as never)
      ? 'in-scene'
      : 'lost';
  },
  /** The verdict card against every other frame, plus its button (BOARD-29). */
  verdictFold: (frameId: string) => {
    const panel = document.querySelector<HTMLElement>(`[data-verdict-panel-for="${frameId}"]`);
    if (!panel) return null;
    const p = panel.getBoundingClientRect();
    const button = panel.querySelector<HTMLElement>('.tutor-verdict-fold');
    const over = Object.keys(H().controller.scene().frames).filter((id) => {
      const r = rt.rect(id);
      return r && r.x < p.right && r.x + r.w > p.left && r.y < p.bottom && r.y + r.h > p.top;
    });
    return {
      height: p.height,
      top: p.top,
      bottom: p.bottom,
      over,
      open: panel.dataset.verdictOpen === 'true',
      cut: panel.dataset.verdictCut === 'true',
      button: button?.textContent ?? null,
    };
  },
  verdictPanelInBoard: (frameId: string) => {
    const board = document.querySelector<HTMLElement>('.tutor-board');
    const panel = [...document.querySelectorAll<HTMLElement>('[data-verdict-panel-for]')].find(
      (el) => el.getAttribute('data-verdict-panel-for') === frameId,
    );
    if (!board || !panel) return null;
    const b = board.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const eps = 1;
    const inside =
      p.width > 0 &&
      p.height > 0 &&
      p.left >= b.left - eps &&
      p.top >= b.top - eps &&
      p.right <= b.right + eps &&
      p.bottom <= b.bottom + eps;
    return {
      inside,
      panel: {
        left: p.left,
        top: p.top,
        right: p.right,
        bottom: p.bottom,
        w: p.width,
        h: p.height,
      },
      board: {
        left: b.left,
        top: b.top,
        right: b.right,
        bottom: b.bottom,
        w: b.width,
        h: b.height,
      },
    };
  },
  verdictRegionDelta: (
    frameId: string,
    regionIndex: number,
    expected: { x: number; y: number; width: number; height: number },
  ) => {
    const frame = rt.rect(frameId);
    const el = document.querySelector(
      `[data-verdict-frame-id="${frameId}"] [data-verdict-region-index="${regionIndex}"]`,
    );
    if (!frame || !el) return null;
    const r = el.getBoundingClientRect();
    const expX = frame.x + expected.x * frame.w;
    const expY = frame.y + expected.y * frame.h;
    const expW = expected.width * frame.w;
    const expH = expected.height * frame.h;
    return {
      dx: Math.round((r.x - expX) * 10) / 10,
      dy: Math.round((r.y - expY) * 10) / 10,
      dw: Math.round((r.width - expW) * 10) / 10,
      dh: Math.round((r.height - expH) * 10) / 10,
      actual: { x: r.x, y: r.y, w: r.width, h: r.height },
      expected: { x: expX, y: expY, w: expW, h: expH },
      frame,
    };
  },
};

declare global {
  interface Window {
    boardTest?: typeof rt;
  }
}
window.boardTest = rt;

function SelfTestApp() {
  const [pending, setPending] = useState(false);
  const [hostMode, setHostMode] = useState(false);
  setPendingFn = setPending;
  setHostModeFn = setHostMode;
  const [english, setEnglish] = useState(startInEnglish);
  setEnglishFn = setEnglish;
  const [penColor, setPenColor] = useState<PenColor>('blue');
  setPenColorFn = setPenColor;
  return (
    <Board
      onReady={(h) => void setup(h)}
      {...(english ? ENGLISH : {})}
      pending={pending}
      penColor={penColor}
      checkControls={hostMode ? 'host' : 'frame'}
      renderTopLeft={
        hostMode
          ? () => (
              <button
                type="button"
                data-testid="lesson-plan-btn"
                style={{ height: 44, padding: '0 14px', whiteSpace: 'nowrap' }}
              >
                Кейс 3/6 ▾
              </button>
            )
          : undefined
      }
      onCheck={(payload) => {
        checkPayloads.push(payload);
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SelfTestApp />
  </StrictMode>,
);
