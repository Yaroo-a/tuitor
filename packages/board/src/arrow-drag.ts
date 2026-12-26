// Dragging a straight arrow moves it (BOARD-20, QUESTIONS п.42). Excalidraw puts a handle in the
// middle of a selected arrow, right where one grabs it to move it, and dragging that handle bends
// the arrow. Its ends keep their handles, and a double click still opens point editing.
import { viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { flushSync } from 'react-dom';

/** Excalidraw's handle: `POINT_HANDLE_SIZE` 10 plus 1, in CSS px. */
const HANDLE_RADIUS_PX = 11;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Whether a press at `at` hits the middle handle of a two-point line, and not one of its ends. */
export function hitsMiddleHandle(from: Point, to: Point, at: Point, zoom: number): boolean {
  const radius = HANDLE_RADIUS_PX / zoom;
  const near = (p: Point) => Math.hypot(p.x - at.x, p.y - at.y) <= radius;
  return near({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }) && !near(from) && !near(to);
}

type Host = Pick<ExcalidrawImperativeAPI, 'getAppState' | 'getSceneElements' | 'updateScene'>;

/** Runs before Excalidraw's own handler and hides the handle from it for this one press. */
export function installArrowDrag(host: Host, target: Window = window): () => void {
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element) || e.target.tagName !== 'CANVAS') return;
    const st: AppState = host.getAppState();
    const editor = st.selectedLinearElement;
    if (!editor || st.editingLinearElement || st.activeTool.type !== 'selection') return;
    const el = host.getSceneElements().find((x) => x.id === editor.elementId);
    if (!el || (el.type !== 'arrow' && el.type !== 'line')) return;
    const points = el.points as readonly (readonly [number, number])[];
    if (points.length !== 2 || el.angle !== 0 || ('elbowed' in el && el.elbowed)) return;
    const [a, b] = points;
    const at = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, st);
    const hit = hitsMiddleHandle(
      { x: el.x + a![0], y: el.y + a![1] },
      { x: el.x + b![0], y: el.y + b![1] },
      at,
      st.zoom.value,
    );
    if (!hit) return;
    // Excalidraw reads its state later in this very event.
    flushSync(() => host.updateScene({ appState: { selectedLinearElement: null } }));
  };
  target.addEventListener('pointerdown', onDown, { capture: true });
  return () => target.removeEventListener('pointerdown', onDown, { capture: true });
}
