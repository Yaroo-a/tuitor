// Self-test page: the real <Board/> plus `window.boardTest` hooks for the offscreen Electron
// driver (selftest/main.cjs). Demo content goes through the validated BoardApi, exactly as the
// MCP server will call it.
import { sceneCoordsToViewportCoords, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawFreeDrawElement } from '@excalidraw/excalidraw/element/types';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Board, isBoardApiError, semanticKey, type BoardHandle } from '../src/index';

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
    const curve = await errorCode(api.add({ frameId: ids.step!, element: { curve: 'demand' } }));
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
      curve,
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
