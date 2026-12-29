import { describe, expect, it, vi } from 'vitest';
import type {
  ExcalidrawElement,
  ExcalidrawLinearElement,
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { AnswerFramePrimitive, Verdict } from '@tutor/contracts';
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
        // Like the real one: a text gets the size it measures, whatever the skeleton says.
        width:
          type === 'text' ? 40 : typeof sk.width === 'number' ? sk.width : (lineSize?.width ?? 0),
        height:
          type === 'text'
            ? 20
            : typeof sk.height === 'number'
              ? sk.height
              : (lineSize?.height ?? 0),
        angle: 0,
        version: 1,
        versionNonce: 1,
        updated: 1,
        // Like the real one, which numbers the elements of each call from the start.
        index: `a${out.length}`,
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

import {
  BoardController,
  DEFAULT_CANVAS_BACKGROUND,
  VOID_CHECK_GUARD_MS,
  type ExcalidrawHost,
} from './controller';
import { curveElementIds } from './curves';
import { BoardApiError } from './errors';
import { TutorDocument } from './tutor/document';
import { ANSWER_TITLE, buildTutorScene } from './tutor/scene';
import {
  VERDICT_PANEL_EXPECTED_HEIGHT_PX,
  VERDICT_PANEL_GAP_PX,
  verdictSpaceBelow,
} from './verdict/geometry';
import { DEFAULT_LAYOUT_OPTIONS } from './layout';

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
  let newElement: ExcalidrawElement | null = null;
  let editingTextElement: ExcalidrawElement | null = null;
  let selectedElementIds: Record<string, true> = {};
  const files: BinaryFiles = {};
  const updateCalls: { elements?: readonly ExcalidrawElement[]; captureUpdate?: unknown }[] = [];

  const host: ExcalidrawHost = {
    addFiles: vi.fn((incoming: Parameters<ExcalidrawHost['addFiles']>[0]) => {
      for (const f of incoming) files[f.id] = f;
    }),
    getAppState: () =>
      ({ selectedElementIds, newElement, editingTextElement }) as unknown as AppState,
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
    setNewElement: (el: ExcalidrawElement | null) => {
      newElement = el;
    },
    setEditingTextElement: (el: ExcalidrawElement | null) => {
      editingTextElement = el;
    },
    setSelectedElementIds: (ids: Record<string, true>) => {
      selectedElementIds = ids;
    },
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

describe('BoardController diagram of blocks', () => {
  it('its texts keep the box of the layout, not the measured one', () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Крок 1' } });
    const { id } = controller.doc.add({
      frameId: f.id,
      element: {
        diagram: 'blocks',
        blocks: [
          { id: 'a', label: 'Держава' },
          { id: 'b', label: 'Податки' },
        ],
        arrows: [{ from: 'a', to: 'b', label: 'ДОВГОСТРОКОВА' }],
      },
    });
    controller.sync();
    const block = fake.byId(`${id}::block-0`)!;
    const text = fake.byId(`${id}::text-0`)!;
    expect(text).toMatchObject({ x: block.x, width: block.width, height: block.height - 20 });
    // The mock measures every text as 40x20.
    expect(fake.byId(`${id}::label-0`)!.width).toBeGreaterThan(130);
  });
});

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

describe('BoardController answer state, submitCheck, and frame isolation', () => {
  const pushStudentStroke = (
    fake: ReturnType<typeof createFakeHost>,
    over: Partial<MockElement> & { id: string; frameId: string | null },
  ) => {
    const stroke: MockElement = {
      type: 'freedraw',
      x: 0,
      y: 0,
      width: 40,
      height: 20,
      angle: 0,
      version: 1,
      versionNonce: 1,
      updated: 1,
      index: null,
      isDeleted: false,
      locked: false,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      groupIds: [],
      link: null,
      points: [
        [0, 0],
        [40, 20],
      ],
      ...over,
    };
    fake.host.updateScene({
      elements: [...fake.elements(), stroke as unknown as ExcalidrawElement],
      captureUpdate: 'NEVER',
    });
  };

  it('persists answer state across syncs, keeps confidence off canvas, and removes state when frame is removed', () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Step' } });
    const a = controller.doc.add({
      frameId: f.id,
      element: { answer: 'mt-1', check: 'number', unit: 'грн' },
    });
    controller.sync();

    // Ambiguous input keeps raw text but yields null answerValue
    controller.setAnswerRawNumber(a.id, '1,000');
    expect(controller.answerState(a.id).rawNumber).toBe('1,000');
    expect(controller.answerState(a.id).numberStatus).toBe('invalid');
    expect(controller.answerValue(a.id)).toBeNull();

    // Valid input + confidence
    controller.setAnswerRawNumber(a.id, '3,5');
    controller.setAnswerConfidence(a.id, 'confident');
    expect(controller.answerValue(a.id)).toEqual({ check: 'number', value: 3.5, raw: '3,5' });

    // Survives another sync
    controller.sync();
    expect(controller.answerValue(a.id)).toEqual({ check: 'number', value: 3.5, raw: '3,5' });
    expect(controller.answerState(a.id).confidence).toBe('confident');

    // Confidence is never written to any scene element
    const serializedScene = JSON.stringify(fake.elements());
    expect(serializedScene).not.toContain('confident');

    // Removed when the answer frame is removed from the document
    controller.doc.revert({ added: a });
    controller.sync();
    expect(controller.answerValue(a.id)).toBeNull();
    expect(controller.answerState(a.id).confidence).toBeNull();
  });

  it('prevents double submit via host pending flag and unresolved async onCheck promise', async () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Step' } });
    const a = controller.doc.add({
      frameId: f.id,
      element: { answer: 'mt-1', check: 'direction', directions: ['left', 'right'] },
    });
    controller.sync();

    let resolveCheck: () => void = () => {};
    const onCheck = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCheck = resolve;
        }),
    );

    // Disabled before confidence and value
    expect(controller.submitCheck(a.id, onCheck)).toBe(false);
    controller.setAnswerDirection(a.id, 'right');
    expect(controller.submitCheck(a.id, onCheck)).toBe(false);
    controller.setAnswerConfidence(a.id, 'unsure');

    // Host pending blocks submission
    controller.setCheckPending(true);
    expect(controller.canSubmitAnswer(a.id)).toBe(false);
    expect(controller.submitCheck(a.id, onCheck)).toBe(false);
    expect(onCheck).not.toHaveBeenCalled();

    // First submit succeeds; second submit blocked while async promise is unresolved
    controller.setCheckPending(false);
    expect(controller.submitCheck(undefined, onCheck)).toBe(true);
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(onCheck).toHaveBeenCalledWith({
      frameId: a.id,
      taskId: 'mt-1',
      confidence: 'unsure',
      answer: { check: 'direction', value: 'right' },
    });
    expect(controller.submitCheck(a.id, onCheck)).toBe(false);
    expect(onCheck).toHaveBeenCalledTimes(1);

    // After promise settles, submit is enabled again
    resolveCheck();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.canSubmitAnswer(a.id)).toBe(true);
  });

  it('releases the in-flight guard when onCheck throws or rejects, and refuses re-entry', async () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Step' } });
    const a = controller.doc.add({
      frameId: f.id,
      element: { answer: 'mt-num', check: 'number' },
    });
    controller.sync();
    controller.setAnswerRawNumber(a.id, '7');
    controller.setAnswerConfidence(a.id, 'unsure');

    expect(() =>
      controller.submitCheck(a.id, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(controller.isCheckInFlight(a.id)).toBe(false);
    expect(controller.canSubmitAnswer(a.id)).toBe(true);

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(controller.submitCheck(a.id, () => Promise.reject(new Error('offline')))).toBe(true);
    expect(controller.submitCheck(a.id, () => {})).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.canSubmitAnswer(a.id)).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();

    let reentered: boolean | null = null;
    const onCheck = () => {
      reentered = controller.submitCheck(a.id, onCheck);
    };
    expect(controller.submitCheck(a.id, onCheck)).toBe(true);
    expect(reentered).toBe(false);
  });

  it('isolates frameContent to target frame and free-canvas overlaps only', () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Step' } });
    const a = controller.doc.add({
      frameId: f.id,
      element: { answer: 'mt-free', check: 'freehand' },
    });
    controller.sync();

    const frameRect = fake.byId(a.id)!;
    pushStudentStroke(fake, {
      id: 'stroke-in',
      frameId: a.id,
      x: frameRect.x + 20,
      y: frameRect.y + 20,
      width: 50,
      height: 20,
    });
    pushStudentStroke(fake, {
      id: 'stroke-other-overlap',
      frameId: f.id,
      x: frameRect.x + 10,
      y: frameRect.y + 10,
      width: 60,
      height: 30,
    });
    pushStudentStroke(fake, {
      id: 'stroke-free-outside',
      frameId: null,
      x: frameRect.x + frameRect.width + 200,
      y: frameRect.y + 200,
      width: 40,
      height: 20,
    });
    pushStudentStroke(fake, {
      id: 'stroke-free-crossing',
      frameId: null,
      x: frameRect.x - 20,
      y: frameRect.y + 80,
      width: 80,
      height: 20,
    });

    const contentIds = controller.frameContent(a.id).elements.map((e) => e.id);
    expect(contentIds).toContain(a.id);
    expect(contentIds).toContain('stroke-in');
    expect(contentIds).toContain('stroke-free-crossing');
    expect(contentIds).not.toContain('stroke-other-overlap');
    expect(contentIds).not.toContain('stroke-free-outside');
    expect(controller.countStudentAnswerMarksInFrame(a.id)).toBe(2);

    // Freehand enabled rule responds to student strokes + confidence
    const onCheck = vi.fn();
    expect(controller.canSubmitAnswer(a.id)).toBe(false);
    controller.setAnswerConfidence(a.id, 'guessing');
    expect(controller.canSubmitAnswer(a.id)).toBe(true);
    expect(controller.submitCheck(a.id, onCheck)).toBe(true);
    expect(onCheck).toHaveBeenCalledWith({
      frameId: a.id,
      taskId: 'mt-free',
      confidence: 'guessing',
      answer: null,
    });

    const listener = vi.fn();
    controller.subscribeAnswers(listener);
    // Strokes pushed since `sync()` are a count change: one notification, none when unchanged.
    controller.notifyIfAnswerMarksChanged();
    expect(listener).toHaveBeenCalledTimes(1);
    controller.notifyIfAnswerMarksChanged();
    expect(listener).toHaveBeenCalledTimes(1);
    pushStudentStroke(fake, {
      id: 'stroke-in-2',
      frameId: a.id,
      x: frameRect.x + 30,
      y: frameRect.y + 50,
      width: 40,
      height: 20,
    });
    controller.notifyIfAnswerMarksChanged();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('BoardController active answer frame', () => {
  type Mutable = { x: number; y: number; points: [number, number][]; version: number };

  /** Three answer frames: mt-1 and mt-2 structured, mt-3 freehand. */
  function setup() {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    // The board allows one answer frame per tutor frame.
    const add = (element: AnswerFramePrimitive) => {
      const frameId = controller.doc.add({ element: { frame: 'Step' } }).id;
      return controller.doc.add({ frameId, element }).id;
    };
    const remove = (id: string) => controller.doc.revert({ added: controller.doc.get(id)! });
    const a = add({ answer: 'mt-1', check: 'number' });
    const b = add({ answer: 'mt-2', check: 'number' });
    const c = add({ answer: 'mt-3', check: 'freehand' });
    controller.sync();
    const sent: string[] = [];
    const submit = () =>
      controller.submitCheck(undefined, (p) => {
        sent.push(p.taskId);
        return Promise.resolve();
      });
    const answer = (id: string) => {
      controller.setAnswerRawNumber(id, '1');
      controller.setAnswerConfidence(id, 'unsure');
    };
    const draw = (frameId: string, strokeId: string) => {
      const r = fake.byId(frameId)!;
      const stroke = studentStroke(
        strokeId,
        r.x + 5,
        r.y + 5,
        [
          [0, 0],
          [10, 2],
        ],
        frameId,
      );
      fake.host.updateScene({ elements: [...fake.elements(), stroke] as never });
      controller.notifyIfAnswerMarksChanged();
      return stroke as unknown as Mutable;
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { fake, controller, add, remove, a, b, c, sent, submit, answer, draw, settle };
  }

  it('sends the only ready frame, and nothing when two are ready and untouched', () => {
    const t = setup();
    const spare = t.add({ answer: 'mt-9', check: 'number' });
    t.controller.sync();
    t.answer(t.a);
    t.answer(t.b);
    t.answer(spare);
    // The frame touched last goes away: two ready frames remain and nothing points at one.
    t.remove(spare);
    t.controller.sync();
    expect(t.submit()).toBe(false);
    t.remove(t.b);
    t.controller.sync();
    expect(t.submit()).toBe(true);
    expect(t.sent).toEqual(['mt-1']);
  });

  it('a stroke inside a frame makes it the target, even over an earlier widget input', () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.c, 'confident');
    t.answer(t.a);
    t.draw(t.c, 'k1');
    expect(t.submit()).toBe(true);
    expect(t.sent).toEqual(['mt-3']);
  });

  it('focus on a widget makes its frame the target', () => {
    const t = setup();
    t.answer(t.a);
    t.answer(t.b);
    t.controller.markInteraction(t.a);
    expect(t.submit()).toBe(true);
    expect(t.sent).toEqual(['mt-1']);
  });

  it('never falls back to another frame while the touched one is not ready', () => {
    const t = setup();
    t.answer(t.a);
    t.controller.setAnswerRawNumber(t.b, '2');
    expect(t.submit()).toBe(false);
    expect(t.sent).toEqual([]);
  });

  it('a new answer frame does not leave the sent one as the target', async () => {
    const t = setup();
    t.answer(t.a);
    expect(t.submit()).toBe(true);
    await t.settle();
    t.add({ answer: 'mt-4', check: 'number' });
    t.controller.sync();
    expect(t.submit()).toBe(false);
    expect(t.sent).toEqual(['mt-1']);
    // Touching it again makes it the target again.
    t.controller.markInteraction(t.a);
    expect(t.submit()).toBe(true);
  });

  it('a new question in another existing frame clears an already sent active frame', async () => {
    const t = setup();
    t.answer(t.a);
    expect(t.submit()).toBe(true);
    await t.settle();
    t.controller.doc.update({ id: t.b, element: { answer: 'mt-2b', check: 'number' } });
    t.controller.sync();
    expect(t.submit()).toBe(false);
    expect(t.sent).toEqual(['mt-1']);
    // Touching `a` again restores it as the target.
    t.controller.markInteraction(t.a);
    expect(t.submit()).toBe(true);
    expect(t.sent).toEqual(['mt-1', 'mt-1']);
  });

  it('version bumps of old strokes after a tutor update do not move the target', () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.c, 'confident');
    const stroke = t.draw(t.c, 'k1');
    t.answer(t.a);
    stroke.version++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.submit()).toBe(true);
    expect(t.sent).toEqual(['mt-1']);
  });

  it('a new taskId drops answer and confidence and releases the in-flight guard', async () => {
    const t = setup();
    t.answer(t.a);
    let finishOld: () => void = () => {};
    t.controller.submitCheck(t.a, () => new Promise<void>((resolve) => (finishOld = resolve)));
    t.controller.doc.update({ id: t.a, element: { answer: 'mt-1b', check: 'number' } });
    t.controller.sync();
    expect(t.controller.answerState(t.a).confidence).toBeNull();
    expect(t.controller.answerValue(t.a)).toBeNull();
    expect(t.controller.canSubmitAnswer(t.a)).toBe(false);
    t.answer(t.a);
    t.controller.submitCheck(t.a, () => new Promise<void>(() => {}));
    finishOld();
    await t.settle();
    // The settled check of the old question must not release the new one.
    expect(t.controller.isCheckInFlight(t.a)).toBe(true);
  });

  it('counts a freehand stroke only when its ink is inside the frame', () => {
    const t = setup();
    const r = t.fake.byId(t.c)!;
    const around = studentStroke('around', r.x - 10, r.y + 10, [
      [0, 0],
      [0, -40],
      [r.width, -40],
    ]);
    t.fake.host.updateScene({ elements: [...t.fake.elements(), around] as never });
    expect(t.controller.countStudentAnswerMarksInFrame(t.c)).toBe(0);
    const stroke = around as unknown as Mutable;
    stroke.points = [...stroke.points, [r.width / 2, 20]];
    stroke.version++;
    expect(t.controller.countStudentAnswerMarksInFrame(t.c)).toBe(1);
    t.fake.host.updateScene({ elements: t.fake.elements().filter((e) => e.id !== 'around') });
    expect(t.controller.countStudentAnswerMarksInFrame(t.c)).toBe(0);
  });

  it('blocks a double submit when onCheck returns nothing', () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.answer(t.a);
      const onCheck = vi.fn();
      expect(t.controller.submitCheck(t.a, onCheck)).toBe(true);
      expect(t.controller.submitCheck(t.a, onCheck)).toBe(false);
      vi.advanceTimersByTime(VOID_CHECK_GUARD_MS);
      expect(t.controller.submitCheck(t.a, onCheck)).toBe(true);
      expect(onCheck).toHaveBeenCalledTimes(2);
      t.controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A student freedraw element as Excalidraw stores it: `x`/`y` is the start, points relative. */
function studentStroke(
  id: string,
  x: number,
  y: number,
  points: readonly (readonly [number, number])[],
  frameId: string | null = null,
): ExcalidrawElement {
  return {
    id,
    type: 'freedraw',
    x,
    y,
    ...sizeFromPoints(points),
    angle: 0,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    frameId,
    points,
    pressures: points.map(() => 0.5),
  } as unknown as ExcalidrawElement;
}

describe('BoardController onChange cost (frame budget)', () => {
  const FRAMES = 8;
  const STROKES = 500;
  const POINTS = 200;
  const BUDGET_MS = 2;

  it(`stays within ${BUDGET_MS} ms per change while a stroke is drawn (8 frames, 500×200 points)`, () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    for (let i = 0; i < FRAMES; i++) {
      const f = controller.doc.add({ element: { frame: `F${i}` } });
      controller.doc.add({ frameId: f.id, element: { answer: `mt-${i}`, check: 'freehand' } });
    }
    controller.sync();

    // Free-canvas ink far from every frame: the worst case, no early hit while testing it.
    const wave = (n: number) => Array.from({ length: n }, (_, j) => [j, (j % 7) - 3] as const);
    const strokes = Array.from({ length: STROKES }, (_, i) =>
      studentStroke(`s${i}`, 5000 + (i % 20) * 250, (i % 25) * 30, wave(POINTS)),
    );
    fake.host.updateScene({ elements: [...fake.elements(), ...strokes] as never });
    const onChange = () => {
      controller.guard();
      controller.deselectTutor({ selectedElementIds: {} });
      controller.notifyIfAnswerMarksChanged();
    };
    onChange();

    const drawn = studentStroke('live', 5000, 2000, [[0, 0]]) as unknown as {
      points: readonly (readonly [number, number])[];
      version: number;
      width: number;
      height: number;
    };
    fake.host.updateScene({ elements: [...fake.elements(), drawn] as never });
    // Other processes can only make a run slower. Code over the budget is over it in every run.
    const medians: number[] = [];
    while (medians.length < 8 && !medians.some((m) => m <= BUDGET_MS)) {
      const times: number[] = [];
      drawn.points = [[0, 0]];
      for (let i = 1; i <= POINTS; i++) {
        // Excalidraw mutates the element in place and bumps its version.
        drawn.points = [...drawn.points, [i, i % 5]];
        drawn.width = i;
        drawn.height = 4;
        drawn.version++;
        const t0 = performance.now();
        onChange();
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const p50 = times[Math.floor(times.length * 0.5)]!;
      const p95 = times[Math.floor(times.length * 0.95)]!;
      console.info(`[board-bench] onChange p50=${p50.toFixed(3)} ms p95=${p95.toFixed(3)} ms`);
      medians.push(p50);
    }
    expect(Math.min(...medians)).toBeLessThanOrEqual(BUDGET_MS);
  }, 60_000);
});

describe('BoardController verdict lifecycle and stale tracking', () => {
  function setupVerdict() {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f1 = controller.doc.add({ element: { frame: 'Step 1' } }).id;
    const textId = controller.doc.add({ frameId: f1, element: { text: 'Condition' } }).id;
    const a1 = controller.doc.add({
      frameId: f1,
      element: { answer: 'mt-1', check: 'freehand' },
    }).id;
    const f2 = controller.doc.add({ element: { frame: 'Step 2' } }).id;
    const a2 = controller.doc.add({
      frameId: f2,
      element: { answer: 'mt-2', check: 'number', unit: 'грн' },
    }).id;
    controller.sync();

    const makeVerdict = (over: Partial<Verdict> = {}): Verdict => ({
      taskId: 'mt-1',
      frameId: a1,
      status: 'partial',
      summary: 'Перевір знак.',
      comments: [{ text: 'Тут мінус', region: { x: 0.2, y: 0.3, width: 0.3, height: 0.2 } }],
      checkedBy: 'model',
      ...over,
    });

    const addStroke = (
      id: string,
      frameId: string | null,
      x: number,
      y: number,
      points: readonly (readonly [number, number])[] = [
        [0, 0],
        [30, 10],
      ],
    ) => {
      const s = studentStroke(id, x, y, points, frameId);
      fake.host.updateScene({ elements: [...fake.elements(), s] as never });
      controller.notifyIfAnswerMarksChanged();
      return s;
    };

    return { fake, controller, f1, textId, a1, f2, a2, makeVerdict, addStroke };
  }

  it('shows, replaces, and clears a verdict without touching Excalidraw scene elements', () => {
    const t = setupVerdict();
    const sceneBefore = JSON.stringify(t.fake.elements());
    const callsBefore = t.fake.updateCalls.length;
    const listener = vi.fn();
    t.controller.subscribeVerdicts(listener);

    const v1 = t.makeVerdict();
    expect(t.controller.showVerdict(v1)).toBe(t.a1);
    expect(t.controller.verdict(t.a1)).toEqual(v1);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    // Replace with a newer verdict.
    const v2 = t.makeVerdict({ status: 'correct', summary: 'Правильно!', comments: [] });
    t.controller.showVerdict(v2);
    expect(t.controller.verdict(t.a1)).toEqual(v2);
    expect(listener).toHaveBeenCalledTimes(2);

    // Scene elements and updateScene call count stay completely untouched (not in undo stack).
    expect(t.fake.updateCalls.length).toBe(callsBefore);
    expect(JSON.stringify(t.fake.elements())).toBe(sceneBefore);

    expect(t.controller.clearVerdict(t.a1)).toBe(true);
    expect(t.controller.verdict(t.a1)).toBeNull();
    expect(t.controller.clearVerdict(t.a1)).toBe(false);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('rejects unknown frames, non-answer frames, invalid inputs, and mismatched taskId', () => {
    const t = setupVerdict();
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict({ frameId: 'missing' })),
      'not_found',
    );
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict({ frameId: t.f1 })),
      'not_found',
    );
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict({ frameId: t.textId })),
      'not_found',
    );
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict({ taskId: 'wrong-task' })),
      'conflict',
    );
    expectBoardErrorCode(
      () => t.controller.showVerdict({ ...t.makeVerdict(), frameId: undefined }),
      'invalid_input',
    );
    expectBoardErrorCode(() => t.controller.showVerdict(t.makeVerdict(), t.a2), 'invalid_input');
    expectBoardErrorCode(() => t.controller.clearVerdict('missing'), 'not_found');
    expectBoardErrorCode(() => t.controller.clearVerdict(t.f1), 'not_found');
    expectBoardErrorCode(() => t.controller.clearVerdict('../bad'), 'invalid_input');

    // Rejected verdicts are never stored or displayed.
    expect(t.controller.verdict(t.a1)).toBeNull();
    expect(t.controller.verdict(t.a2)).toBeNull();
  });

  it('clears the verdict when the answer frame is deleted or gets a new taskId', () => {
    const t = setupVerdict();
    t.controller.showVerdict(t.makeVerdict());
    t.controller.showVerdict(t.makeVerdict({ frameId: t.a2, taskId: 'mt-2', checkedBy: 'code' }));

    // Changing taskId on a2 clears only a2's verdict.
    t.controller.doc.update({
      id: t.a2,
      element: { answer: 'mt-2b', check: 'number', unit: 'грн' },
    });
    t.controller.sync();
    expect(t.controller.verdict(t.a2)).toBeNull();
    expect(t.controller.verdict(t.a1)).not.toBeNull();

    // Deleting a1 clears a1's verdict.
    t.controller.doc.revert({ added: t.controller.doc.get(t.a1)! });
    t.controller.sync();
    expect(t.controller.verdict(t.a1)).toBeNull();
  });

  it('marks a verdict stale on answer edit (widget or ink inside frame) without clearing it', () => {
    const t = setupVerdict();
    t.controller.showVerdict(t.makeVerdict());
    t.controller.showVerdict(t.makeVerdict({ frameId: t.a2, taskId: 'mt-2', checkedBy: 'code' }));

    // Confidence change alone does not mark verdict stale.
    t.controller.setAnswerConfidence(t.a2, 'confident');
    expect(t.controller.verdictEntry(t.a2)?.stale).toBe(false);

    // Focusing does not mark verdict stale.
    t.controller.markInteraction(t.a2);
    expect(t.controller.verdictEntry(t.a2)?.stale).toBe(false);

    // Changing numeric answer marks a2 stale (but keeps it visible).
    t.controller.setAnswerRawNumber(t.a2, '42');
    expect(t.controller.verdictEntry(t.a2)?.stale).toBe(true);
    expect(t.controller.verdict(t.a2)).not.toBeNull();

    // Showing a fresh verdict resets stale to false.
    t.controller.showVerdict(
      t.makeVerdict({ frameId: t.a2, taskId: 'mt-2', status: 'correct', checkedBy: 'code' }),
    );
    expect(t.controller.verdictEntry(t.a2)?.stale).toBe(false);

    // Drawing outside a1 does not mark a1 stale.
    t.addStroke('outside', null, 9000, 9000);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // Drawing inside a1 marks a1 stale.
    const r = t.fake.byId(t.a1)!;
    t.addStroke('inside', t.a1, r.x + 20, r.y + 20);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);

    // Erasing ink inside a1 also marks a fresh verdict stale.
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    t.fake.host.updateScene({ elements: t.fake.elements().filter((e) => e.id !== 'inside') });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);
  });

  it('does not mark a verdict stale when the tutor moves or resizes the frame', () => {
    const t = setupVerdict();
    const r = t.fake.byId(t.a1)!;
    // Both a bound stroke and a free-canvas stroke sit inside the answer frame.
    const bound = t.addStroke('bound-s', t.a1, r.x + 20, r.y + 20);
    const free = t.addStroke('free-s', null, r.x + 20, r.y + 60);
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(2);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // 1. Tutor shifts the frame away (simulates a new layout) AND bumps stroke versions.
    const moved = { ...r, x: r.x + 600, y: r.y + 600, version: r.version + 1 };
    const boundBumped = {
      ...bound,
      version: bound.version + 1,
      versionNonce: bound.versionNonce + 1,
    };
    const freeBumped = {
      ...free,
      version: free.version + 1,
      versionNonce: free.versionNonce + 1,
    };
    t.fake.host.updateScene({
      elements: t.fake.elements().map((e) => {
        if (e.id === t.a1) return moved;
        if (e.id === 'bound-s') return boundBumped;
        if (e.id === 'free-s') return freeBumped;
        return e;
      }),
    });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // 2. Tutor moves the frame back over the existing strokes: must not trigger `touched`.
    const movedBack = { ...moved, x: r.x, y: r.y, version: moved.version + 1 };
    t.fake.host.updateScene({
      elements: t.fake.elements().map((e) => (e.id === t.a1 ? movedBack : e)),
    });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(2);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // 3. Tutor resizes the frame smaller so both strokes fall outside, then larger over a third.
    const shrunk = { ...movedBack, width: 10, height: 10, version: movedBack.version + 1 };
    t.fake.host.updateScene({
      elements: t.fake.elements().map((e) => (e.id === t.a1 ? shrunk : e)),
    });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    const outside = t.addStroke('outside-later', null, r.x + 250, r.y + 20);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    const grown = { ...shrunk, width: 400, height: 300, version: shrunk.version + 1 };
    t.fake.host.updateScene({
      elements: t.fake.elements().map((e) => (e.id === t.a1 ? grown : e)),
    });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(3);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    expect(outside).toBeDefined();
  });

  it('marks a verdict stale when the student moves a stroke out, erases it, or undoes either', () => {
    const t = setupVerdict();
    const r = t.fake.byId(t.a1)!;
    const stroke = t.addStroke('move-me', t.a1, r.x + 20, r.y + 20) as unknown as {
      x: number;
      y: number;
      version: number;
      versionNonce: number;
      isDeleted: boolean;
    };
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // Student moves the stroke outside the frame.
    const origX = stroke.x;
    const origY = stroke.y;
    stroke.x = r.x + r.width + 200;
    stroke.y = r.y + r.height + 200;
    stroke.version++;
    stroke.versionNonce++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);

    // Student undoes the move (stroke returns inside).
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    stroke.x = origX;
    stroke.y = origY;
    stroke.version++;
    stroke.versionNonce++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);

    // Student erases the stroke.
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    stroke.isDeleted = true;
    stroke.version++;
    stroke.versionNonce++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);

    // Student undoes the erase (stroke reappears inside).
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    stroke.isDeleted = false;
    stroke.version++;
    stroke.versionNonce++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);
  });
});

describe('BoardController old strokes after question change (BOARD-06 follow-up)', () => {
  function setup() {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f1 = controller.doc.add({ element: { frame: 'Step 1' } }).id;
    const a1 = controller.doc.add({
      frameId: f1,
      element: { answer: 'mt-1', check: 'freehand' },
    }).id;
    const f2 = controller.doc.add({ element: { frame: 'Step 2' } }).id;
    const a2 = controller.doc.add({
      frameId: f2,
      element: { answer: 'mt-2', check: 'freehand' },
    }).id;
    controller.sync();

    const addStroke = (
      id: string,
      frameId: string | null,
      x: number,
      y: number,
      points: readonly (readonly [number, number])[] = [
        [0, 0],
        [30, 10],
      ],
      isDeleted = false,
    ) => {
      const s = { ...studentStroke(id, x, y, points, frameId), isDeleted };
      fake.host.updateScene({ elements: [...fake.elements(), s] as never });
      controller.notifyIfAnswerMarksChanged();
      return s;
    };

    return { fake, controller, f1, a1, f2, a2, addStroke };
  }

  it('excludes old bound and free-canvas strokes from ink count and snapshotFrame without deleting them', () => {
    const t = setup();
    const r1 = t.fake.byId(t.a1)!;
    const r2 = t.fake.byId(t.a2)!;

    t.addStroke('old-bound', t.a1, r1.x + 20, r1.y + 20);
    t.addStroke('old-free', null, r1.x - 10, r1.y + 40, [
      [0, 0],
      [60, 0],
    ]);
    t.addStroke('other-frame', t.a2, r2.x + 20, r2.y + 20);

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(2);
    expect(t.controller.countStudentAnswerMarksInFrame(t.a2)).toBe(1);
    t.controller.setAnswerConfidence(t.a1, 'confident');
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);

    // Replace question on a1 (and add long text to f1 to shift a1's layout position).
    t.controller.doc.add({
      frameId: t.f1,
      element: { text: 'Додаткова довга умова\n'.repeat(10) },
    });
    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-new', check: 'freehand' },
    });
    t.controller.sync();

    // Handwriting is NOT deleted from the Excalidraw scene.
    expect(t.fake.byId('old-bound')).toBeDefined();
    expect(t.fake.byId('old-free')).toBeDefined();

    // Excluded from ink count and snapshotFrame of a1; a2 is unaffected.
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.countStudentAnswerMarksInFrame(t.a2)).toBe(1);
    const snapIds = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(snapIds).not.toContain('old-bound');
    expect(snapIds).not.toContain('old-free');
    t.controller.setAnswerConfidence(t.a1, 'confident');
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);

    // Editing/moving an old stroke (same id) still keeps it excluded.
    const moved = t.fake.byId('old-bound')! as unknown as {
      x: number;
      y: number;
      version: number;
    };
    const r1New = t.fake.byId(t.a1)!;
    moved.x = r1New.x + 30;
    moved.y = r1New.y + 30;
    moved.version++;
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).not.toContain('old-bound');

    // A brand-new stroke drawn for the new question IS counted and included in snapshotFrame.
    t.addStroke('new-stroke', t.a1, r1New.x + 25, r1New.y + 25);
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).toContain('new-stroke');

    // Second reset unions old exclusions: BOTH mt-1 and mt-1-new strokes are excluded from mt-1-v3.
    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-v3', check: 'freehand' },
    });
    t.controller.sync();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    const snapIdsV3 = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(snapIdsV3).not.toContain('old-bound');
    expect(snapIdsV3).not.toContain('old-free');
    expect(snapIdsV3).not.toContain('new-stroke');
  });

  it('keeps an erased old stroke excluded if undo restores it after question change', () => {
    const t = setup();
    const r1 = t.fake.byId(t.a1)!;
    const deleted = t.addStroke('erased-old', t.a1, r1.x + 20, r1.y + 20, undefined, true);

    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-after-erase', check: 'freehand' },
    });
    t.controller.sync();

    // Simulate Ctrl+Z bringing back the erased stroke with the same id.
    (deleted as unknown as { isDeleted: boolean; version: number }).isDeleted = false;
    (deleted as unknown as { isDeleted: boolean; version: number }).version++;
    t.controller.notifyIfAnswerMarksChanged();

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).not.toContain('erased-old');
  });

  it('excludes an old free stroke under the NEW frame rectangle after layout shift while preserving other-frame strokes', () => {
    const t = setup();
    const r1Old = t.fake.byId(t.a1)!;

    // Predict where `a1` and `a2` land after adding a long block of text to `f1`.
    const probeDoc = new TutorDocument();
    const pf1 = probeDoc.add({ element: { frame: 'Step 1' } }).id;
    const pa1 = probeDoc.add({
      frameId: pf1,
      element: { answer: 'mt-1-shifted', check: 'freehand' },
    }).id;
    const pf2 = probeDoc.add({ element: { frame: 'Step 2' } }).id;
    const pa2 = probeDoc.add({
      frameId: pf2,
      element: { answer: 'mt-2', check: 'freehand' },
    }).id;
    probeDoc.add({
      frameId: pf1,
      element: { text: 'Додаткова умова\n'.repeat(18) },
    });
    // Between the two steps there is room for a verdict card.
    const spaceBelow = new Map([[pa1, verdictSpaceBelow(VERDICT_PANEL_EXPECTED_HEIGHT_PX, 1)]]);
    const shiftedFrames = buildTutorScene(probeDoc.list(), { spaceBelow }).frames;
    const shiftedRect = shiftedFrames[pa1]!;
    const r2New = shiftedFrames[pa2]!;
    // Sanity check: the new rectangle bottom actually moved below the old rectangle bottom.
    expect(shiftedRect.y + shiftedRect.h).toBeGreaterThan(r1Old.y + r1Old.height + 40);

    // Place a free stroke strictly below the OLD rectangle of `a1` so it lands inside the NEW rect.
    const freeUnderNewY = Math.min(shiftedRect.y + shiftedRect.h - 20, r1Old.y + r1Old.height + 20);
    t.addStroke('free-under-new', null, shiftedRect.x + 20, freeUnderNewY, [
      [0, 0],
      [40, 0],
    ]);
    // Place a stroke bound to `a2` inside its post-shift rect, plus one starting in `a2` that
    // crosses into `a1`'s new rectangle.
    t.addStroke('bound-to-a2', t.a2, r2New.x + 20, r2New.y + 20);
    const crossStartX = r2New.x + 20;
    const crossStartY = r2New.y + 40;
    t.addStroke('a2-crosses-a1-new', t.a2, crossStartX, crossStartY, [
      [0, 0],
      [shiftedRect.x + 30 - crossStartX, freeUnderNewY + 5 - crossStartY],
    ]);

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);

    t.controller.doc.add({
      frameId: t.f1,
      element: { text: 'Додаткова умова\n'.repeat(18) },
    });
    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-shifted', check: 'freehand' },
    });
    t.controller.sync();

    // Old free stroke under the NEW rect is NOT deleted, NOT counted, and NOT in snapshotFrame(a1).
    expect(t.fake.byId('free-under-new')).toBeDefined();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    const a1Snap = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(a1Snap).not.toContain('free-under-new');
    expect(a1Snap).not.toContain('a2-crosses-a1-new');

    // Strokes bound to `a2` remain answers of `a2`.
    expect(t.controller.countStudentAnswerMarksInFrame(t.a2)).toBe(2);
    const a2Snap = t.controller.frameContent(t.a2).elements.map((e) => e.id);
    expect(a2Snap).toContain('bound-to-a2');
    expect(a2Snap).toContain('a2-crosses-a1-new');
  });

  it('excludes an unfinished stroke in appState.newElement at reset; the next stroke counts', () => {
    const t = setup();
    const r1 = t.fake.byId(t.a1)!;
    const r2 = t.fake.byId(t.a2)!;

    // Student started drawing a free stroke before the new question arrived (still in newElement).
    const unfinished = studentStroke(
      'in-progress',
      r1.x - 10,
      r1.y + 30,
      [
        [0, 0],
        [5, 0],
      ],
      null,
    );
    t.fake.setNewElement(unfinished);

    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-after-live', check: 'freehand' },
    });
    t.controller.sync();

    // Student finishes the stroke after the reset (Excalidraw keeps its id when committing).
    t.fake.setNewElement(null);
    const committed = {
      ...(unfinished as unknown as Record<string, unknown>),
      points: [
        [0, 0],
        [60, 10],
      ],
      width: 60,
      height: 10,
      version: 2,
    } as unknown as ExcalidrawElement;
    t.fake.host.updateScene({ elements: [...t.fake.elements(), committed] });
    t.controller.notifyIfAnswerMarksChanged();

    expect(t.fake.byId('in-progress')).toBeDefined();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).not.toContain('in-progress');

    // The NEXT stroke drawn after the reset counts normally.
    t.addStroke('next-stroke', t.a1, r1.x + 20, r1.y + 40);
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).toContain('next-stroke');

    // An unfinished stroke bound to another frame `a2` is NOT excluded from `a2`.
    const unfinishedA2 = studentStroke('in-progress-a2', r2.x + 20, r2.y + 20, [[0, 0]], t.a2);
    t.fake.setNewElement(unfinishedA2);
    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-after-live-2', check: 'freehand' },
    });
    t.controller.sync();
    t.fake.setNewElement(null);
    t.fake.host.updateScene({ elements: [...t.fake.elements(), unfinishedA2] });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a2)).toBe(1);
    expect(t.controller.frameContent(t.a2).elements.map((e) => e.id)).toContain('in-progress-a2');
  });

  it('excludes old student text and shapes from snapshotFrame after question change without deleting them', () => {
    const t = setup();
    const r1 = t.fake.byId(t.a1)!;

    const studentShape = (
      id: string,
      type: string,
      frameId: string | null,
      x: number,
      y: number,
      width = 60,
      height = 30,
    ): ExcalidrawElement =>
      ({
        id,
        type,
        frameId,
        x,
        y,
        width,
        height,
        angle: 0,
        version: 1,
        versionNonce: 1,
        isDeleted: false,
      }) as unknown as ExcalidrawElement;

    const oldBoundText = studentShape('old-text', 'text', t.a1, r1.x + 20, r1.y + 20);
    const oldBoundRect = studentShape('old-rect', 'rectangle', t.a1, r1.x + 20, r1.y + 60);
    const oldFreeArrow = {
      ...studentShape('old-arrow', 'arrow', null, r1.x - 15, r1.y + 100, 80, 10),
      points: [
        [0, 0],
        [80, 10],
      ],
    } as unknown as ExcalidrawElement;
    t.fake.host.updateScene({
      elements: [...t.fake.elements(), oldBoundText, oldBoundRect, oldFreeArrow],
    });
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).toEqual(
      expect.arrayContaining(['old-text', 'old-rect', 'old-arrow']),
    );

    // Reset question on a1.
    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-after-shapes', check: 'freehand' },
    });
    t.controller.sync();

    // Student elements are preserved in the scene (never deleted), but excluded from snapshotFrame.
    expect(t.fake.byId('old-text')).toBeDefined();
    expect(t.fake.byId('old-rect')).toBeDefined();
    expect(t.fake.byId('old-arrow')).toBeDefined();
    const afterResetIds = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(afterResetIds).not.toContain('old-text');
    expect(afterResetIds).not.toContain('old-rect');
    expect(afterResetIds).not.toContain('old-arrow');

    // New student text and shapes added after reset DO appear in snapshotFrame.
    const newText = studentShape('new-text', 'text', t.a1, r1.x + 30, r1.y + 30);
    const newRect = studentShape('new-rect', 'rectangle', t.a1, r1.x + 30, r1.y + 80);
    t.fake.host.updateScene({ elements: [...t.fake.elements(), newText, newRect] });
    const afterNewIds = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(afterNewIds).toContain('new-text');
    expect(afterNewIds).toContain('new-rect');
  });
});

describe('BoardController non-pen answer marks (BOARD-16)', () => {
  function setup() {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const f1 = controller.doc.add({ element: { frame: 'Step 1' } }).id;
    const a1 = controller.doc.add({
      frameId: f1,
      element: { answer: 'mt-1', check: 'freehand' },
    }).id;
    controller.sync();

    const makeEl = (over: Record<string, unknown>): ExcalidrawElement =>
      ({
        id: 'el-1',
        type: 'rectangle',
        frameId: a1,
        x: fake.byId(a1)!.x + 20,
        y: fake.byId(a1)!.y + 20,
        width: 80,
        height: 40,
        angle: 0,
        strokeColor: '#1e1e1e',
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 0,
        opacity: 100,
        version: 1,
        versionNonce: 1,
        updated: 1,
        index: 'a0',
        isDeleted: false,
        ...over,
      }) as unknown as ExcalidrawElement;

    const addEl = (over: Record<string, unknown>) => {
      const el = makeEl(over);
      fake.host.updateScene({ elements: [...fake.elements(), el] });
      controller.notifyIfAnswerMarksChanged();
      return el;
    };

    const replaceEl = (id: string, patch: Record<string, unknown>) => {
      fake.host.updateScene({
        elements: fake.elements().map((e) =>
          e.id === id
            ? ({
                ...(e as unknown as Record<string, unknown>),
                ...patch,
              } as unknown as ExcalidrawElement)
            : e,
        ),
      });
      controller.notifyIfAnswerMarksChanged();
    };

    const makeVerdict = (taskId = 'mt-1'): Verdict => ({
      taskId,
      frameId: a1,
      status: 'partial',
      summary: 'Перевір відповідь.',
      comments: [],
      checkedBy: 'model',
    });

    return { fake, controller, f1, a1, addEl, replaceEl, makeVerdict };
  }

  it.each<{ label: string; element: Record<string, unknown> }>([
    { label: 'text', element: { id: 'm-text', type: 'text', text: 'P = 10', fontSize: 20 } },
    {
      label: 'arrow',
      element: {
        id: 'm-arrow',
        type: 'arrow',
        width: 70,
        height: 20,
        points: [
          [0, 0],
          [70, 20],
        ],
      },
    },
    { label: 'rectangle', element: { id: 'm-rect', type: 'rectangle', width: 80, height: 40 } },
    {
      label: 'line',
      element: {
        id: 'm-line',
        type: 'line',
        width: 60,
        height: 0,
        points: [
          [0, 0],
          [60, 0],
        ],
      },
    },
    { label: 'ellipse', element: { id: 'm-ellipse', type: 'ellipse', width: 60, height: 40 } },
    { label: 'diamond', element: { id: 'm-diamond', type: 'diamond', width: 60, height: 40 } },
  ])('enables submit and includes the element in frameContent for only a $label', ({ element }) => {
    const t = setup();
    t.controller.setAnswerConfidence(t.a1, 'confident');
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);

    const el = t.addEl(element);
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).toContain(el.id);

    const onCheck = vi.fn();
    expect(t.controller.submitCheck(t.a1, onCheck)).toBe(true);
    expect(onCheck).toHaveBeenCalledWith({
      frameId: t.a1,
      taskId: 'mt-1',
      confidence: 'confident',
      answer: null,
    });
  });

  it('does not enable submit for whitespace text, tutor, deleted, outside, or zero-size marks', () => {
    const t = setup();
    const r = t.fake.byId(t.a1)!;
    t.controller.setAnswerConfidence(t.a1, 'confident');

    t.addEl({ id: 'ws', type: 'text', text: '   \n\t ' });
    t.addEl({
      id: 'tutor-text',
      type: 'text',
      text: 'Hint',
      customData: { author: 'tutor', boardId: 'tutor-text', part: 'text' },
    });
    t.addEl({ id: 'del-rect', type: 'rectangle', isDeleted: true });
    t.addEl({
      id: 'outside-rect',
      type: 'rectangle',
      frameId: null,
      x: r.x + r.width + 400,
      y: r.y + r.height + 400,
    });
    t.addEl({ id: 'zero-rect', type: 'rectangle', width: 0, height: 0 });
    t.addEl({ id: 'zero-arrow', type: 'arrow', width: 0, height: 0, points: [[0, 0]] });
    t.addEl({ id: 'img', type: 'image', width: 80, height: 60 });

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);
  });

  it('counts a container with bound text once, keeps lingering visible bound text counted, and drops to 0 when both are deleted', () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.a1, 'confident');

    t.addEl({ id: 'box', type: 'rectangle', width: 100, height: 50 });
    t.addEl({ id: 'box-label', type: 'text', text: 'Попит', containerId: 'box' });

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);

    // Editing bound text marks an active verdict stale without changing the mark count.
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    t.replaceEl('box-label', { text: 'Пропозиція', version: 2, versionNonce: 2 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);

    // Under BOARD-16 fallback rule: deleting only the container while visible bound text lingers
    // still counts the visible text once; deleting the text as well disables submit.
    t.replaceEl('box', { isDeleted: true, version: 2, versionNonce: 3 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);

    t.replaceEl('box-label', { isDeleted: true, version: 3, versionNonce: 4 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);
  });

  it('handles invisible shapes, opacity toggles, and bound text fallback in both update orders', () => {
    const t = setup();
    const r = t.fake.byId(t.a1)!;
    t.controller.setAnswerConfidence(t.a1, 'confident');

    // Transparent rectangle around the frame must not enable submit.
    t.addEl({
      id: 'wrap-rect',
      type: 'rectangle',
      frameId: null,
      x: r.x - 30,
      y: r.y - 30,
      width: r.width + 60,
      height: r.height + 60,
      backgroundColor: 'transparent',
      strokeColor: '#1e1e1e',
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);

    // Solid fill enables submit; opacity 0 disables it; restoring opacity re-enables it.
    t.replaceEl('wrap-rect', { backgroundColor: '#a5d8ff', version: 2, versionNonce: 2 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);
    t.replaceEl('wrap-rect', { opacity: 0, version: 3, versionNonce: 3 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);
    t.replaceEl('wrap-rect', { opacity: 100, version: 4, versionNonce: 4 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);

    // Clean scene for bound text order tests.
    t.replaceEl('wrap-rect', { isDeleted: true, version: 5, versionNonce: 5 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);

    // Order 1: visible bound text added BEFORE its uncounted arrow container (arrow wraps outside).
    t.addEl({
      id: 'lbl-1',
      type: 'text',
      text: 'Shift',
      containerId: 'arr-1',
      frameId: null,
      x: r.x + 30,
      y: r.y + 30,
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    t.addEl({
      id: 'arr-1',
      type: 'arrow',
      frameId: null,
      x: r.x - 30,
      y: r.y + 20,
      width: 20,
      height: 60,
      points: [
        [0, 0],
        [0, 60],
      ],
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);

    // Move the arrow into the frame: now container counts and label does not double-count.
    t.replaceEl('arr-1', {
      x: r.x + 20,
      y: r.y + 20,
      points: [
        [0, 0],
        [60, 0],
      ],
      width: 60,
      height: 0,
      version: 2,
      versionNonce: 2,
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);

    // Deleting the bound text leaves the counted arrow.
    t.replaceEl('lbl-1', { isDeleted: true, version: 2, versionNonce: 3 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    t.replaceEl('arr-1', { isDeleted: true, version: 3, versionNonce: 4 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);

    // Order 2: container added first, then bound text added inside; making container invisible keeps count = 1.
    t.addEl({ id: 'box-2', type: 'rectangle', width: 80, height: 40 });
    t.addEl({ id: 'lbl-2', type: 'text', text: 'Q*', containerId: 'box-2' });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    t.replaceEl('box-2', { opacity: 0, version: 2, versionNonce: 2 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    t.replaceEl('lbl-2', { opacity: 0, version: 2, versionNonce: 3 });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
  });

  it('excludes old bound text and filled shapes wrapping the frame on question reset', () => {
    const t = setup();
    const r = t.fake.byId(t.a1)!;
    t.controller.setAnswerConfidence(t.a1, 'confident');

    t.addEl({
      id: 'old-fill',
      type: 'rectangle',
      frameId: null,
      x: r.x - 40,
      y: r.y - 40,
      width: r.width + 80,
      height: r.height + 80,
      backgroundColor: '#b2f2bb',
      strokeColor: '#1e1e1e',
    });
    t.addEl({
      id: 'old-bound-text',
      type: 'text',
      frameId: null,
      containerId: 'old-fill',
      text: 'Старий підпис',
      x: r.x + 20,
      y: r.y + 20,
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);

    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-v2', check: 'freehand' },
    });
    t.controller.sync();

    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);
    const snapIds = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(snapIds).not.toContain('old-fill');
    expect(snapIds).not.toContain('old-bound-text');
  });

  it('marks live verdict stale on opacity, arrowhead, fontSize, roughness, roundness, and textAlign changes, not on no-op version bumps', () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.a1, 'confident');
    t.addEl({
      id: 'arr',
      type: 'arrow',
      width: 70,
      height: 20,
      points: [
        [0, 0],
        [70, 20],
      ],
      startArrowhead: null,
      endArrowhead: 'arrow',
      roughness: 1,
      roundness: { type: 2 },
      opacity: 100,
    });
    t.addEl({
      id: 'txt',
      type: 'text',
      text: '10',
      fontSize: 20,
      fontFamily: 1,
      textAlign: 'left',
      opacity: 100,
    });

    // Version bump and cloned roundness with identical visible content must NOT mark stale.
    t.controller.showVerdict(t.makeVerdict());
    t.replaceEl('arr', { version: 2, versionNonce: 2, roundness: { type: 2 } });
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);

    // Each visible property edit marks the active verdict stale immediately.
    const checkStale = (id: string, patch: Record<string, unknown>) => {
      t.controller.showVerdict(t.makeVerdict());
      expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
      t.replaceEl(id, patch);
      expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);
    };

    checkStale('arr', { opacity: 50, version: 3, versionNonce: 3 });
    checkStale('arr', { endArrowhead: 'dot', version: 4, versionNonce: 4 });
    checkStale('arr', { startArrowhead: 'bar', version: 5, versionNonce: 5 });
    checkStale('arr', { roughness: 2, version: 6, versionNonce: 6 });
    checkStale('arr', { roundness: { type: 3, value: 12 }, version: 7, versionNonce: 7 });
    checkStale('txt', { fontSize: 28, version: 2, versionNonce: 2 });
    checkStale('txt', { fontFamily: 2, version: 3, versionNonce: 3 });
    checkStale('txt', { textAlign: 'center', version: 4, versionNonce: 4 });
  });

  it('keeps freehand submit disabled while appState.editingTextElement is active', () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.a1, 'confident');
    const txt = t.addEl({ id: 't1', type: 'text', text: '42', fontSize: 20 });
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);

    const listener = vi.fn();
    t.controller.subscribeAnswers(listener);

    t.fake.setEditingTextElement(txt);
    t.controller.notifyIfAnswerMarksChanged();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(false);
    expect(t.controller.submitCheck(t.a1, vi.fn())).toBe(false);

    t.fake.setEditingTextElement(null);
    t.replaceEl('t1', { text: '45', version: 2, versionNonce: 2 });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);
  });

  it('marks verdict stale after editing text post-submit, and not stale on selection or re-sync', async () => {
    const t = setup();
    t.controller.setAnswerConfidence(t.a1, 'confident');
    t.addEl({ id: 't1', type: 'text', text: '10', fontSize: 20 });

    // Selection change and tutor re-sync without editing text → not stale.
    let resolveFirst: () => void = () => {};
    expect(t.controller.submitCheck(t.a1, () => new Promise<void>((r) => (resolveFirst = r)))).toBe(
      true,
    );
    t.fake.setSelectedElementIds({ t1: true });
    t.replaceEl('t1', { version: 2, versionNonce: 2, index: 'z9' });
    t.controller.sync();
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(false);
    resolveFirst();
    await Promise.resolve();

    // Editing text between submitCheck and showVerdict → stale.
    let resolveSecond: () => void = () => {};
    expect(
      t.controller.submitCheck(t.a1, () => new Promise<void>((r) => (resolveSecond = r))),
    ).toBe(true);
    t.replaceEl('t1', { text: '12', version: 3, versionNonce: 3 });
    t.controller.showVerdict(t.makeVerdict());
    expect(t.controller.verdictEntry(t.a1)?.stale).toBe(true);
    resolveSecond();
    await Promise.resolve();
  });

  it('treats old text, arrows, and shapes like old strokes on question reset', () => {
    const t = setup();
    const r = t.fake.byId(t.a1)!;
    t.controller.setAnswerConfidence(t.a1, 'confident');

    t.addEl({ id: 'old-text', type: 'text', text: 'Стара відповідь', fontSize: 20 });
    t.addEl({ id: 'old-rect', type: 'rectangle', width: 60, height: 30 });
    // L-shaped free-canvas arrow wrapping around the corner without crossing into the frame.
    t.addEl({
      id: 'outside-l-arrow',
      type: 'arrow',
      frameId: null,
      x: r.x - 20,
      y: r.y + 40,
      width: 120,
      height: 80,
      points: [
        [0, 0],
        [0, -80],
        [120, -80],
      ],
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(2);

    t.controller.doc.update({
      id: t.a1,
      element: { answer: 'mt-1-reset', check: 'freehand' },
    });
    t.controller.sync();

    expect(t.fake.byId('old-text')).toBeDefined();
    expect(t.fake.byId('old-rect')).toBeDefined();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(0);
    const snapIds = t.controller.frameContent(t.a1).elements.map((e) => e.id);
    expect(snapIds).not.toContain('old-text');
    expect(snapIds).not.toContain('old-rect');
    // The L-shaped arrow never entered the frame, so reset must not exclude it (the snapshot takes
    // elements by bounding box and clips them at the frame edge).
    expect(snapIds).toContain('outside-l-arrow');
    t.replaceEl('outside-l-arrow', {
      x: r.x + 20,
      y: r.y + 80,
      points: [
        [0, 0],
        [60, 0],
      ],
      width: 60,
      height: 0,
      version: 2,
      versionNonce: 2,
    });
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.frameContent(t.a1).elements.map((e) => e.id)).toContain('outside-l-arrow');

    t.controller.setAnswerConfidence(t.a1, 'confident');
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);
  });

  it('keeps single-point pen strokes counted just as before', () => {
    const t = setup();
    const r = t.fake.byId(t.a1)!;
    t.controller.setAnswerConfidence(t.a1, 'confident');
    const dot = studentStroke('pen-dot', r.x + 20, r.y + 20, [[0, 0]], t.a1);
    t.fake.host.updateScene({ elements: [...t.fake.elements(), dot] });
    t.controller.notifyIfAnswerMarksChanged();
    expect(t.controller.countStudentAnswerMarksInFrame(t.a1)).toBe(1);
    expect(t.controller.canSubmitAnswer(t.a1)).toBe(true);
  });
});

describe('BoardController verdict knows the answer changed (BOARD-13)', () => {
  function setup() {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host);
    const add = (element: AnswerFramePrimitive) => {
      const frameId = controller.doc.add({ element: { frame: 'Step' } }).id;
      const answerId = controller.doc.add({ frameId, element }).id;
      return { frameId, answerId };
    };
    const num = add({ answer: 'mt-num', check: 'number', unit: 'грн' });
    const dir = add({
      answer: 'mt-dir',
      check: 'direction',
      directions: ['left', 'right'],
    });
    const ch = add({
      answer: 'mt-choice',
      check: 'choice',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
    });
    const free = add({ answer: 'mt-free', check: 'freehand' });
    const other = add({ answer: 'mt-other', check: 'freehand' });
    controller.sync();

    const makeVerdict = (
      frameId: string,
      taskId: string,
      over: Partial<Verdict> = {},
    ): Verdict => ({
      taskId,
      frameId,
      status: 'partial',
      summary: 'Перевір.',
      comments: [],
      checkedBy: frameId === free.answerId || frameId === other.answerId ? 'model' : 'code',
      ...over,
    });

    const addStroke = (
      id: string,
      frameId: string | null,
      x: number,
      y: number,
      points: readonly (readonly [number, number])[] = [
        [0, 0],
        [20, 10],
        [40, 20],
      ],
    ) => {
      const el = studentStroke(id, x, y, points, frameId);
      fake.host.updateScene({ elements: [...fake.elements(), el] });
      controller.notifyIfAnswerMarksChanged();
      return el;
    };

    const replaceStroke = (id: string, patch: Record<string, unknown>) => {
      fake.host.updateScene({
        elements: fake.elements().map((e) => {
          if (e.id !== id) return e;
          return { ...e, ...patch };
        }),
      });
      controller.notifyIfAnswerMarksChanged();
    };

    const removeStroke = (id: string) => {
      fake.host.updateScene({ elements: fake.elements().filter((e) => e.id !== id) });
      controller.notifyIfAnswerMarksChanged();
    };

    const submitPending = (frameId: string) => {
      let resolve: () => void = () => {};
      const ok = controller.submitCheck(
        frameId,
        () =>
          new Promise<void>((res) => {
            resolve = res;
          }),
      );
      expect(ok).toBe(true);
      return async () => {
        resolve();
        await Promise.resolve();
        await Promise.resolve();
      };
    };

    return {
      fake,
      controller,
      num,
      dir,
      ch,
      free,
      other,
      makeVerdict,
      addStroke,
      replaceStroke,
      removeStroke,
      submitPending,
    };
  }

  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('number: unchanged, confidence-only, and reverted values are not stale; edited or invalidated values are stale', async () => {
    const t = setup();
    t.controller.setAnswerRawNumber(t.num.answerId, '3,5');
    t.controller.setAnswerConfidence(t.num.answerId, 'unsure');

    // Unchanged.
    const finish1 = t.submitPending(t.num.answerId);
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);
    await finish1();

    // Changed between submit and show → stale.
    const finish2 = t.submitPending(t.num.answerId);
    t.controller.setAnswerRawNumber(t.num.answerId, '4,2');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    await finish2();

    // Confidence-only change → not stale.
    const finish3 = t.submitPending(t.num.answerId);
    t.controller.setAnswerConfidence(t.num.answerId, 'confident');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);
    await finish3();

    // Changed and changed back to exact same value → not stale.
    const finish4 = t.submitPending(t.num.answerId);
    t.controller.setAnswerRawNumber(t.num.answerId, '99');
    t.controller.setAnswerRawNumber(t.num.answerId, '4,2');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);
    await finish4();

    // Invalidated raw input → stale.
    const finish5 = t.submitPending(t.num.answerId);
    t.controller.setAnswerRawNumber(t.num.answerId, 'abc');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    await finish5();

    // Scratch ink inside a numeric frame does not affect its widget fingerprint.
    t.controller.setAnswerRawNumber(t.num.answerId, '4,2');
    const r = t.fake.byId(t.num.answerId)!;
    const finish6 = t.submitPending(t.num.answerId);
    t.addStroke('scratch', t.num.answerId, r.x + 10, r.y + 10);
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);
    await finish6();
  });

  it('direction: unchanged, confidence-only, and reverted values are not stale; changed value is stale', async () => {
    const t = setup();
    t.controller.setAnswerDirection(t.dir.answerId, 'left');
    t.controller.setAnswerConfidence(t.dir.answerId, 'guessing');

    const finish1 = t.submitPending(t.dir.answerId);
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(false);
    await finish1();

    const finish2 = t.submitPending(t.dir.answerId);
    t.controller.setAnswerDirection(t.dir.answerId, 'right');
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(true);
    await finish2();

    const finish3 = t.submitPending(t.dir.answerId);
    t.controller.setAnswerConfidence(t.dir.answerId, 'confident');
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(false);
    await finish3();

    const finish4 = t.submitPending(t.dir.answerId);
    t.controller.setAnswerDirection(t.dir.answerId, 'left');
    t.controller.setAnswerDirection(t.dir.answerId, 'right');
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(false);
    await finish4();
  });

  it('choice: unchanged, confidence-only, and reverted values are not stale; changed value is stale', async () => {
    const t = setup();
    t.controller.setAnswerChoice(t.ch.answerId, 'a');
    t.controller.setAnswerConfidence(t.ch.answerId, 'unsure');

    const finish1 = t.submitPending(t.ch.answerId);
    t.controller.showVerdict(t.makeVerdict(t.ch.answerId, 'mt-choice'));
    expect(t.controller.verdictEntry(t.ch.answerId)?.stale).toBe(false);
    await finish1();

    const finish2 = t.submitPending(t.ch.answerId);
    t.controller.setAnswerChoice(t.ch.answerId, 'b');
    t.controller.showVerdict(t.makeVerdict(t.ch.answerId, 'mt-choice'));
    expect(t.controller.verdictEntry(t.ch.answerId)?.stale).toBe(true);
    await finish2();

    const finish3 = t.submitPending(t.ch.answerId);
    t.controller.setAnswerConfidence(t.ch.answerId, 'confident');
    t.controller.showVerdict(t.makeVerdict(t.ch.answerId, 'mt-choice'));
    expect(t.controller.verdictEntry(t.ch.answerId)?.stale).toBe(false);
    await finish3();

    const finish4 = t.submitPending(t.ch.answerId);
    t.controller.setAnswerChoice(t.ch.answerId, 'a');
    t.controller.setAnswerChoice(t.ch.answerId, 'b');
    t.controller.showVerdict(t.makeVerdict(t.ch.answerId, 'mt-choice'));
    expect(t.controller.verdictEntry(t.ch.answerId)?.stale).toBe(false);
    await finish4();
  });

  it('freehand: stroke added, moved, resized, partly erased, or erased inside the frame marks verdict stale', async () => {
    const t = setup();
    const r = t.fake.byId(t.free.answerId)!;
    const basePts: readonly (readonly [number, number])[] = [
      [0, 0],
      [20, 10],
      [40, 20],
    ];
    t.addStroke('s1', t.free.answerId, r.x + 20, r.y + 20, basePts);
    t.controller.setAnswerConfidence(t.free.answerId, 'confident');

    // Added inside frame.
    const finishAdd = t.submitPending(t.free.answerId);
    t.addStroke('s2', t.free.answerId, r.x + 30, r.y + 50);
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishAdd();

    // Moved inside frame.
    const finishMove = t.submitPending(t.free.answerId);
    t.replaceStroke('s1', { x: r.x + 25, y: r.y + 20, version: 2, versionNonce: 2 });
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishMove();

    // Partly erased (points/pressures changed even with identical bbox x/y/width/height).
    const finishPartial = t.submitPending(t.free.answerId);
    t.replaceStroke('s1', {
      points: [
        [0, 0],
        [40, 20],
      ],
      pressures: [0.5, 0.5],
      version: 3,
      versionNonce: 3,
    });
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishPartial();

    // Resized inside frame.
    const finishResize = t.submitPending(t.free.answerId);
    t.replaceStroke('s1', { width: 80, height: 40, version: 4, versionNonce: 4 });
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishResize();

    // Erased (deleted flag) inside frame.
    const finishDelete = t.submitPending(t.free.answerId);
    t.replaceStroke('s2', { isDeleted: true, version: 2, versionNonce: 5 });
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishDelete();

    // Removed from scene completely.
    const finishRemove = t.submitPending(t.free.answerId);
    t.removeStroke('s1');
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(true);
    await finishRemove();
  });

  it('freehand: outside strokes, add+undo, volatile-only fields, and tutor updates are not stale', async () => {
    const t = setup();
    const r = t.fake.byId(t.free.answerId)!;
    const orig = t.addStroke('s1', t.free.answerId, r.x + 20, r.y + 20);
    const origSnapshot = structuredClone(orig);
    t.controller.setAnswerConfidence(t.free.answerId, 'confident');

    // Stroke outside frame + stroke bound to another frame overlapping this frame.
    const finishOut = t.submitPending(t.free.answerId);
    t.addStroke('outside-free', null, 9000, 9000);
    t.addStroke('other-bound-overlap', t.other.answerId, r.x + 15, r.y + 15);
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(false);
    await finishOut();

    // Add a stroke inside the frame, then undo (remove it) before verdict arrives.
    const finishUndo = t.submitPending(t.free.answerId);
    t.addStroke('temp', t.free.answerId, r.x + 40, r.y + 40);
    t.removeStroke('temp');
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(false);
    await finishUndo();

    // Erase and undo erase (restores original content with bumped volatile fields).
    const finishUndoErase = t.submitPending(t.free.answerId);
    t.replaceStroke('s1', { isDeleted: true, version: 2, versionNonce: 20, updated: 200 });
    t.replaceStroke('s1', {
      ...(origSnapshot as unknown as Record<string, unknown>),
      isDeleted: false,
      version: 3,
      versionNonce: 30,
      updated: 300,
    });
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(false);
    await finishUndoErase();

    // Volatile-only field updates + tutor element added to the tutor frame.
    const finishVolatile = t.submitPending(t.free.answerId);
    t.replaceStroke('s1', {
      version: 99,
      versionNonce: 999,
      updated: 123456,
      index: 'z9',
      seed: 42,
      groupIds: ['g1'],
      boundElements: [{ id: 'a', type: 'arrow' }],
      locked: true,
      link: 'https://example.invalid',
      customData: { meta: 'x' },
      status: 'saved',
    });
    t.controller.doc.add({ frameId: t.free.frameId, element: { text: 'Tutor note' } });
    t.controller.sync();
    t.controller.showVerdict(t.makeVerdict(t.free.answerId, 'mt-free'));
    expect(t.controller.verdictEntry(t.free.answerId)?.stale).toBe(false);
    await finishVolatile();
  });

  it('replaces fingerprint, keeps it on conflict and showVerdict', async () => {
    const t = setup();
    // Fresh verdict on a frame with no submit keeps existing behaviour (stale: false).
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(false);

    t.controller.setAnswerRawNumber(t.num.answerId, '10');
    t.controller.setAnswerConfidence(t.num.answerId, 'unsure');

    // First submit captures '10'.
    const finish1 = t.submitPending(t.num.answerId);
    t.controller.setAnswerRawNumber(t.num.answerId, '20');
    await finish1();

    // Second submit replaces stored fingerprint with '20'.
    const finish2 = t.submitPending(t.num.answerId);

    // Mismatched taskId is rejected with `conflict` without dropping the stored fingerprint.
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'wrong-task')),
      'conflict',
    );

    // Returning to '10' (old first submit) now differs from the second submit ('20') → stale.
    t.controller.setAnswerRawNumber(t.num.answerId, '10');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    await finish2();

    // Showing the same verdict again after the answer changed stays stale (fingerprint retained).
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);

    // Live stale tracking still marks a shown verdict stale on subsequent edits.
    t.controller.setAnswerDirection(t.dir.answerId, 'left');
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(true);

    // Clearing a previous verdict while a check is in flight keeps the submitted fingerprint.
    const finish3 = t.submitPending(t.num.answerId);
    t.controller.clearVerdict(t.num.answerId);
    t.controller.setAnswerRawNumber(t.num.answerId, '40');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    await finish3();

    // Synchronous showVerdict inside onCheck sees the stored fingerprint immediately and keeps it.
    expect(
      t.controller.submitCheck(t.num.answerId, () => {
        t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
      }),
    ).toBe(true);
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);
    t.controller.setAnswerRawNumber(t.num.answerId, '50');
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    t.controller.dispose();
  });

  it('cleans up stored fingerprints on failed check, reset, removal, and dispose', async () => {
    const t = setup();
    t.controller.setAnswerRawNumber(t.num.answerId, '5');
    t.controller.setAnswerConfidence(t.num.answerId, 'confident');

    // Sync throw clears its stored fingerprint (and keeps an already shown verdict untouched).
    expect(() =>
      t.controller.submitCheck(t.num.answerId, () => {
        t.controller.setAnswerRawNumber(t.num.answerId, '6');
        t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);

    // Matching async rejection clears its fingerprint without altering an already shown verdict.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let rejectDir: (err?: unknown) => void = () => {};
    t.controller.setAnswerDirection(t.dir.answerId, 'left');
    t.controller.setAnswerConfidence(t.dir.answerId, 'unsure');
    expect(
      t.controller.submitCheck(
        t.dir.answerId,
        () =>
          new Promise<void>((_, reject) => {
            rejectDir = reject;
          }),
      ),
    ).toBe(true);
    t.controller.setAnswerDirection(t.dir.answerId, 'right');
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(true);
    rejectDir(new Error('network'));
    await flushMicrotasks();
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(true);
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(false);

    // Stale async rejection does not clear a newer submit's fingerprint, and question reset
    // clears the old question's fingerprint.
    let rejectOld: (err?: unknown) => void = () => {};
    t.controller.setAnswerRawNumber(t.num.answerId, '5');
    t.controller.setAnswerConfidence(t.num.answerId, 'confident');
    expect(
      t.controller.submitCheck(
        t.num.answerId,
        () =>
          new Promise<void>((_, reject) => {
            rejectOld = reject;
          }),
      ),
    ).toBe(true);
    t.controller.doc.update({
      id: t.num.answerId,
      element: { answer: 'mt-num-2', check: 'number', unit: 'грн' },
    });
    t.controller.sync();
    // Question replacement cleared the old '5' fingerprint.
    t.controller.setAnswerRawNumber(t.num.answerId, '9');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num-2'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(false);

    t.controller.setAnswerRawNumber(t.num.answerId, '8');
    t.controller.setAnswerConfidence(t.num.answerId, 'confident');
    const finishNew = t.submitPending(t.num.answerId);
    rejectOld(new Error('late-failure'));
    await flushMicrotasks();
    errorSpy.mockRestore();
    // The newer submit's fingerprint ('8') survived the late rejection.
    t.controller.setAnswerRawNumber(t.num.answerId, '12');
    t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num-2'));
    expect(t.controller.verdictEntry(t.num.answerId)?.stale).toBe(true);
    await finishNew();

    // Frame removal clears the removed frame's verdict/target without affecting another frame.
    t.controller.setAnswerDirection(t.dir.answerId, 'left');
    t.controller.setAnswerConfidence(t.dir.answerId, 'unsure');
    const finishDir = t.submitPending(t.dir.answerId);
    t.controller.doc.revert({ added: t.controller.doc.get(t.num.answerId)! });
    t.controller.sync();
    expect(t.controller.verdictEntry(t.num.answerId)).toBeNull();
    expectBoardErrorCode(
      () => t.controller.showVerdict(t.makeVerdict(t.num.answerId, 'mt-num-2')),
      'not_found',
    );
    t.controller.setAnswerDirection(t.dir.answerId, 'right');
    t.controller.showVerdict(t.makeVerdict(t.dir.answerId, 'mt-dir'));
    expect(t.controller.verdictEntry(t.dir.answerId)?.stale).toBe(true);
    await finishDir();

    // dispose() clears remaining stored fingerprints.
    t.controller.setAnswerChoice(t.ch.answerId, 'a');
    t.controller.setAnswerConfidence(t.ch.answerId, 'unsure');
    const finishCh = t.submitPending(t.ch.answerId);
    t.controller.dispose();
    t.controller.setAnswerChoice(t.ch.answerId, 'b');
    t.controller.showVerdict(t.makeVerdict(t.ch.answerId, 'mt-choice'));
    expect(t.controller.verdictEntry(t.ch.answerId)?.stale).toBe(false);
    await finishCh();
  });
});

describe('BoardController frozen layout width, auto-scroll, and init guard (BOARD-14)', () => {
  interface ViewportState {
    width?: number;
    height?: number;
    scrollX?: number;
    scrollY?: number;
    zoom?: number;
    newElement?: ExcalidrawElement | null;
    editingTextElement?: ExcalidrawElement | null;
    selectedElementsAreBeingDragged?: boolean;
  }

  function createViewportFakeHost(initial: ViewportState = {}) {
    let scene: ExcalidrawElement[] = [];
    const files: BinaryFiles = {};
    const state: ViewportState = { ...initial };
    const scrollCalls: { scrollX: number; scrollY: number; captureUpdate: unknown }[] = [];

    const host: ExcalidrawHost = {
      addFiles: vi.fn((incoming: Parameters<ExcalidrawHost['addFiles']>[0]) => {
        for (const f of incoming) files[f.id] = f;
      }),
      getAppState: () =>
        ({
          selectedElementIds: {},
          newElement: state.newElement ?? null,
          editingTextElement: state.editingTextElement ?? null,
          selectionElement: null,
          isResizing: false,
          isRotating: false,
          selectedElementsAreBeingDragged: state.selectedElementsAreBeingDragged ?? false,
          multiElement: null,
          ...(state.width !== undefined ? { width: state.width } : {}),
          ...(state.height !== undefined ? { height: state.height } : {}),
          ...(state.scrollX !== undefined ? { scrollX: state.scrollX } : {}),
          ...(state.scrollY !== undefined ? { scrollY: state.scrollY } : {}),
          ...(state.zoom !== undefined ? { zoom: { value: state.zoom } } : {}),
        }) as unknown as AppState,
      getFiles: () => files,
      getSceneElements: () =>
        scene.filter((e) => !e.isDeleted) as unknown as ReturnType<
          ExcalidrawHost['getSceneElements']
        >,
      getSceneElementsIncludingDeleted: () =>
        scene as unknown as ReturnType<ExcalidrawHost['getSceneElementsIncludingDeleted']>,
      updateScene: vi.fn(
        (data: {
          elements?: readonly ExcalidrawElement[] | null;
          appState?: Partial<AppState> | null;
          captureUpdate?: unknown;
        }) => {
          if (data.elements) scene = [...data.elements];
          if (data.appState) {
            const nextX = data.appState.scrollX;
            const nextY = data.appState.scrollY;
            if (typeof nextX === 'number') state.scrollX = nextX;
            if (typeof nextY === 'number') state.scrollY = nextY;
            if (typeof nextX === 'number' || typeof nextY === 'number') {
              scrollCalls.push({
                scrollX: state.scrollX ?? 0,
                scrollY: state.scrollY ?? 0,
                captureUpdate: data.captureUpdate,
              });
            }
          }
        },
      ),
    };

    return {
      host,
      state,
      files,
      scrollCalls,
      clearScene: () => {
        scene = [];
      },
      clearFiles: () => {
        for (const k of Object.keys(files)) delete files[k];
      },
    };
  }

  it('freezes layout width on first non-empty sync across resize and zoom, and resets when empty', () => {
    const fake = createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host);

    // Empty initial sync does not freeze width yet.
    controller.sync();
    expect(controller.layoutWidth()).toBeNull();

    // First element freezes width at 450 (530 - 2 * ORIGIN.x).
    const f1 = controller.doc.add({ element: { frame: 'Narrow 1' } });
    const a1 = controller.doc.add({
      frameId: f1.id,
      element: { answer: 'mt-1', check: 'freehand' },
    });
    const first = controller.sync();
    expect(controller.layoutWidth()).toBe(450);
    expect(first.frames[f1.id]).toMatchObject({ x: 40, w: 450 });
    expect(first.frames[a1.id]!.x).toBe(first.frames[f1.id]!.x);
    expect(first.frames[a1.id]!.y).toBeGreaterThan(first.frames[f1.id]!.y + first.frames[f1.id]!.h);

    // Resizing wider and zooming out never moves existing elements or re-measures width.
    fake.state.width = 1600;
    fake.state.zoom = 0.5;
    const afterResize = controller.sync();
    expect(controller.layoutWidth()).toBe(450);
    expect(afterResize.frames[f1.id]).toEqual(first.frames[f1.id]);
    expect(afterResize.frames[a1.id]).toEqual(first.frames[a1.id]);

    // Emptying the document unlocks the frozen width for the next document.
    controller.doc.clear();
    controller.sync();
    expect(controller.layoutWidth()).toBeNull();

    const f2 = controller.doc.add({ element: { frame: 'Wide 1' } });
    const a2 = controller.doc.add({
      frameId: f2.id,
      element: { answer: 'mt-2', check: 'freehand' },
    });
    const wide = controller.sync();
    expect(controller.layoutWidth()).toBe(1280);
    expect(wide.frames[f2.id]).toMatchObject({ x: 40, w: 560 });
    expect(wide.frames[a2.id]).toMatchObject({ x: 648, y: 40, w: 480 });
  });

  it('does not freeze layout width when the first sync throws unknown_curve', () => {
    const fake = createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host);

    const f = controller.doc.add({ element: { frame: 'F' } });
    const bad = controller.doc.add({ frameId: f.id, element: { curve: 'no-such-curve' } });
    expectBoardErrorCode(() => controller.sync(), 'unknown_curve');
    expect(controller.layoutWidth()).toBeNull();

    controller.doc.revert({ added: bad });
    fake.state.width = 1280;
    controller.sync();
    expect(controller.layoutWidth()).toBe(1200);
  });

  it('falls back to 1280 when container width or zoom is missing or zero', () => {
    for (const bad of [
      {},
      { width: 0, height: 600, zoom: 1 },
      { width: -100, height: 600, zoom: 1 },
      { width: 530, height: 600, zoom: 0 },
      { width: Number.NaN, height: 600, zoom: 1 },
    ]) {
      const fake = createViewportFakeHost(bad);
      const controller = new BoardController(fake.host);
      const f = controller.doc.add({ element: { frame: 'Fallback' } });
      const a = controller.doc.add({
        frameId: f.id,
        element: { answer: 'mt-fb', check: 'freehand' },
      });
      const spec = controller.sync();
      expect(controller.layoutWidth()).toBe(1280);
      expect(spec.frames[f.id]).toMatchObject({ x: 40, w: 560 });
      expect(spec.frames[a.id]).toMatchObject({ x: 648, y: 40, w: 480 });
    }
  });

  it('scrolls on newly added frames preserving zoom, and never on updates, shifts, verdicts, removals, or re-syncs', () => {
    const clock = new FakeClock();
    const fake = createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host, {
      scheduler: clock.scheduler,
      animationDurationMs: 200,
    });

    // First tutor frame fits inside [0..530]×[0..600] → no scroll.
    const f1 = controller.doc.add({ element: { frame: 'Step 1' } });
    const t1 = controller.doc.add({ frameId: f1.id, element: { text: 'Intro' } });
    const c1 = controller.doc.add({
      frameId: f1.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(0);

    // Adding an answer frame below f1 overflows 600 px height → scrolls with NEVER, keeps zoom.
    const a1 = controller.doc.add({
      frameId: f1.id,
      element: { answer: 'mt-1', check: 'freehand' },
    });
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(1);
    expect(fake.scrollCalls[0]!.captureUpdate).toBe('NEVER');
    expect(fake.state.scrollY).toBeLessThan(0);
    expect(fake.state.zoom).toBe(1);

    // Updates, curve shift ticks, verdicts, re-syncs, and removals never scroll. Start from a
    // panned board: with the frames already in view a wrong scroll would be a no-op.
    fake.state.scrollY = 0;
    controller.doc.update({ id: t1.id, element: { text: 'Updated text' } });
    controller.sync();
    clock.step(100);
    clock.step(100);
    controller.showVerdict(
      {
        taskId: 'mt-1',
        frameId: a1.id,
        status: 'correct',
        summary: 'Ok',
        comments: [],
        checkedBy: 'model',
      },
      a1.id,
    );
    controller.clearVerdict(a1.id);
    controller.sync();
    controller.doc.revert({ added: c1 });
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(1);
  });

  it('postpones scroll during a stroke/text edit and performs one scroll to the latest target afterwards', () => {
    const fake = createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host);

    controller.doc.add({ element: { frame: 'Step 1' } });
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(0);

    // Start a stroke: both pointerDown and newElement are active.
    controller.setPointerDown(true);
    fake.state.newElement = { id: 'live-stroke', type: 'freedraw' } as unknown as ExcalidrawElement;

    const f2 = controller.doc.add({ element: { frame: 'Step 2' } });
    controller.sync();
    const f3 = controller.doc.add({ element: { frame: 'Step 3' } });
    const a3 = controller.doc.add({
      frameId: f3.id,
      element: { answer: 'mt-3', check: 'freehand' },
    });
    const spec = controller.sync();
    expect(controller.hasPendingScroll()).toBe(true);
    expect(fake.scrollCalls).toHaveLength(0);

    // Releasing pointer while Excalidraw still holds newElement waits for onChange flush.
    controller.setPointerDown(false);
    expect(fake.scrollCalls).toHaveLength(0);
    expect(controller.hasPendingScroll()).toBe(true);

    // Once newElement clears, exactly one scroll runs targeting the latest frame (a3).
    fake.state.newElement = null;
    expect(controller.flushPendingScroll()).toBe(true);
    expect(controller.hasPendingScroll()).toBe(false);
    expect(fake.scrollCalls).toHaveLength(1);
    const a3Rect = spec.frames[a3.id]!;
    expect(fake.state.scrollY).toBe(600 - 8 - (a3Rect.y + a3Rect.h));
    // f2 was superseded by a3.
    expect(spec.frames[f2.id]!.y).toBeLessThan(a3Rect.y);

    // Text editing also defers scrolling until editing ends.
    fake.state.editingTextElement = { id: 'txt', type: 'text' } as unknown as ExcalidrawElement;
    controller.doc.add({ element: { frame: 'Step 4' } });
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(1);
    expect(controller.hasPendingScroll()).toBe(true);

    fake.state.editingTextElement = null;
    expect(controller.flushPendingScroll()).toBe(true);
    expect(fake.scrollCalls).toHaveLength(2);
  });

  it('cancels postponed scroll on dispose', () => {
    const fake = createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host);

    controller.doc.add({ element: { frame: 'Step 1' } });
    controller.sync();

    controller.setPointerDown(true);
    controller.doc.add({ element: { frame: 'Step 2' } });
    controller.doc.add({ element: { frame: 'Step 3' } });
    controller.sync();
    expect(controller.hasPendingScroll()).toBe(true);

    controller.dispose();
    expect(controller.hasPendingScroll()).toBe(false);
    controller.setPointerDown(false);
    expect(controller.flushPendingScroll()).toBe(false);
    expect(fake.scrollCalls).toHaveLength(0);
  });

  it('guard restores elements and missing formula SVG files wiped before initializeScene completes', () => {
    const fake = createViewportFakeHost({
      width: 1280,
      height: 860,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    const controller = new BoardController(fake.host);

    const f = controller.doc.add({ element: { frame: 'Formula' } });
    const eq = controller.doc.add({ frameId: f.id, element: { text: 'Y = C + I', latex: true } });
    const spec = controller.sync();
    expect(spec.files.length).toBeGreaterThan(0);

    // Simulate Excalidraw's async initializeScene replacing the scene with empty elements/files.
    fake.clearScene();
    fake.clearFiles();
    expect(fake.host.getSceneElementsIncludingDeleted()).toHaveLength(0);
    expect(Object.keys(fake.files)).toHaveLength(0);

    const restored = controller.guard();
    expect(restored).toEqual(expect.arrayContaining([f.id, eq.id]));
    expect(fake.host.getSceneElementsIncludingDeleted().map((e) => e.id)).toEqual(
      expect.arrayContaining([f.id, eq.id]),
    );
    expect(Object.keys(fake.files)).toContain(spec.files[0]!.id);
  });

  const narrowHost = (overrides: ViewportState = {}) =>
    createViewportFakeHost({
      width: 530,
      height: 600,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
      ...overrides,
    });
  const addPair = (controller: BoardController, title: string) => {
    const frame = controller.doc.add({ element: { frame: title } });
    const answer = controller.doc.add({
      frameId: frame.id,
      element: { answer: `mt-${title}`, check: 'freehand' },
    });
    return { frame, answer };
  };

  it('narrows the layout and scrolls even the first frame past the properties panel', () => {
    const fake = narrowHost({ width: 900 });
    const controller = new BoardController(fake.host, { getInsets: () => ({ left: 216 }) });
    const frame = controller.doc.add({ element: { frame: 'First' } });
    const spec = controller.sync();
    expect(controller.layoutWidth()).toBe(900 - 216 - 80);
    // The left edge lands right of the panel, at the same zoom.
    expect(spec.frames[frame.id]!.x + fake.state.scrollX!).toBeGreaterThanOrEqual(216);
    expect(fake.state.zoom).toBe(1);
    expect(fake.scrollCalls).toHaveLength(1);
  });

  it('moves the view right when the panel appears later, once, and never back', () => {
    // Placed on a narrow board with the mobile layout (no panel), then the window grows.
    const fake = narrowHost();
    let inset = 0;
    const controller = new BoardController(fake.host, { getInsets: () => ({ left: inset }) });
    const { answer } = addPair(controller, 'a');
    const spec = controller.sync();
    const x = () => spec.frames[answer.id]!.x + fake.state.scrollX!;
    const scrollY = fake.state.scrollY;
    const calls = fake.scrollCalls.length;

    fake.state.width = 1100;
    inset = 216;
    controller.setPointerDown(true);
    expect(controller.syncInsets()).toBe(false); // never under a stroke
    controller.setPointerDown(false);
    expect(x()).toBeGreaterThanOrEqual(216);
    expect(fake.state.scrollY).toBe(scrollY);
    expect(fake.scrollCalls).toHaveLength(calls + 1);
    expect(fake.scrollCalls.at(-1)!.captureUpdate).toBe('NEVER');

    inset = 0;
    controller.syncInsets();
    inset = 216;
    controller.syncInsets();
    expect(fake.scrollCalls).toHaveLength(calls + 1);
  });

  it('leaves the view alone once the student has moved it or drawn', () => {
    for (const touch of ['pan', 'draw'] as const) {
      const fake = narrowHost();
      let inset = 0;
      const controller = new BoardController(fake.host, { getInsets: () => ({ left: inset }) });
      addPair(controller, 'a');
      controller.sync();
      fake.state.width = 1100;
      if (touch === 'pan') fake.state.scrollX = 10;
      else {
        fake.host.updateScene({
          elements: [
            ...fake.host.getSceneElementsIncludingDeleted(),
            { id: 'ink', type: 'freedraw', version: 1 } as unknown as ExcalidrawElement,
          ],
        });
      }
      const calls = fake.scrollCalls.length;
      inset = 216;
      expect(controller.syncInsets()).toBe(false);
      expect(fake.scrollCalls).toHaveLength(calls);
    }
  });

  it('places the latest frame again when a bottom bar appears over it', () => {
    const fake = narrowHost({ height: 800 });
    let bottom = 0;
    const controller = new BoardController(fake.host, { getInsets: () => ({ bottom }) });
    const { answer } = addPair(controller, 'a');
    const spec = controller.sync();
    bottom = 100;
    expect(controller.syncInsets()).toBe(true);
    const rect = spec.frames[answer.id]!;
    expect(rect.y + rect.h + fake.state.scrollY!).toBeLessThanOrEqual(800 - 100);
  });

  it('waits while the number field has focus and scrolls after it loses it', () => {
    const fake = narrowHost();
    let typing = true;
    const controller = new BoardController(fake.host, { isTextEntryFocused: () => typing });
    addPair(controller, 'a');
    controller.sync();
    expect(controller.hasPendingScroll()).toBe(true);
    expect(fake.scrollCalls).toHaveLength(0);
    typing = false;
    expect(controller.flushPendingScroll()).toBe(true);
    expect(fake.scrollCalls).toHaveLength(1);
  });

  it('drops a waiting scroll if the student moved the view, but not for a later frame', () => {
    for (const moved of [{ scrollX: -50 }, { scrollY: 40 }, { zoom: 0.8 }]) {
      const fake = narrowHost();
      const controller = new BoardController(fake.host);
      controller.setPointerDown(true);
      addPair(controller, 'a');
      controller.sync();
      Object.assign(fake.state, moved);
      controller.setPointerDown(false);
      expect(controller.hasPendingScroll()).toBe(false);
      expect(fake.scrollCalls).toHaveLength(0);

      addPair(controller, 'b');
      controller.sync();
      expect(fake.scrollCalls).toHaveLength(1);
    }
  });

  it('stops treating the focused number field as typing once the answer is sent', () => {
    const fake = narrowHost();
    const controller = new BoardController(fake.host, { isTextEntryFocused: () => true });
    const frame = controller.doc.add({ element: { frame: 'n' } });
    const answer = controller.doc.add({
      frameId: frame.id,
      element: { answer: 'mt-n', check: 'number' },
    });
    controller.sync();
    controller.setAnswerRawNumber(answer.id, '5');
    controller.setAnswerConfidence(answer.id, 'confident');
    expect(fake.scrollCalls).toHaveLength(0);
    expect(controller.submitCheck(answer.id, () => {})).toBe(true);
    expect(fake.scrollCalls).toHaveLength(1);
    expect(controller.hasPendingScroll()).toBe(false);

    // The next frame scrolls although the focus never left.
    addPair(controller, 'next');
    controller.sync();
    expect(fake.scrollCalls).toHaveLength(2);

    // Typing again counts as busy again.
    controller.setAnswerRawNumber(answer.id, '6');
    addPair(controller, 'later');
    controller.sync();
    expect(controller.hasPendingScroll()).toBe(true);
    controller.dispose();
  });

  it('does not move for a panel that appears without covering the frame, or goes away', () => {
    const fake = narrowHost({ width: 1100, height: 800 });
    let left = 228;
    const controller = new BoardController(fake.host, { getInsets: () => ({ left }) });
    addPair(controller, 'a');
    controller.sync();
    const calls = fake.scrollCalls.length;
    for (const next of [0, 228, 240, 0]) {
      left = next;
      expect(controller.syncInsets()).toBe(false);
    }
    expect(fake.scrollCalls).toHaveLength(calls);
  });

  describe('BoardController verdict in view (BOARD-17)', () => {
    const verdictFor = (frameId: string, taskId: string, summary = 'Перевір знак.'): Verdict => ({
      taskId,
      frameId,
      status: 'partial',
      summary,
      comments: [{ text: 'Тут мінус' }],
      checkedBy: 'model',
    });

    const addNumberPair = (controller: BoardController, title: string) => {
      const frame = controller.doc.add({ element: { frame: title } });
      const answer = controller.doc.add({
        frameId: frame.id,
        element: { answer: `mt-${title}`, check: 'number' },
      });
      return { frame, answer };
    };

    const board920x800 = (overrides: ViewportState = {}, insets = { left: 216, top: 56 }) => {
      const fake = createViewportFakeHost({
        width: 920,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
        ...overrides,
      });
      const controller = new BoardController(fake.host, { getInsets: () => insets });
      return { fake, controller };
    };

    const panelScreenRect = (
      frameRect: { x: number; y: number; w: number; h: number },
      state: ViewportState,
      size: { width: number; height: number },
    ) => {
      const zoom = state.zoom ?? 1;
      const scrollX = state.scrollX ?? 0;
      const scrollY = state.scrollY ?? 0;
      const left = (frameRect.x + scrollX) * zoom;
      const top = (frameRect.y + frameRect.h + scrollY) * zoom + VERDICT_PANEL_GAP_PX;
      return { left, top, right: left + size.width, bottom: top + size.height };
    };

    it('scrolls both frame and panel into the free area on 920x800 with top/left insets', () => {
      const insets = { left: 216, top: 56 };
      const { fake, controller } = board920x800({}, insets);
      const { answer } = addPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;
      const size = { width: 440, height: 180 };

      // Ensure the panel starts below the bottom edge.
      expect(panelScreenRect(frameRect, fake.state, size).bottom).toBeGreaterThan(800);
      const callsBefore = fake.scrollCalls.length;

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(fake.scrollCalls).toHaveLength(callsBefore);
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsBefore + 1);
      expect(fake.scrollCalls.at(-1)!.captureUpdate).toBe('NEVER');
      expect(fake.state.zoom).toBe(1);

      const panel = panelScreenRect(frameRect, fake.state, size);
      const frameTop = frameRect.y + fake.state.scrollY!;
      const frameLeft = frameRect.x + fake.state.scrollX!;
      expect(frameTop).toBeGreaterThanOrEqual(insets.top);
      expect(frameLeft).toBeGreaterThanOrEqual(insets.left);
      expect(frameLeft + frameRect.w).toBeLessThanOrEqual(920);
      expect(panel.top).toBeGreaterThanOrEqual(insets.top);
      expect(panel.bottom).toBeLessThanOrEqual(800);
      expect(panel.left).toBeGreaterThanOrEqual(insets.left);
      expect(panel.right).toBeLessThanOrEqual(920);
    });

    it('places the panel fully visible at the bottom when frame + panel exceed the free height', () => {
      const insets = { left: 216, top: 56 };
      const { fake, controller } = board920x800({ height: 500 }, insets);
      const { answer } = addPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;
      const size = { width: 440, height: 200 };

      expect(frameRect.h + VERDICT_PANEL_GAP_PX + size.height).toBeGreaterThan(500 - insets.top);

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      const panel = panelScreenRect(frameRect, fake.state, size);
      expect(panel.top).toBeGreaterThanOrEqual(insets.top);
      expect(panel.bottom).toBeLessThanOrEqual(500);
      expect(panel.bottom).toBeCloseTo(500 - 8, 6);
    });

    it.each([
      { zoom: 0.5, panel: { width: 240, height: 180 } },
      { zoom: 2, panel: { width: 440, height: 180 } },
    ])('keeps zoom $zoom unchanged and brings the panel into view', ({ zoom, panel }) => {
      const insets = { left: 216, top: 56 };
      const { fake, controller } = board920x800({ zoom }, insets);
      const { answer } = addPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;

      // Place frame near the bottom-left of the free area so the panel starts below 800 px.
      fake.state.scrollX = insets.left / zoom - frameRect.x;
      fake.state.scrollY = 790 / zoom - (frameRect.y + frameRect.h);
      const callsBefore = fake.scrollCalls.length;

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, panel)).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsBefore + 1);
      expect(fake.state.zoom).toBe(zoom);

      const p = panelScreenRect(frameRect, fake.state, panel);
      expect(p.left).toBeGreaterThanOrEqual(insets.left - 1e-6);
      expect(p.right).toBeLessThanOrEqual(920 + 1e-6);
      expect(p.top).toBeGreaterThanOrEqual(insets.top - 1e-6);
      expect(p.bottom).toBeLessThanOrEqual(800 + 1e-6);
    });

    it('does not call updateScene when the frame and panel are already visible', () => {
      const { fake, controller } = board920x800();
      const { answer } = addPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;
      const size = { width: 440, height: 180 };

      // Position so both frame and panel fit with margin inside [216..920]×[56..800].
      fake.state.scrollX = 240 - frameRect.x;
      fake.state.scrollY = 120 - frameRect.y;
      const callsBefore = fake.scrollCalls.length;

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsBefore);
    });

    it('ignores repeated size reports, stale flips, and re-syncs, but scrolls on a second showVerdict', () => {
      const { fake, controller } = board920x800();
      const { answer } = addNumberPair(controller, 'a');
      controller.sync();
      const size = { width: 440, height: 180 };

      const callsAfterSync = fake.scrollCalls.length;
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 1);

      // Pan panel back off-screen: repeated report, stale flip, and re-sync must not scroll.
      fake.state.scrollY = 0;
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      controller.setAnswerRawNumber(answer.id, '42');
      expect(controller.verdictEntry(answer.id)?.stale).toBe(true);
      controller.sync();
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 1);

      // A second showVerdict (re-check) requests a scroll again.
      controller.showVerdict(verdictFor(answer.id, 'mt-a', 'Повторна перевірка.'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 2);
    });

    it('waits while pointer is down or typing, and drops the request if the student panned', () => {
      let typing = false;
      const fake = createViewportFakeHost({
        width: 920,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
      });
      const controller = new BoardController(fake.host, {
        getInsets: () => ({ left: 216, top: 56 }),
        isTextEntryFocused: () => typing,
      });
      const { answer } = addPair(controller, 'a');
      controller.sync();
      const size = { width: 440, height: 180 };
      const callsAfterSync = fake.scrollCalls.length;

      // Pointer down defers until release.
      controller.setPointerDown(true);
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync);
      controller.setPointerDown(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 1);

      // Student pans while busy: request is dropped on release.
      fake.state.scrollY = 0;
      controller.setPointerDown(true);
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      fake.state.scrollY = -20;
      controller.setPointerDown(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 1);

      // Focused text entry defers until blur.
      fake.state.scrollY = 0;
      typing = true;
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
      typing = false;
      controller.textEntryBlurred();
      expect(fake.scrollCalls).toHaveLength(callsAfterSync + 2);
    });

    it('gives priority to a new tutor frame added after the verdict or after submitCheck', () => {
      const size = { width: 440, height: 180 };

      // Idle: frame added after showVerdict drops the unmeasured verdict request.
      const idleCase = board920x800();
      const idleA = addPair(idleCase.controller, 'a');
      idleCase.controller.sync();
      idleCase.controller.showVerdict(verdictFor(idleA.answer.id, 'mt-a'));
      addPair(idleCase.controller, 'b');
      idleCase.controller.sync();
      const idleCalls = idleCase.fake.scrollCalls.length;
      expect(idleCase.controller.verdictPanelRendered(idleA.answer.id, size)).toBe(false);
      expect(idleCase.fake.scrollCalls).toHaveLength(idleCalls);

      // Busy: frame added after submitCheck beats the arriving verdict.
      const afterSubmit = board920x800();
      const a1 = addNumberPair(afterSubmit.controller, 'a');
      afterSubmit.controller.sync();
      afterSubmit.controller.setAnswerRawNumber(a1.answer.id, '5');
      afterSubmit.controller.setAnswerConfidence(a1.answer.id, 'confident');
      expect(afterSubmit.controller.submitCheck(a1.answer.id, () => {})).toBe(true);
      afterSubmit.controller.setPointerDown(true);
      const b1 = addPair(afterSubmit.controller, 'b');
      const afterSpec = afterSubmit.controller.sync();
      afterSubmit.controller.showVerdict(verdictFor(a1.answer.id, 'mt-a'));
      afterSubmit.controller.verdictPanelRendered(a1.answer.id, size);
      afterSubmit.controller.setPointerDown(false);
      const b1Rect = afterSpec.frames[b1.answer.id]!;
      expect(afterSubmit.fake.state.scrollY).toBe(800 - 24 - (b1Rect.y + b1Rect.h));
      afterSubmit.controller.dispose();

      // Busy: frame added before submitCheck loses to the arriving verdict.
      const beforeSubmit = board920x800();
      const a2 = addNumberPair(beforeSubmit.controller, 'a');
      const a2Spec = beforeSubmit.controller.sync();
      beforeSubmit.controller.setAnswerRawNumber(a2.answer.id, '5');
      beforeSubmit.controller.setAnswerConfidence(a2.answer.id, 'confident');
      beforeSubmit.controller.setPointerDown(true);
      addPair(beforeSubmit.controller, 'b');
      beforeSubmit.controller.sync();
      expect(beforeSubmit.controller.submitCheck(a2.answer.id, () => {})).toBe(true);
      beforeSubmit.controller.showVerdict(verdictFor(a2.answer.id, 'mt-a'));
      beforeSubmit.controller.verdictPanelRendered(a2.answer.id, size);
      beforeSubmit.controller.setPointerDown(false);
      const p2 = panelScreenRect(a2Spec.frames[a2.answer.id]!, beforeSubmit.fake.state, size);
      expect(p2.top).toBeGreaterThanOrEqual(56);
      expect(p2.bottom).toBeLessThanOrEqual(800);
      expect(beforeSubmit.fake.state.scrollY).toBeLessThan(0);
      // Confirm it scrolled for a2's panel (not down to b's answer frame).
      expect(p2.bottom).toBeGreaterThan(700);
      beforeSubmit.controller.dispose();
    });

    it('drops the verdict scroll request on clearVerdict, removal, reset, empty doc, and dispose', () => {
      const size = { width: 440, height: 180 };

      for (const action of ['clear', 'remove', 'reset', 'empty', 'dispose'] as const) {
        const { fake, controller } = board920x800();
        const { answer } = addPair(controller, 'a');
        controller.sync();
        const callsBefore = fake.scrollCalls.length;

        controller.setPointerDown(true);
        controller.showVerdict(verdictFor(answer.id, 'mt-a'));
        expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);

        if (action === 'clear') {
          controller.clearVerdict(answer.id);
        } else if (action === 'remove') {
          controller.doc.revert({ added: answer });
          controller.sync();
        } else if (action === 'reset') {
          controller.doc.update({
            id: answer.id,
            element: { answer: 'mt-new', check: 'freehand' },
          });
          controller.sync();
        } else if (action === 'empty') {
          controller.doc.clear();
          controller.sync();
        } else {
          controller.dispose();
        }

        controller.setPointerDown(false);
        expect(fake.scrollCalls, action).toHaveLength(callsBefore);
      }
    });

    it('does not let syncInsets scroll the latest frame back after a verdict scroll', () => {
      let left = 0;
      const fake = createViewportFakeHost({
        width: 920,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
      });
      const controller = new BoardController(fake.host, {
        getInsets: () => ({ left, top: 56 }),
      });
      const { answer } = addPair(controller, 'a');
      controller.sync();
      const size = { width: 440, height: 180 };

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      const callsAfterVerdict = fake.scrollCalls.length;

      left = 216;
      expect(controller.syncInsets()).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterVerdict);
    });

    it.each([
      {
        move: 'pan',
        apply: (state: ViewportState) => {
          state.scrollX = -40;
        },
      },
      {
        move: 'zoom',
        apply: (state: ViewportState) => {
          state.zoom = 1.5;
        },
      },
    ])('does not scroll if the student made a $move between submit and verdict', ({ apply }) => {
      const { fake, controller } = board920x800();
      const { answer } = addNumberPair(controller, 'a');
      controller.sync();
      controller.setAnswerRawNumber(answer.id, '5');
      controller.setAnswerConfidence(answer.id, 'confident');
      expect(controller.submitCheck(answer.id, () => {})).toBe(true);

      const callsAfterSubmit = fake.scrollCalls.length;
      apply(fake.state);

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictEntry(answer.id)?.verdict.summary).toBe('Перевір знак.');
      expect(controller.verdictPanelRendered(answer.id, { width: 440, height: 180 })).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterSubmit);
      controller.dispose();
    });

    it('scrolls to the verdict when the view did not change between submit and verdict', () => {
      const { fake, controller } = board920x800();
      const { answer } = addNumberPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;
      const size = { width: 440, height: 180 };
      controller.setAnswerRawNumber(answer.id, '5');
      controller.setAnswerConfidence(answer.id, 'confident');
      expect(controller.submitCheck(answer.id, () => {})).toBe(true);

      const callsAfterSubmit = fake.scrollCalls.length;
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsAfterSubmit + 1);
      const p = panelScreenRect(frameRect, fake.state, size);
      expect(p.top).toBeGreaterThanOrEqual(56);
      expect(p.bottom).toBeLessThanOrEqual(800);
      controller.dispose();
    });

    it('still scrolls to the verdict after a controller scroll between submit and verdict', () => {
      let left = 0;
      const fake = createViewportFakeHost({
        width: 920,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
      });
      const controller = new BoardController(fake.host, {
        getInsets: () => ({ left, top: 56 }),
      });
      const { answer } = addNumberPair(controller, 'a');
      controller.sync();
      controller.setAnswerRawNumber(answer.id, '5');
      controller.setAnswerConfidence(answer.id, 'confident');
      expect(controller.submitCheck(answer.id, () => {})).toBe(true);

      // Insets grow and syncInsets moves the board: not a student move.
      const scrollXBefore = fake.state.scrollX;
      left = 216;
      expect(controller.syncInsets()).toBe(true);
      expect(fake.state.scrollX).not.toBe(scrollXBefore);

      const callsAfterInset = fake.scrollCalls.length;
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, { width: 440, height: 180 })).toBe(true);
      expect(fake.scrollCalls).toHaveLength(callsAfterInset + 1);
      controller.dispose();
    });

    it('does not scroll back to a verdict when a newer tutor frame was already scrolled to', () => {
      const { fake, controller } = board920x800();
      const { answer } = addNumberPair(controller, 'a');
      controller.sync();
      controller.setAnswerRawNumber(answer.id, '5');
      controller.setAnswerConfidence(answer.id, 'confident');
      expect(controller.submitCheck(answer.id, () => {})).toBe(true);

      const b = addPair(controller, 'b');
      const spec = controller.sync();
      expect(controller.hasPendingScroll()).toBe(false);
      const bRect = spec.frames[b.answer.id]!;
      const scrollAfterB = { scrollX: fake.state.scrollX, scrollY: fake.state.scrollY };
      const callsAfterB = fake.scrollCalls.length;

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, { width: 440, height: 180 })).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterB);
      expect({ scrollX: fake.state.scrollX, scrollY: fake.state.scrollY }).toEqual(scrollAfterB);
      expect(fake.state.scrollY).toBe(800 - 24 - (bRect.y + bRect.h));
      controller.dispose();
    });

    it('scrolls to the verdict after re-submitting frame A following a new tutor frame', () => {
      vi.useFakeTimers();
      try {
        const { fake, controller } = board920x800();
        const { answer } = addNumberPair(controller, 'a');
        const specA = controller.sync();
        const aRect = specA.frames[answer.id]!;
        const size = { width: 440, height: 180 };
        controller.setAnswerRawNumber(answer.id, '5');
        controller.setAnswerConfidence(answer.id, 'confident');
        expect(controller.submitCheck(answer.id, () => {})).toBe(true);
        vi.advanceTimersByTime(VOID_CHECK_GUARD_MS);

        addPair(controller, 'b');
        controller.sync();
        expect(controller.hasPendingScroll()).toBe(false);

        // Re-submit frame A: its recorded frameSeq and view stamp update to the current state.
        expect(controller.submitCheck(answer.id, () => {})).toBe(true);
        const callsAfterResubmit = fake.scrollCalls.length;
        controller.showVerdict(verdictFor(answer.id, 'mt-a'));
        expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
        expect(fake.scrollCalls).toHaveLength(callsAfterResubmit + 1);
        const p = panelScreenRect(aRect, fake.state, size);
        expect(p.top).toBeGreaterThanOrEqual(56);
        expect(p.bottom).toBeLessThanOrEqual(800);
        controller.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('allows verdict scroll right after submit with focus kept, but waits when typing resumes', () => {
      vi.useFakeTimers();
      try {
        let focused = true;
        const fake = createViewportFakeHost({
          width: 920,
          height: 800,
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
        });
        const controller = new BoardController(fake.host, {
          getInsets: () => ({ left: 216, top: 56 }),
          isTextEntryFocused: () => focused,
        });
        const { answer } = addNumberPair(controller, 'a');
        controller.sync();
        const size = { width: 440, height: 180 };
        controller.setAnswerRawNumber(answer.id, '5');
        controller.setAnswerConfidence(answer.id, 'confident');

        // Submit keeps focus (Ctrl+Enter): verdict scroll is allowed without blur.
        expect(controller.submitCheck(answer.id, () => {})).toBe(true);
        const callsAfterSubmit = fake.scrollCalls.length;
        controller.showVerdict(verdictFor(answer.id, 'mt-a'));
        expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
        expect(fake.scrollCalls).toHaveLength(callsAfterSubmit + 1);

        // Reset scroll so the panel is off-screen again, wait past void guard, and re-submit.
        vi.advanceTimersByTime(VOID_CHECK_GUARD_MS);
        fake.state.scrollY = 40;
        expect(controller.submitCheck(answer.id, () => {})).toBe(true);

        // Typing in the focused number field again counts as busy: verdict scroll waits until blur.
        controller.setAnswerRawNumber(answer.id, '6');
        const callsBeforeSecond = fake.scrollCalls.length;
        controller.showVerdict(verdictFor(answer.id, 'mt-a', 'Друга перевірка.'));
        expect(controller.verdictPanelRendered(answer.id, size)).toBe(false);
        expect(fake.scrollCalls).toHaveLength(callsBeforeSecond);

        focused = false;
        controller.textEntryBlurred();
        expect(fake.scrollCalls).toHaveLength(callsBeforeSecond + 1);
        controller.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('resets textEntryDone on direction/choice student input, not on setAnswerValue', () => {
      vi.useFakeTimers();
      try {
        const fake = createViewportFakeHost({
          width: 920,
          height: 800,
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
        });
        const controller = new BoardController(fake.host, {
          getInsets: () => ({ left: 216, top: 56 }),
          isTextEntryFocused: () => true,
        });
        const frame = controller.doc.add({ element: { frame: 'd' } });
        const dir = controller.doc.add({
          frameId: frame.id,
          element: { answer: 'mt-d', check: 'direction', directions: ['left', 'right'] },
        });
        const choiceFrame = controller.doc.add({ element: { frame: 'c' } });
        const ch = controller.doc.add({
          frameId: choiceFrame.id,
          element: {
            answer: 'mt-c',
            check: 'choice',
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
        });
        controller.sync();
        controller.setAnswerDirection(dir.id, 'left');
        controller.setAnswerConfidence(dir.id, 'confident');

        // Programmatic setAnswerValue after submit must not re-mark the field as busy.
        expect(controller.submitCheck(dir.id, () => {})).toBe(true);
        controller.setAnswerValue(dir.id, { check: 'direction', value: 'right' });
        addPair(controller, 'after-programmatic');
        controller.sync();
        expect(controller.hasPendingScroll()).toBe(false);

        // Direction input resets textEntryDone so the next frame waits.
        controller.setAnswerDirection(dir.id, 'left');
        addPair(controller, 'after-direction');
        controller.sync();
        expect(controller.hasPendingScroll()).toBe(true);

        // Choice input also resets textEntryDone after a submit.
        vi.advanceTimersByTime(VOID_CHECK_GUARD_MS);
        controller.setAnswerChoice(ch.id, 'a');
        controller.setAnswerConfidence(ch.id, 'confident');
        expect(controller.submitCheck(ch.id, () => {})).toBe(true);
        controller.setAnswerChoice(ch.id, 'b');
        addPair(controller, 'after-choice');
        controller.sync();
        expect(controller.hasPendingScroll()).toBe(true);
        controller.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('clears the submitted view stamp only for the failing token', async () => {
      const { fake, controller } = board920x800();
      const { answer } = addNumberPair(controller, 'a');
      controller.sync();
      controller.setAnswerRawNumber(answer.id, '5');
      controller.setAnswerConfidence(answer.id, 'confident');

      // Sync throw clears the submitted record, so showVerdict falls back to the current view.
      expect(() =>
        controller.submitCheck(answer.id, () => {
          throw new Error('boom');
        }),
      ).toThrow('boom');
      fake.state.scrollX = -40;
      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, { width: 440, height: 180 })).toBe(true);

      // A late rejection from an older token must not clear the newer submit's view stamp.
      let rejectOld: (reason: unknown) => void = () => {};
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      fake.state.scrollX = 200;
      expect(
        controller.submitCheck(
          answer.id,
          () => new Promise<void>((_, reject) => (rejectOld = reject)),
        ),
      ).toBe(true);
      controller.setCheckPending(true);
      controller.setCheckPending(false);
      expect(controller.submitCheck(answer.id, () => {})).toBe(true);
      rejectOld(new Error('late'));
      await Promise.resolve();
      await Promise.resolve();
      errorSpy.mockRestore();

      fake.state.scrollX = -40;
      const callsBefore = fake.scrollCalls.length;
      controller.showVerdict(verdictFor(answer.id, 'mt-a', 'Після збою старого.'));
      expect(controller.verdictPanelRendered(answer.id, { width: 440, height: 180 })).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsBefore);
      controller.dispose();
    });

    it('does not move the board back when an inset partly covers the latest frame after a verdict scroll', () => {
      let left = 0;
      const fake = createViewportFakeHost({
        width: 920,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
      });
      const controller = new BoardController(fake.host, {
        getInsets: () => ({ left, top: 56 }),
      });
      const { answer } = addPair(controller, 'a');
      const spec = controller.sync();
      const frameRect = spec.frames[answer.id]!;
      const size = { width: 440, height: 180 };

      controller.showVerdict(verdictFor(answer.id, 'mt-a'));
      expect(controller.verdictPanelRendered(answer.id, size)).toBe(true);
      const callsAfterVerdict = fake.scrollCalls.length;
      const scrollAfterVerdict = { scrollX: fake.state.scrollX, scrollY: fake.state.scrollY };

      // Grow left inset so it partly covers the answer frame itself (no student work added).
      left = 500;
      const frameLeft = frameRect.x + fake.state.scrollX!;
      expect(frameLeft).toBeLessThan(left);
      expect(frameLeft + frameRect.w).toBeGreaterThan(left);

      expect(controller.syncInsets()).toBe(false);
      expect(fake.scrollCalls).toHaveLength(callsAfterVerdict);
      expect({ scrollX: fake.state.scrollX, scrollY: fake.state.scrollY }).toEqual(
        scrollAfterVerdict,
      );
    });
  });
});

describe('BOARD-15 host check, answerStatus stability, and menu handle actions', () => {
  function createBoard15Host() {
    let scene: ExcalidrawElement[] = [];
    let editingTextElement: ExcalidrawElement | null = null;
    let selectedElementIds: Record<string, true> = {};
    let viewBackgroundColor = DEFAULT_CANVAS_BACKGROUND;
    const files: BinaryFiles = {};
    const calls: {
      elements?: readonly ExcalidrawElement[];
      appState?: Partial<AppState>;
      captureUpdate?: unknown;
    }[] = [];

    const host: ExcalidrawHost = {
      addFiles: vi.fn((incoming: Parameters<ExcalidrawHost['addFiles']>[0]) => {
        for (const f of incoming) files[f.id] = f;
      }),
      getAppState: () =>
        ({
          selectedElementIds,
          newElement: null,
          editingTextElement,
          viewBackgroundColor,
        }) as unknown as AppState,
      getFiles: () => files,
      getSceneElements: () =>
        scene.filter((e) => !e.isDeleted) as unknown as ReturnType<
          ExcalidrawHost['getSceneElements']
        >,
      getSceneElementsIncludingDeleted: () =>
        scene as unknown as ReturnType<ExcalidrawHost['getSceneElementsIncludingDeleted']>,
      updateScene: vi.fn(
        (data: {
          elements?: readonly ExcalidrawElement[] | null;
          appState?: Partial<AppState> | null;
          captureUpdate?: unknown;
        }) => {
          if (data.elements) scene = [...data.elements];
          if (data.appState?.selectedElementIds) {
            selectedElementIds = data.appState.selectedElementIds;
          }
          if (typeof data.appState?.viewBackgroundColor === 'string') {
            viewBackgroundColor = data.appState.viewBackgroundColor;
          }
          calls.push({
            elements: data.elements ?? undefined,
            appState: data.appState ?? undefined,
            captureUpdate: data.captureUpdate,
          });
        },
      ),
    };

    const pushStudent = (el: MockElement) => {
      scene = [...scene, el as unknown as ExcalidrawElement];
    };
    const removeById = (id: string) => {
      scene = scene.filter((e) => e.id !== id);
    };
    const replaceById = (id: string, next: MockElement) => {
      scene = scene.map((e) => (e.id === id ? (next as unknown as ExcalidrawElement) : e));
    };

    return {
      host,
      calls,
      scene: () => scene,
      background: () => viewBackgroundColor,
      setEditingText: (el: ExcalidrawElement | null) => {
        editingTextElement = el;
      },
      setSelected: (ids: Record<string, true>) => {
        selectedElementIds = ids;
      },
      pushStudent,
      removeById,
      replaceById,
    };
  }

  function makeStroke(id: string, frameId: string, x: number, y: number): MockElement {
    return {
      id,
      type: 'freedraw',
      x,
      y,
      width: 40,
      height: 10,
      angle: 0,
      version: 1,
      versionNonce: 1,
      updated: 1,
      index: null,
      isDeleted: false,
      locked: false,
      strokeColor: '#2B568F',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 1,
      opacity: 100,
      frameId,
      groupIds: [],
      link: null,
      points: [
        [0, 0],
        [40, 10],
      ],
    };
  }

  it('tracks answerStatus with stable snapshot references across all state transitions', async () => {
    const fake = createBoard15Host();
    const controller = new BoardController(fake.host);
    const notifications = vi.fn();
    controller.subscribeAnswers(notifications);

    // No answer frames yet -> null
    expect(controller.answerStatus()).toBeNull();

    const f = controller.doc.add({ element: { frame: 'Крок 1' } });
    const a = controller.doc.add({
      frameId: f.id,
      element: { answer: 'mt-1', check: 'freehand' },
    });
    const spec = controller.sync();
    const rect = spec.frames[a.id]!;

    const s0 = controller.answerStatus();
    expect(s0).toEqual({ frameId: a.id, ready: false, pending: false });
    // Exact same object reference when nothing changed (useSyncExternalStore requirement).
    expect(controller.answerStatus()).toBe(s0);

    // Adding a mark makes it ready without requiring confidence.
    fake.pushStudent(makeStroke('st-1', a.id, rect.x + 20, rect.y + 40));
    controller.notifyIfAnswerMarksChanged();
    const s1 = controller.answerStatus();
    expect(s1).toEqual({ frameId: a.id, ready: true, pending: false });
    expect(s1).not.toBe(s0);
    expect(controller.answerStatus()).toBe(s1);

    // Text editing blocks readiness; ending text editing restores it.
    fake.setEditingText({ id: 'txt-edit', type: 'text' } as unknown as ExcalidrawElement);
    controller.notifyIfAnswerMarksChanged();
    const sEdit = controller.answerStatus();
    expect(sEdit).toEqual({ frameId: a.id, ready: false, pending: false });
    fake.setEditingText(null);
    controller.notifyIfAnswerMarksChanged();
    expect(controller.answerStatus()).toEqual({ frameId: a.id, ready: true, pending: false });

    // Submit with explicit confidence enters pending/inFlight and does not mutate stored confidence.
    let finishCheck: () => void = () => {};
    const onCheck = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCheck = resolve;
        }),
    );
    expect(controller.submitCheck(a.id, onCheck)).toBe(false);
    expect(onCheck).not.toHaveBeenCalled();

    expect(controller.submitCheck(a.id, onCheck, { confidence: 'unsure' })).toBe(true);
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(onCheck).toHaveBeenCalledWith({
      frameId: a.id,
      taskId: 'mt-1',
      confidence: 'unsure',
      answer: null,
    });
    expect(controller.answerState(a.id).confidence).toBeNull();
    expect(controller.answerStatus(a.id)).toEqual({ frameId: a.id, ready: false, pending: true });

    // Duplicate submit while in flight is refused.
    expect(controller.submitCheck(a.id, onCheck, { confidence: 'confident' })).toBe(false);

    finishCheck();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.answerStatus(a.id)).toEqual({ frameId: a.id, ready: true, pending: false });

    // Erasing the mark drops readiness back to false.
    fake.removeById('st-1');
    controller.notifyIfAnswerMarksChanged();
    expect(controller.answerStatus(a.id)).toEqual({ frameId: a.id, ready: false, pending: false });

    // Replacing the question resets readiness and updates notifications.
    const callsBeforeReset = notifications.mock.calls.length;
    controller.doc.update({
      id: a.id,
      element: { answer: 'mt-2', check: 'number', unit: 'грн' },
    });
    controller.sync();
    expect(notifications.mock.calls.length).toBeGreaterThan(callsBeforeReset);
    expect(controller.answerStatus(a.id)).toEqual({ frameId: a.id, ready: false, pending: false });

    controller.setAnswerRawNumber(a.id, '42');
    expect(controller.answerStatus(a.id)).toEqual({ frameId: a.id, ready: true, pending: false });
    expect(controller.submitCheck(undefined, onCheck)).toBe(false);
    expect(controller.submitCheck(undefined, onCheck, { confidence: 'guessing' })).toBe(true);
    expect(onCheck).toHaveBeenLastCalledWith({
      frameId: a.id,
      taskId: 'mt-2',
      confidence: 'guessing',
      answer: { check: 'number', value: 42, raw: '42' },
    });
    controller.dispose();
  });

  it('notifies subscribers when active frame switches by editing an existing mark without count change', () => {
    const fake = createBoard15Host();
    const controller = new BoardController(fake.host);
    // One answer frame per tutor frame, so the two answer frames need two tutor frames.
    const f1 = controller.doc.add({ element: { frame: 'Крок 1' } });
    const f2 = controller.doc.add({ element: { frame: 'Крок 2' } });
    const a1 = controller.doc.add({ frameId: f1.id, element: { answer: 't1', check: 'freehand' } });
    const a2 = controller.doc.add({ frameId: f2.id, element: { answer: 't2', check: 'freehand' } });
    const spec = controller.sync();
    const r1 = spec.frames[a1.id]!;
    const r2 = spec.frames[a2.id]!;

    fake.pushStudent(makeStroke('s1', a1.id, r1.x + 10, r1.y + 10));
    fake.pushStudent(makeStroke('s2', a2.id, r2.x + 10, r2.y + 10));
    controller.notifyIfAnswerMarksChanged();
    controller.markInteraction(a1.id);
    expect(controller.answerStatus()?.frameId).toBe(a1.id);

    const listener = vi.fn();
    controller.subscribeAnswers(listener);
    // Move s2 slightly (count of a2 stays 1, but active frame switches from a1 to a2).
    const prev = fake.scene().find((e) => e.id === 's2') as unknown as MockElement;
    fake.replaceById('s2', {
      ...prev,
      x: r2.x + 25,
      version: prev.version + 1,
      versionNonce: prev.versionNonce + 1,
    });
    controller.notifyIfAnswerMarksChanged();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(controller.answerStatus()?.frameId).toBe(a2.id);
  });

  it('notifies subscribers when focus alone moves the active answer frame', () => {
    const fake = createBoard15Host();
    const controller = new BoardController(fake.host);
    const f1 = controller.doc.add({ element: { frame: 'Крок 1' } });
    const f2 = controller.doc.add({ element: { frame: 'Крок 2' } });
    const a1 = controller.doc.add({ frameId: f1.id, element: { answer: 't1', check: 'number' } });
    const a2 = controller.doc.add({ frameId: f2.id, element: { answer: 't2', check: 'number' } });
    controller.sync();
    controller.markInteraction(a1.id);

    const listener = vi.fn();
    controller.subscribeAnswers(listener);
    controller.markInteraction(a2.id);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(controller.answerStatus()?.frameId).toBe(a2.id);
    controller.markInteraction(a2.id);
    expect(listener).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('clears the student layer undoably while keeping tutor elements intact, and updates canvas background', () => {
    const fake = createBoard15Host();
    const controller = new BoardController(fake.host);
    const f = controller.doc.add({ element: { frame: 'Крок 1' } });
    const a = controller.doc.add({ frameId: f.id, element: { answer: 't1', check: 'freehand' } });
    const spec = controller.sync();
    const rect = spec.frames[a.id]!;

    // Clearing an empty student layer does nothing (no undo entry).
    const callsEmpty = fake.calls.length;
    expect(controller.clearStudentLayer()).toBe(0);
    expect(fake.calls).toHaveLength(callsEmpty);

    fake.pushStudent(makeStroke('s1', a.id, rect.x + 10, rect.y + 10));
    fake.setSelected({ s1: true });
    controller.notifyIfAnswerMarksChanged();
    expect(controller.answerStatus(a.id)?.ready).toBe(true);

    const listener = vi.fn();
    controller.subscribeAnswers(listener);
    const tutorCountBefore = controller.tutorElements().length;
    const cleared = controller.clearStudentLayer();
    expect(cleared).toBe(1);
    expect(controller.tutorElements()).toHaveLength(tutorCountBefore);
    expect(controller.tutorElements().every((e) => !e.isDeleted && e.locked)).toBe(true);
    expect(fake.scene().find((e) => e.id === 's1')?.isDeleted).toBe(true);
    expect(fake.calls.at(-1)?.captureUpdate).toBe('IMMEDIATELY');
    expect(fake.calls.at(-1)?.appState?.selectedElementIds).toEqual({});
    expect(controller.answerStatus(a.id)?.ready).toBe(false);
    expect(listener).toHaveBeenCalled();

    // Canvas background set & reset without entering undo history.
    controller.setCanvasBackground('#f4f7f2');
    expect(fake.background()).toBe('#f4f7f2');
    expect(fake.calls.at(-1)?.captureUpdate).toBe('NEVER');

    controller.setCanvasBackground(null);
    expect(fake.background()).toBe(DEFAULT_CANVAS_BACKGROUND);
    expect(fake.calls.at(-1)?.captureUpdate).toBe('NEVER');
  });
});

describe('room for the verdict below an answer (BOARD-29)', () => {
  const verdictOf = (frameId: string, summary = 'Перевір знак.'): Verdict => ({
    taskId: 'mt-1',
    frameId,
    status: 'partial',
    summary,
    checkedBy: 'model',
  });
  const setup = (width = 1280) => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, {
      getContainerSize: () => ({ width, height: 800 }),
    });
    const step = controller.doc.add({ element: { frame: 'Крок 1' } }).id;
    const answer = (task: string, frameId = step) =>
      controller.doc.add({ frameId, element: { answer: task, check: 'freehand' } }).id;
    const next = (title = 'Крок 2') => controller.doc.add({ element: { frame: title } }).id;
    const frames = () => controller.scene().frames;
    const gap = (a: string, b: string) => frames()[b]!.y - (frames()[a]!.y + frames()[a]!.h);
    return { fake, controller, step, answer, next, frames, gap };
  };

  it.each([1280, 700])('the next step stands below a verdict already shown (%s px)', (width) => {
    const t = setup(width);
    const a = t.answer('mt-1');
    t.controller.sync();
    const before = t.frames()[a];
    t.controller.showVerdict(verdictOf(a));
    t.controller.verdictPanelRendered(a, { width: 440, height: 600 });
    const b = t.next();
    t.controller.sync();
    expect(t.gap(a, b)).toBeGreaterThanOrEqual(600 + VERDICT_PANEL_GAP_PX);
    expect(t.frames()[a]).toEqual(before);
  });

  it('keeps room before the verdict comes, and then nothing moves', () => {
    const t = setup();
    const a = t.answer('mt-1');
    const b = t.next();
    t.controller.sync();
    expect(t.gap(a, b)).toBeGreaterThanOrEqual(
      VERDICT_PANEL_EXPECTED_HEIGHT_PX + VERDICT_PANEL_GAP_PX,
    );
    const before = t.frames();
    t.fake.host.updateScene({
      elements: [
        ...t.fake.elements(),
        studentStroke('ink', before[b]!.x, before[b]!.y, [
          [0, 0],
          [30, 10],
        ]),
      ] as never,
    });
    // Longer than its place, then a second check with an even longer one.
    for (const height of [400, 900]) {
      t.controller.showVerdict(verdictOf(a));
      t.controller.verdictPanelRendered(a, { width: 440, height });
      t.next('Ще крок');
      t.controller.sync();
      expect(t.frames()).toMatchObject(before);
    }
    expect(t.fake.byId('ink')).toMatchObject({ x: before[b]!.x, y: before[b]!.y });
  });

  it('a verdict and a next step that are gone leave no room behind', () => {
    const t = setup();
    const a = t.answer('mt-1');
    t.controller.sync();
    t.controller.showVerdict(verdictOf(a));
    t.controller.verdictPanelRendered(a, { width: 440, height: 600 });
    const added = t.controller.doc.add({ element: { frame: 'Крок 2' } });
    t.controller.sync();
    t.controller.doc.revert({ added });
    t.controller.sync();
    t.controller.clearVerdict(a);
    const c = t.next();
    t.controller.sync();
    expect(t.gap(a, c)).toBe(verdictSpaceBelow(VERDICT_PANEL_EXPECTED_HEIGHT_PX, 1));
  });

  it('a frame without answers keeps the usual gap', () => {
    const t = setup();
    const b = t.next();
    t.controller.sync();
    expect(t.gap(t.step, b)).toBe(DEFAULT_LAYOUT_OPTIONS.frameGap);
  });
});

describe('a stroke being drawn while the scene changes (BOARD-31)', () => {
  /** A lesson step with an answer, and an unfinished element Excalidraw goes on writing to. */
  const setup = (type: 'freedraw' | 'arrow' | 'line') => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, { answerTitle: 'Твоя відповідь' });
    const step = controller.doc.add({ element: { frame: 'Крок 1' } }).id;
    const answer = controller.doc.add({
      frameId: step,
      element: { answer: 'mt-1', check: 'freehand' },
    }).id;
    controller.sync();
    const finished = studentStroke('finished', 0, 900, [[0, 0]]);
    const drawn = { ...studentStroke('drawn', 0, 950, [[0, 0]]), type } as ExcalidrawElement;
    fake.host.updateScene({ elements: [...fake.elements(), finished, drawn] as never });
    fake.setNewElement(drawn);
    controller.setPointerDown(true);
    const grow = (n: number) => {
      const points = Array.from({ length: n }, (_, i) => [i * 8, i]);
      Object.assign(drawn, { points, version: n });
    };
    return { fake, controller, step, answer, drawn, finished, grow };
  };
  type Setup = ReturnType<typeof setup>;

  const changes: [string, (t: Setup) => void][] = [
    [
      'a new frame',
      ({ controller }) => {
        controller.doc.add({ element: { frame: 'Крок 2' } });
        controller.sync();
      },
    ],
    [
      'a new answer frame',
      ({ controller }) => {
        const frameId = controller.doc.add({ element: { frame: 'Крок 2' } }).id;
        controller.doc.add({ frameId, element: { answer: 'mt-2', check: 'freehand' } });
        controller.sync();
      },
    ],
    [
      'text in a frame that is there',
      ({ controller, step }) => {
        controller.doc.add({ frameId: step, element: { text: 'Підказка' } });
        controller.sync();
      },
    ],
    [
      'a verdict and the next step',
      ({ controller, answer }) => {
        controller.showVerdict({
          taskId: 'mt-1',
          frameId: answer,
          status: 'partial',
          summary: 'Перевір знак.',
          checkedBy: 'model',
        });
        controller.verdictPanelRendered(answer, { width: 440, height: 600 });
        controller.doc.add({ element: { frame: 'Крок 2' } });
        controller.sync();
      },
    ],
    ['another interface language', ({ controller }) => controller.setAnswerTitle('Your answer')],
    [
      'a tutor element put back by the guard',
      ({ controller, fake, step }) => {
        const elements = fake.elements().map((e) => (e.id === step ? { ...e, x: 5000 } : e));
        fake.host.updateScene({ elements: elements });
        expect(controller.guard()).toEqual([step]);
      },
    ],
  ];

  it.each(
    changes.flatMap(([name, change]) =>
      (['freedraw', 'arrow', 'line'] as const).map((type) => [name, type, change] as const),
    ),
  )('%s keeps every point of a %s', (_, type, change) => {
    const t = setup(type);
    t.grow(10);
    change(t);
    t.grow(22);
    expect(t.fake.byId('drawn')?.id).toBe('drawn');
    expect((t.fake.byId('drawn') as ExcalidrawLinearElement).points).toHaveLength(22);
    // The very object, not a copy that happens to be equal: Excalidraw holds on to it.
    expect(t.fake.byId('drawn')).toBe(t.drawn);
    expect(t.fake.byId('finished')).toBe(t.finished);
    // Nothing of the tutor is lost, and the student's work stays on top of it.
    const ids = t.fake.elements().map((e) => e.id);
    for (const { id } of t.controller.scene().skeletons) expect(ids).toContain(id);
    expect(ids.slice(-2)).toEqual(['finished', 'drawn']);
  });

  // Excalidraw orders by `index` and redraws by `version`: a wrong index of the tutor can end up
  // above the ink, and an old version leaves the old picture.
  // The guard puts single elements back in their old place and keeps their index.
  const syncs = changes.filter(([name]) => !name.includes('guard'));
  it.each(syncs)('%s: the tutor gets new indices and higher versions', (_, change) => {
    const t = setup('freedraw');
    const isInk = (e: ExcalidrawElement) => e.id === 'finished' || e.id === 'drawn';
    const indexed = t.fake
      .elements()
      .map((e, i) => (isInk(e) ? e : { ...e, index: `a${i}`, version: 7 }));
    t.fake.host.updateScene({ elements: indexed as never });
    change(t);
    const tutor = t.fake.elements().filter((e) => !isInk(e));
    expect(tutor.length).toBeGreaterThanOrEqual(indexed.length - 2);
    expect(tutor.filter((e) => e.index !== null).map((e) => e.id)).toEqual([]);
    const known = new Set(indexed.map((e) => e.id));
    const kept = tutor.filter((e) => known.has(e.id));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.filter((e) => e.version <= 7).map((e) => e.id)).toEqual([]);
  });
});

describe('title of the answer frames (BOARD-19)', () => {
  it('comes from the host and changes with the language without moving anything', () => {
    const fake = createFakeHost();
    const controller = new BoardController(fake.host, { answerTitle: 'Your answer' });
    const step = controller.doc.add({ element: { frame: 'Demand' } }).id;
    const a = controller.doc.add({
      frameId: step,
      element: { answer: 'mt-1', check: 'freehand' },
    }).id;
    controller.sync();
    const names = () => [fake.byId(step), fake.byId(a)].map((e) => (e as { name?: string }).name);
    expect(names()).toEqual(['Demand', 'Your answer']);
    const frames = controller.scene().frames;
    controller.setAnswerTitle('Твоя відповідь');
    expect(names()).toEqual(['Demand', 'Твоя відповідь']);
    expect(controller.scene().frames).toEqual(frames);
    controller.setAnswerTitle(undefined);
    expect(names()[1]).toBe(ANSWER_TITLE);
  });
});
