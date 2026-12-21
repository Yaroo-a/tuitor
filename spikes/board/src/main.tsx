import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './board.css';
import { App } from './App';
import { analyse, animator, diff, doc, ids, inkStats, meter, rects, snapshotFrame } from './runtime';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/** Hooks for the offscreen self-test in main.cjs (also handy in DevTools). */
const api = {
  ready: () => Boolean(document.querySelector('canvas.live')) && document.fonts.status === 'loaded',
  env: () => ({
    dpr: devicePixelRatio,
    /** Backing-store px per CSS px of the ink canvas (must follow devicePixelRatio). */
    canvasScale: (() => {
      const c = document.querySelector<HTMLCanvasElement>('canvas.live');
      return c ? c.width / c.getBoundingClientRect().width : null;
    })(),
    rawUpdateSupported: 'onpointerrawupdate' in window,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    userAgent: navigator.userAgent,
  }),
  ids: () => ids,
  rect: (id: string) => rects.get(id),
  frames: () => Object.fromEntries(rects),
  tutor: () => doc.tutorElements(),
  strokes: () => doc.strokesList().map((s) => ({ id: s.id, input: s.input, points: s.points.length })),
  inkStats: () => ({
    rawUpdates: inkStats.rawUpdates,
    strokes: inkStats.strokes,
    ignoredForeignDown: inkStats.ignoredForeignDown,
    liveRenderMs: inkStats.liveRenderMs,
  }),
  resetStats: () => inkStats.reset(),
  eraseAt: (x: number, y: number, r: number) => doc.eraseAt(x, y, r),
  undo: () => doc.undo(),
  redo: () => doc.redo(),
  animate: (loop: boolean) => animator.play(loop),
  stopAnimation: () => animator.stop(),
  animating: () => animator.running,
  meterStart: () => meter.start(),
  meterStop: () => meter.stop(),
  snapshot: snapshotFrame,
  analyse,
  diff,
};
declare global {
  interface Window {
    boardSpike: typeof api;
  }
}
window.boardSpike = api;
