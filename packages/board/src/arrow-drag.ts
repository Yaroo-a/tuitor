// Dragging a straight arrow moves it (BOARD-20, QUESTIONS п.42). Excalidraw puts a handle in the
// middle of a selected arrow, right where one grabs it to move it, and dragging that handle bends
// the arrow. Its ends keep their handles, and a double click still opens point editing. A line
// that is bound to a shape is bent instead, selected or not: moving would tear it off (BOARD-27).
// (Excalidraw has no middle handle on lines shorter than 40 px; those still move.)
import { CaptureUpdateAction, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { flushSync } from 'react-dom';

/** Excalidraw's handle: `POINT_HANDLE_SIZE` 10 plus 1, in CSS px. */
const HANDLE_RADIUS_PX = 11;
/** The handles around a selected element reach about this far, in CSS px. */
const SELECTION_HANDLES_PX = 30;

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

type Scene = ReturnType<ExcalidrawImperativeAPI['getSceneElements']>;
type SceneElement = Scene[number];
type StraightLine = Extract<SceneElement, { type: 'arrow' | 'line' }>;

/** A line of two points that is neither turned nor an elbow arrow. */
function isStraight(el: SceneElement): el is StraightLine {
  return (
    (el.type === 'arrow' || el.type === 'line') &&
    el.points.length === 2 &&
    el.angle === 0 &&
    !('elbowed' in el && el.elbowed)
  );
}

function hitsMiddleOf(el: StraightLine, at: Point, zoom: number): boolean {
  const [a, b] = el.points as readonly (readonly [number, number])[];
  return hitsMiddleHandle(
    { x: el.x + a![0], y: el.y + a![1] },
    { x: el.x + b![0], y: el.y + b![1] },
    at,
    zoom,
  );
}

/** Whether `at` is within `margin` of the bounds. Lines may run to the left of and above `x`, `y`. */
function isNear(el: SceneElement, at: Point, margin: number): boolean {
  let [left, top, right, bottom] = [0, 0, el.width, el.height];
  if (el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw') {
    const points = el.points as readonly (readonly [number, number])[];
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    [left, top, right, bottom] = [
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    ];
  }
  return (
    at.x >= el.x + left - margin &&
    at.x <= el.x + right + margin &&
    at.y >= el.y + top - margin &&
    at.y <= el.y + bottom + margin
  );
}

/**
 * The bound line that a press at `at` grabs by its middle, if it is not selected yet. `null` if
 * another element may lie on top of it, or if the press may be meant for the selection.
 */
export function boundLineAt(
  elements: Scene,
  selectedIds: Readonly<Record<string, boolean>>,
  at: Point,
  zoom: number,
): StraightLine | null {
  const top = elements.findLast((el) => !el.locked && isNear(el, at, HANDLE_RADIUS_PX / zoom));
  if (!top || !isStraight(top) || (!top.startBinding && !top.endBinding)) return null;
  if (!hitsMiddleOf(top, at, zoom)) return null;
  const taken = elements.some(
    (el) => selectedIds[el.id] && isNear(el, at, SELECTION_HANDLES_PX / zoom),
  );
  return taken ? null : top;
}

/** The state Excalidraw has for a line it has just selected: a plain copy of its line editor. */
function selected(
  line: StraightLine,
): Pick<AppState, 'selectedElementIds' | 'selectedLinearElement'> {
  return {
    selectedElementIds: { [line.id]: true },
    selectedLinearElement: {
      elementId: line.id,
      selectedPointsIndices: null,
      lastUncommittedPoint: null,
      isDragging: false,
      pointerOffset: { x: 0, y: 0 },
      startBindingElement: 'keep',
      endBindingElement: 'keep',
      pointerDownState: {
        prevSelectedPointsIndices: null,
        lastClickedPoint: -1,
        lastClickedIsEndPoint: false,
        origin: null,
        segmentMidpoint: { value: null, index: null, added: false },
      },
      hoverPointIndex: -1,
      segmentMidPointHoveredCoords: null,
      elbowed: false,
    } as AppState['selectedLinearElement'],
  };
}

type Host = Pick<
  ExcalidrawImperativeAPI,
  'getAppState' | 'getSceneElements' | 'getSceneElementsIncludingDeleted' | 'updateScene'
>;

/** Runs before Excalidraw's own handler and hides or adds the middle handle for this one press. */
export function installArrowDrag(host: Host, target: Window = window): () => void {
  let before: StraightLine | null = null;
  // Excalidraw forgets to put the bend into the undo history if the line is no longer where it was
  // pressed: undoing would then remove the whole line. Already there, this changes nothing.
  const onUp = () => {
    const old = before;
    before = null;
    if (!old) return;
    // After Excalidraw's own handler of this event.
    setTimeout(() => {
      const now = host.getSceneElements().find((x) => x.id === old.id);
      if (!now || now.version === old.version) return;
      // A change made in place counts as unfinished and is not recorded: from the old line to the
      // new one it is a change of the scene.
      const bent = { ...now };
      const withLine = (line: SceneElement) =>
        host.getSceneElementsIncludingDeleted().map((x) => (x.id === old.id ? line : x));
      host.updateScene({ elements: withLine(old), captureUpdate: CaptureUpdateAction.EVENTUALLY });
      host.updateScene({
        elements: withLine(bent),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    });
  };
  const onDown = (e: PointerEvent) => {
    before = null;
    if (e.button !== 0 || !(e.target instanceof Element) || e.target.tagName !== 'CANVAS') return;
    const st: AppState = host.getAppState();
    if (st.editingLinearElement || st.activeTool.type !== 'selection') return;
    const at = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, st);
    const elements = host.getSceneElements();
    const editor = st.selectedLinearElement;
    const el = editor && elements.find((x) => x.id === editor.elementId);
    // Excalidraw reads its state later in this very event, hence `flushSync`.
    if (el && isStraight(el) && hitsMiddleOf(el, at, st.zoom.value)) {
      if (el.startBinding || el.endBinding) {
        before = { ...el };
        return;
      }
      flushSync(() => host.updateScene({ appState: { selectedLinearElement: null } }));
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const line = boundLineAt(elements, st.selectedElementIds, at, st.zoom.value);
    if (!line) return;
    flushSync(() => host.updateScene({ appState: selected(line) }));
    before = { ...line };
  };
  const opts = { capture: true } as const;
  target.addEventListener('pointerdown', onDown, opts);
  target.addEventListener('pointerup', onUp, opts);
  return () => {
    target.removeEventListener('pointerdown', onDown, opts);
    target.removeEventListener('pointerup', onUp, opts);
  };
}
