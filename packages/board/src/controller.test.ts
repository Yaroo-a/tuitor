import { describe, expect, it, vi } from 'vitest';
import type {
  ExcalidrawElement,
  ExcalidrawLinearElement,
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { AnimationScheduler } from './curves';

interface MockElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  version: number;
  versionNonce: number;
  updated: number;
  index: string | null;
  isDeleted: boolean;
  locked: boolean;
  strokeColor: string;
  backgroundColor: string;
  fillStyle: string;
  strokeWidth: number;
  strokeStyle: string;
  roughness: number;
  opacity: number;
  frameId: string | null;
  groupIds: string[];
  link: string | null;
  points?: [number, number][];
  text?: string;
  originalText?: string;
  fontSize?: number;
  name?: string;
  fileId?: string;
  status?: string;
  customData?: Record<string, unknown>;
}

function sizeFromPoints(points: readonly (readonly [number, number])[]): {
  width: number;
  height: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return {
    width: points.length ? maxX - minX : 0,
    height: points.length ? maxY - minY : 0,
  };
}

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: {
    NEVER: 'NEVER',
    IMMEDIATELY: 'IMMEDIATELY',
    EVENTUALLY: 'EVENTUALLY',
  },
  convertToExcalidrawElements: (skeletons: Record<string, unknown>[]): MockElement[] => {
    const out: MockElement[] = [];
    const byId = new Map<string, MockElement>();
    const pendingChildren = new Map<string, string[]>();

    for (const sk of skeletons) {
      const type = typeof sk.type === 'string' ? sk.type : 'rectangle';
      const id = typeof sk.id === 'string' ? sk.id : '';
      const rawPoints = Array.isArray(sk.points)
        ? (sk.points as readonly (readonly [number, number])[]).map(
            (p) => [p[0], p[1]] as [number, number],
          )
        : undefined;
      const lineSize = rawPoints ? sizeFromPoints(rawPoints) : undefined;
      const el: MockElement = {
        id,
        type,
        x: typeof sk.x === 'number' ? sk.x : 0,
        y: typeof sk.y === 'number' ? sk.y : 0,
        width:
          typeof sk.width === 'number' ? sk.width : (lineSize?.width ?? (type === 'text' ? 40 : 0)),
        height:
          typeof sk.height === 'number'
            ? sk.height
            : (lineSize?.height ?? (type === 'text' ? 20 : 0)),
        angle: 0,
        version: 1,
        versionNonce: 1,
        updated: 1,
        index: null,
        isDeleted: false,
        locked: Boolean(sk.locked),
        strokeColor: typeof sk.strokeColor === 'string' ? sk.strokeColor : '#1e1e1e',
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: typeof sk.strokeWidth === 'number' ? sk.strokeWidth : 1,
        strokeStyle: typeof sk.strokeStyle === 'string' ? sk.strokeStyle : 'solid',
        roughness: typeof sk.roughness === 'number' ? sk.roughness : 0,
        opacity: typeof sk.opacity === 'number' ? sk.opacity : 100,
        frameId: typeof sk.frameId === 'string' ? sk.frameId : null,
        groupIds: [],
        link: null,
        ...(rawPoints ? { points: rawPoints } : {}),
        ...(typeof sk.text === 'string' ? { text: sk.text, originalText: sk.text } : {}),
        ...(typeof sk.fontSize === 'number' ? { fontSize: sk.fontSize } : {}),
        ...(typeof sk.name === 'string' ? { name: sk.name } : {}),
        ...(typeof sk.fileId === 'string' ? { fileId: sk.fileId } : {}),
        ...(typeof sk.status === 'string' ? { status: sk.status } : {}),
        ...(sk.customData && typeof sk.customData === 'object'
          ? { customData: { ...(sk.customData as Record<string, unknown>) } }
          : {}),
      };
      if (type === 'frame' && Array.isArray(sk.children)) {
        pendingChildren.set(
          id,
          sk.children.map((c) => String(c)),
        );
      }
      out.push(el);
      byId.set(id, el);
    }

    for (const [frameId, childIds] of pendingChildren) {
      for (const childId of childIds) {
        const child = byId.get(childId);
        if (child) child.frameId = frameId;
      }
    }
    return out;
  },
  newElementWith: (el: MockElement, updates: Partial<MockElement>): MockElement => ({
    ...el,
    ...updates,
    version: el.version + 1,
    versionNonce: el.versionNonce + 1,
    updated: el.updated + 1,
  }),
  exportToBlob: vi.fn(() => Promise.resolve(new Blob())),
}));

import { BoardController, type ExcalidrawHost } from './controller';
import { curveElementIds } from './curves';
import { BoardApiError } from './errors';
import { TutorDocument } from './tutor/document';
import { buildTutorScene } from './tutor/scene';

class FakeClock {
  time = 0;
  hidden = false;
  nextHandle = 1;
  private readonly queue = new Map<number, (time: number) => void>();

  readonly scheduler: AnimationScheduler = {
    now: () => this.time,
    requestFrame: (cb) => {
      const id = this.nextHandle++;
      this.queue.set(id, cb);
      return id;
    },
    cancelFrame: (handle) => {
      this.queue.delete(handle);
    },
    isHidden: () => this.hidden,
  };

  pendingCount(): number {
    return this.queue.size;
  }

  step(dt: number): void {
    this.time += dt;
    const callbacks = [...this.queue.values()];
    this.queue.clear();
    for (const cb of callbacks) {
      cb(this.time);
    }
  }
}

function createFakeHost() {
  let scene: ExcalidrawElement[] = [];
  const files: BinaryFiles = {};
  const updateCalls: { elements?: readonly ExcalidrawElement[]; captureUpdate?: unknown }[] = [];

  const host: ExcalidrawHost = {
    addFiles: vi.fn((incoming: Parameters<ExcalidrawHost['addFiles']>[0]) => {
      for (const f of incoming) files[f.id] = f;
    }),
    getAppState: () => ({ selectedElementIds: {} }) as AppState,
    getFiles: () => files,
    // The fake scene holds plain elements; Excalidraw's `Ordered<…>` brand is not modelled.
    getSceneElements: () =>
      scene.filter((e) => !e.isDeleted) as unknown as ReturnType<
        ExcalidrawHost['getSceneElements']
      >,
    getSceneElementsIncludingDeleted: () =>
      scene as unknown as ReturnType<ExcalidrawHost['getSceneElementsIncludingDeleted']>,
    updateScene: vi.fn(
      (data: { elements?: readonly ExcalidrawElement[] | null; captureUpdate?: unknown }) => {
        if (data.elements) {
          scene = [...data.elements];
        }
        updateCalls.push({
          elements: data.elements ?? undefined,
          captureUpdate: data.captureUpdate,
        });
      },
    ),
  };

  return {
    host,
    updateCalls,
    elements: () => scene,
    byId: (id: string) => scene.find((e) => e.id === id),
  };
}

function expectBoardErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(BoardApiError);
  expect((caught as BoardApiError).code).toBe(code);
}

function expectLineGeometryClose(
  actual: ExcalidrawElement | undefined,
  expected: { x: number; y: number; points: readonly (readonly [number, number])[] },
  eps = 1e-3,
): void {
  expect(actual).toBeDefined();
  const a = actual as ExcalidrawLinearElement;
  const expectedSize = sizeFromPoints(expected.points);
  expect(a.type).toBe('line');
  expect(a.points[0]).toEqual([0, 0]);
  expect(expected.points[0]).toEqual([0, 0]);
  expect(Math.abs(a.x - expected.x)).toBeLessThanOrEqual(eps);
  expect(Math.abs(a.y - expected.y)).toBeLessThanOrEqual(eps);
  expect(Math.abs(a.width - expectedSize.width)).toBeLessThanOrEqual(eps);
  expect(Math.abs(a.height - expectedSize.height)).toBeLessThanOrEqual(eps);
  expect(a.points.length).toBe(expected.points.length);
  const aPoints = a.points as unknown as readonly (readonly [number, number])[];
  for (let i = 0; i < expected.points.length; i++) {
    expect(Math.abs(aPoints[i]![0] - expected.points[i]![0])).toBeLessThanOrEqual(eps);
    expect(Math.abs(aPoints[i]![1] - expected.points[i]![1])).toBeLessThanOrEqual(eps);
  }
}

describe('BoardController curve lifecycle', () => {
  it('sync starts shift animation, updates only moving elements with NEVER, and ends at shift.to', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 400,
    });

    const f = controller.doc.add({ element: { frame: 'Крок 2' } });
    const c = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });

    controller.sync();
    expect(controller.isAnimating(c.id)).toBe(true);
    expect(controller.curveShift(c.id)).toBe(0);
    expect(clock.pendingCount()).toBe(1);

    const frameBefore = fake.byId(f.id);
    const axesBefore = fake.byId(curveElementIds.axes(c.id));
    const lineId = curveElementIds.seriesLine(c.id, 'd');
    const lineBefore = fake.byId(lineId);
    const callsAfterSync = fake.updateCalls.length;

    clock.step(100);
    expect(controller.curveShift(c.id)).toBeGreaterThan(0);
    expect(controller.curveShift(c.id)).toBeLessThan(20);
    expect(controller.guard()).toEqual([]);
    expect(controller.guardStats.restores).toBe(0);

    // Only moving elements are replaced; static frame and axes keep object identity.
    expect(fake.byId(f.id)).toBe(frameBefore);
    expect(fake.byId(curveElementIds.axes(c.id))).toBe(axesBefore);
    expect(fake.byId(lineId)).not.toBe(lineBefore);
    expect(fake.updateCalls.at(-1)?.captureUpdate).toBe('NEVER');

    clock.step(100);
    clock.step(200);
    expect(controller.isAnimating(c.id)).toBe(false);
    expect(controller.curveShift(c.id)).toBe(20);
    expect(clock.pendingCount()).toBe(0);
    expect(fake.updateCalls.length).toBe(callsAfterSync + 3);
    expect(controller.guard()).toEqual([]);
    expect(controller.guardStats.restores).toBe(0);
  });

  it.each([
    { curve: 'demand', seriesId: 'd', from: 0, to: 20 },
    { curve: 'supply', seriesId: 's', from: 0, to: 15 },
  ])(
    'after animating $curve to shift.to, line and label geometry match a fresh build',
    ({ curve, seriesId, from, to }) => {
      const clock = new FakeClock();
      const animatedFake = createFakeHost();
      const animated = new BoardController(animatedFake.host, {
        scheduler: clock.scheduler,
        animationDurationMs: 300,
      });

      const af = animated.doc.add({ element: { frame: 'F' } });
      const ac = animated.doc.add({
        frameId: af.id,
        element: { curve, shift: { from, to } },
      });
      animated.sync();
      clock.step(100);
      clock.step(250);
      expect(animated.curveShift(ac.id)).toBe(to);

      // Fresh build directly at shift.to via buildTutorScene (bypasses setCurveShift).
      const freshDoc = new TutorDocument();
      const ff = freshDoc.add({ element: { frame: 'F' } });
      const fc = freshDoc.add({
        frameId: ff.id,
        element: { curve, shift: { from, to } },
      });
      const freshScene = buildTutorScene(freshDoc.list(), {
        shifts: new Map([[fc.id, to]]),
      });

      const lineId = curveElementIds.seriesLine(ac.id, seriesId);
      const freshLineId = curveElementIds.seriesLine(fc.id, seriesId);
      const freshLine = freshScene.skeletons.find((s) => s.id === freshLineId) as unknown as {
        x: number;
        y: number;
        points: readonly (readonly [number, number])[];
      };
      expectLineGeometryClose(animatedFake.byId(lineId), freshLine);

      const labelId = curveElementIds.seriesLabel(ac.id, seriesId);
      const freshLabelId = curveElementIds.seriesLabel(fc.id, seriesId);
      const animatedLabel = animatedFake.byId(labelId)!;
      const freshLabel = freshScene.skeletons.find((s) => s.id === freshLabelId) as unknown as {
        x: number;
        y: number;
      };
      expect(Math.abs(animatedLabel.x - freshLabel.x)).toBeLessThanOrEqual(1e-3);
      expect(Math.abs(animatedLabel.y - freshLabel.y)).toBeLessThanOrEqual(1e-3);
    },
  );

  it('changing shift restarts animation from the new range', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 400,
    });

    const f = controller.doc.add({ element: { frame: 'F' } });
    const c = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    clock.step(200);
    expect(controller.curveShift(c.id)).toBeGreaterThan(0);

    controller.doc.update({
      id: c.id,
      element: { curve: 'demand', shift: { from: -10, to: 30 } },
    });
    controller.sync();

    expect(controller.isAnimating(c.id)).toBe(true);
    expect(controller.curveShift(c.id)).toBe(-10);
    expect(clock.pendingCount()).toBe(1);

    clock.step(400);
    expect(controller.isAnimating(c.id)).toBe(false);
    expect(controller.curveShift(c.id)).toBe(30);
  });

  it('removing a curve element mid-animation cancels its animation and clears replay state', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 400,
    });

    const f = controller.doc.add({ element: { frame: 'F' } });
    const c = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    clock.step(100);
    expect(controller.isAnimating(c.id)).toBe(true);
    expect(clock.pendingCount()).toBe(1);

    const callsBeforeRemove = fake.updateCalls.length;
    controller.doc.revert({ added: c });
    controller.sync();

    expect(controller.isAnimating(c.id)).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    expect(controller.curveShift(c.id)).toBeUndefined();
    expect(controller.replay(c.id)).toBe(false);

    // Further clock ticks produce no scene updates for the removed curve.
    const callsAfterRemove = fake.updateCalls.length;
    expect(callsAfterRemove).toBe(callsBeforeRemove + 1);
    clock.step(500);
    expect(fake.updateCalls.length).toBe(callsAfterRemove);
  });

  it('replays a completed shift animation and cancels cleanly when shift is removed', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 200,
    });

    const f = controller.doc.add({ element: { frame: 'F' } });
    const c = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    clock.step(200);
    expect(controller.curveShift(c.id)).toBe(20);
    expect(controller.isAnimating(c.id)).toBe(false);

    expect(controller.replay(c.id)).toBe(true);
    expect(controller.isAnimating(c.id)).toBe(true);
    clock.step(50);
    expect(controller.curveShift(c.id)).toBeGreaterThan(0);
    expect(controller.curveShift(c.id)).toBeLessThan(20);

    clock.step(200);
    expect(controller.isAnimating(c.id)).toBe(false);
    expect(controller.curveShift(c.id)).toBe(20);

    // Removing `shift` cancels an in-flight animation.
    controller.replay(c.id);
    expect(controller.isAnimating(c.id)).toBe(true);
    controller.doc.update({ id: c.id, element: { curve: 'demand' } });
    controller.sync();
    expect(controller.isAnimating(c.id)).toBe(false);
    expect(clock.pendingCount()).toBe(0);
  });

  it('pauses active animations when hidden and snaps to exact shift.to', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 400,
    });

    const f = controller.doc.add({ element: { frame: 'F' } });
    const c = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    clock.step(100);
    expect(controller.isAnimating(c.id)).toBe(true);
    expect(controller.curveShift(c.id)).toBeLessThan(20);

    clock.hidden = true;
    controller.pauseAnimationsIfHidden();

    expect(controller.isAnimating(c.id)).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    expect(controller.curveShift(c.id)).toBe(20);
    expect(controller.guard()).toEqual([]);
  });

  it('does not mutate animator state when sync throws unknown_curve', () => {
    const clock = new FakeClock();
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 400,
    });

    const f = controller.doc.add({ element: { frame: 'F' } });
    const active = controller.doc.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    clock.step(100);
    const shiftBeforeError = controller.curveShift(active.id);
    expect(controller.isAnimating(active.id)).toBe(true);

    // 1. Adding an unknown curve fails validation before animator state is touched.
    const badAdd = controller.doc.add({
      frameId: f.id,
      element: { curve: 'does-not-exist', shift: { from: 0, to: 10 } },
    });
    expectBoardErrorCode(() => controller.sync(), 'unknown_curve');
    expect(controller.isAnimating(active.id)).toBe(true);
    expect(controller.curveShift(active.id)).toBe(shiftBeforeError);
    expect(clock.pendingCount()).toBe(1);

    // Reverting the bad element lets the original animation keep running undisturbed.
    controller.doc.revert({ added: badAdd });

    // 2. Updating the active curve to an unknown id also leaves its animation intact.
    const { before } = controller.doc.update({
      id: active.id,
      element: { curve: 'still-missing', shift: { from: 5, to: 25 } },
    });
    expectBoardErrorCode(() => controller.sync(), 'unknown_curve');
    expect(controller.isAnimating(active.id)).toBe(true);
    expect(controller.curveShift(active.id)).toBe(shiftBeforeError);
    expect(clock.pendingCount()).toBe(1);

    controller.doc.revert({ before });
    clock.step(300);
    expect(controller.isAnimating(active.id)).toBe(false);
    expect(controller.curveShift(active.id)).toBe(20);
    expect(controller.replay(active.id)).toBe(true);
  });
});
