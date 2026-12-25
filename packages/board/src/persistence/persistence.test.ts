// Save → restore on a second controller, as an application restart does it (BOARD-12). Excalidraw
// is faked here; the self-test repeats the round trip on the real one across a page reload.
import { readFileSync } from 'node:fs';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { Verdict } from '@tutor/contracts';
import { describe, expect, it, vi } from 'vitest';

let seed = 1;

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  convertToExcalidrawElements: (skeletons: Record<string, unknown>[]) => {
    const parentOf = new Map<string, string>();
    for (const s of skeletons) {
      for (const child of (s.children as string[] | undefined) ?? [])
        parentOf.set(child, s.id as string);
    }
    return skeletons.map(({ children: _, ...s }) => ({
      ...baseElement(s.id as string, s.type as string),
      seed: seed++,
      ...s,
      ...(Array.isArray(s.points) ? sizeOf(s.points as [number, number][]) : {}),
      ...(s.type === 'text' ? { originalText: s.text } : {}),
      frameId: parentOf.get(s.id as string) ?? null,
    }));
  },
  newElementWith: (el: ExcalidrawElement, updates: object) => ({
    ...el,
    ...updates,
    version: el.version + 1,
    versionNonce: el.versionNonce + 1,
  }),
  exportToBlob: vi.fn(),
}));

import { createBoardApi } from '../api';
import { BoardController, type ExcalidrawHost } from '../controller';
import type { AnimationScheduler } from '../curves';
import { semanticKey } from '../tutor/guard';
import { isBoardSaveError, parseSavedBoard, type SavedBoard } from './index';

const extent = (values: number[]) => Math.max(...values) - Math.min(...values);
const sizeOf = (points: [number, number][]) => ({
  width: extent(points.map((p) => p[0])),
  height: extent(points.map((p) => p[1])),
});

type El = Record<string, unknown> & { id: string; type: string };

function baseElement(id: string, type: string): El {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0,
    strokeColor: '#2B568F',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    roundness: null,
    seed: 7,
    version: 3,
    versionNonce: 11,
    updated: 1700000000000,
    index: 'a1',
    isDeleted: false,
    locked: false,
    groupIds: [],
    frameId: null,
    boundElements: null,
    link: null,
  };
}

const stroke = (id: string, patch: Partial<El> = {}): El => ({
  ...baseElement(id, 'freedraw'),
  points: [
    [0, 0],
    [4.25, 3.3333333],
    [10, 10],
  ],
  pressures: [0.12, 0.5512345, 0.98],
  simulatePressure: false,
  lastCommittedPoint: null,
  ...patch,
});

const studentText = (id: string, patch: Partial<El> = {}): El => ({
  ...baseElement(id, 'text'),
  text: 'бо попит',
  originalText: 'бо попит',
  fontSize: 20,
  fontFamily: 5,
  textAlign: 'left',
  verticalAlign: 'top',
  containerId: null,
  autoResize: true,
  lineHeight: 1.25,
  ...patch,
});

const PHOTO = {
  id: 'file-photo',
  mimeType: 'image/png',
  dataURL: 'data:image/png;base64,iVBORw0KGgo=',
  created: 1700000000000,
};

function createHost() {
  let scene: ExcalidrawElement[] = [];
  let appState: Record<string, unknown> = {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    viewBackgroundColor: '#ffffff',
    selectedElementIds: {},
    width: 1280,
    height: 800,
    isLoading: false,
  };
  let files: Record<string, unknown> = {};
  const captures: unknown[] = [];
  const clearHistory = vi.fn();
  const host = {
    addFiles: (list: { id: string }[]) => {
      files = { ...files, ...Object.fromEntries(list.map((f) => [f.id, f])) };
    },
    getAppState: () => appState as unknown as AppState,
    getFiles: () => files as BinaryFiles,
    getSceneElements: () => scene.filter((e) => !e.isDeleted),
    getSceneElementsIncludingDeleted: () => scene,
    updateScene: (data: {
      elements?: readonly ExcalidrawElement[];
      appState?: object;
      captureUpdate?: unknown;
    }) => {
      if (data.elements) scene = [...data.elements];
      if (data.appState) appState = { ...appState, ...data.appState };
      captures.push(data.captureUpdate);
    },
    history: { clear: clearHistory },
  } as unknown as ExcalidrawHost;
  return {
    host,
    captures,
    clearHistory,
    scene: () => scene,
    files: () => files,
    appState: () => appState,
    setAppState: (patch: object) => {
      appState = { ...appState, ...patch };
    },
    setScene: (next: readonly unknown[]) => {
      scene = [...next] as ExcalidrawElement[];
    },
    draw: (...els: El[]) => {
      scene = [...scene, ...(els as unknown as ExcalidrawElement[])];
    },
  };
}

function createClock() {
  let time = 0;
  const queue = new Map<number, (t: number) => void>();
  let next = 1;
  const scheduler: AnimationScheduler = {
    now: () => time,
    requestFrame: (cb) => {
      queue.set(next, cb);
      return next++;
    },
    cancelFrame: (h) => void queue.delete(h),
    isHidden: () => false,
  };
  return {
    scheduler,
    pending: () => queue.size,
    step: (dt: number) => {
      time += dt;
      const due = [...queue.values()];
      queue.clear();
      for (const cb of due) cb(time);
    },
  };
}

function mount() {
  const fake = createHost();
  const clock = createClock();
  const controller = new BoardController(fake.host, {
    scheduler: clock.scheduler,
    animationDurationMs: 100,
  });
  controller.sync();
  return { ...fake, clock, controller, api: createBoardApi(controller) };
}
type Mounted = ReturnType<typeof mount>;

const verdict = (frameId: string, taskId: string): Verdict => ({
  taskId,
  frameId,
  status: 'wrong',
  summary: 'Перевір напрямок зсуву.',
  comments: [],
  checkedBy: 'model',
});

/** A lesson with everything a save has to carry. */
async function lesson() {
  const b = mount();
  const { api, controller: c } = b;
  const step1 = (await api.add({ element: { frame: 'Крок 1' } })).id;
  await api.add({ frameId: step1, element: { text: 'P = a - bQ', latex: true } });
  const curve = (
    await api.add({
      frameId: step1,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    })
  ).id;
  const number = (
    await api.add({
      frameId: step1,
      element: { answer: 'mt-1', check: 'number', unit: '%' },
    })
  ).id;
  b.clock.step(200);
  b.draw(
    stroke('ink-free', { x: -300, y: -300, groupIds: ['g1', 'g0'] }),
    stroke('ink-grouped', { x: -280, y: -300, groupIds: ['g1', 'g0'] }),
  );
  // A frame added after the ink goes below everything, so the order is not the document's order.
  const step2 = (await api.add({ element: { frame: 'Крок 2' } })).id;
  await api.add({ frameId: step2, element: { text: 'Поясни, чому.' } });
  const free = (await api.add({ frameId: step2, element: { answer: 'mt-2', check: 'freehand' } }))
    .id;
  const rect = c.scene().frames[free]!;
  b.draw(
    stroke('ink-old-question', { x: rect.x + 30, y: rect.y + 60, frameId: free }),
    stroke('ink-deleted', { isDeleted: true }),
  );
  await api.update({ id: free, element: { answer: 'mt-3', check: 'freehand' } });
  b.draw(
    stroke('ink-answer', { x: rect.x + 60, y: rect.y + 60, frameId: free }),
    { ...baseElement('box', 'rectangle'), boundElements: [{ id: 'label', type: 'text' }] },
    studentText('label', { containerId: 'box' }),
    {
      ...baseElement('photo', 'image'),
      fileId: PHOTO.id,
      status: 'saved',
      scale: [1, 1],
      crop: null,
    },
    { ...baseElement('my-frame', 'frame'), name: null },
  );
  b.host.addFiles([PHOTO] as never);
  // "Send to back": one stroke below the tutor layer.
  b.setScene([stroke('ink-behind', { x: -500 }), ...b.scene()]);
  c.notifyIfAnswerMarksChanged();
  c.setAnswerRawNumber(number, '12,5 %');
  c.setAnswerConfidence(number, 'unsure');
  c.setAnswerConfidence(free, 'guessing');
  c.showVerdict(verdict(number, 'mt-1'));
  c.setAnswerRawNumber(number, '1,2,3');
  c.showVerdict(verdict(free, 'mt-3'));
  b.setAppState({
    scrollX: -123.5,
    scrollY: 88.25,
    zoom: { value: 0.75 },
    viewBackgroundColor: '#f8f9fa',
  });
  return { ...b, ids: { step1, curve, number, step2, free } };
}

/** What the student sees and what later code relies on, bottom to top. */
const picture = (b: Pick<Mounted, 'scene'>) =>
  b
    .scene()
    .filter((e) => !e.isDeleted)
    .map((e) => {
      if (e.customData?.author === 'tutor') return semanticKey(e);
      const { index: _i, version: _v, versionNonce: _n, updated: _u, ...rest } = e;
      return rest;
    });

const toDisk = (b: Mounted) => b.controller.serialize().json;

async function reopened(json: string) {
  const b = mount();
  await b.controller.restore(json);
  return b;
}

async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return isBoardSaveError(e) ? e.code : `untyped: ${String(e)}`;
  }
}

describe('board save and restore', () => {
  it('restores both layers identically: order, pressure, groups, frames, files, view', async () => {
    const before = await lesson();
    const after = await reopened(toDisk(before));

    expect(picture(after)).toEqual(picture(before));
    const ink = after.scene().find((e) => e.id === 'ink-free');
    expect(ink).toMatchObject({ pressures: [0.12, 0.5512345, 0.98], groupIds: ['g1', 'g0'] });
    expect(after.scene()[0]?.id).toBe('ink-behind');
    expect(after.files()).toEqual(before.files());
    for (const key of ['scrollX', 'scrollY', 'zoom', 'viewBackgroundColor']) {
      expect(after.appState()[key]).toEqual(before.appState()[key]);
    }
    expect(after.controller.scene().frames).toEqual(before.controller.scene().frames);
    expect(after.controller.layoutWidth()).toBe(before.controller.layoutWidth());
  });

  it('restores answers, verdicts, the active frame and what belongs to the answer', async () => {
    const before = await lesson();
    const { ids } = before;
    const { controller } = await reopened(toDisk(before));
    for (const id of [ids.number, ids.free]) {
      expect(controller.answerState(id)).toEqual(before.controller.answerState(id));
      expect(controller.verdictEntry(id)).toEqual(before.controller.verdictEntry(id));
      expect(controller.countStudentAnswerMarksInFrame(id)).toBe(
        before.controller.countStudentAnswerMarksInFrame(id),
      );
    }
    expect(controller.answerState(ids.number).numberStatus).toBe('invalid');
    expect(controller.verdictEntry(ids.number)?.stale).toBe(true);
    expect(controller.verdictEntry(ids.free)?.stale).toBe(false);
    expect(controller.answerStatus()).toEqual(before.controller.answerStatus());
    const content = (c: BoardController) => c.frameContent(ids.free).elements.map((e) => e.id);
    expect(content(controller)).toEqual(content(before.controller));
    expect(content(controller)).toContain('ink-answer');
    expect(content(controller)).not.toContain('ink-old-question');
  });

  it('saving a restored board gives the same data, twice', async () => {
    const first = toDisk(await lesson());
    const second = toDisk(await reopened(first));
    const third = toDisk(await reopened(second));
    expect(JSON.parse(second)).toEqual(JSON.parse(first));
    expect(third).toBe(second);
  });

  it('keeps reading the committed version 1 save', async () => {
    const text = readFileSync(new URL('./fixtures/board-v1.json', import.meta.url), 'utf8');
    // A failure here means the format changed: bump the version, add a migration and a new file.
    expect(JSON.parse(toDisk(await lesson()))).toEqual(JSON.parse(text));
    expect(JSON.parse(toDisk(await reopened(text)))).toEqual(JSON.parse(text));
  });

  it('does not store what is rebuilt: no tutor scene elements or formula files', async () => {
    const { json, skipped } = (await lesson()).controller.serialize();
    const board = parseSavedBoard(json);
    expect(skipped).toEqual([]);
    expect(board.student.files).toEqual([PHOTO]);
    expect(board.student.elements.some((e) => e.customData?.author === 'tutor')).toBe(false);
    expect(board.student.elements.some((e) => e.id === 'ink-deleted')).toBe(false);
    expect(json).not.toContain('svg');
  });

  it('shows curves at their final position without playing, and can replay them', async () => {
    const before = await lesson();
    const after = await reopened(toDisk(before));
    expect(after.clock.pending()).toBe(0);
    expect(after.controller.curveShift(before.ids.curve)).toBe(20);
    await after.api.add({ element: { frame: 'Крок 3' } });
    expect(after.clock.pending()).toBe(0);
    expect(after.api.replay(before.ids.curve)).toBe(true);
    expect(after.clock.pending()).toBe(1);
  });

  it('a save made in the middle of an animation opens with the curve at the end', async () => {
    const b = mount();
    const frameId = (await b.api.add({ element: { frame: 'F' } })).id;
    const { id } = await b.api.add({
      frameId,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    b.clock.step(40);
    const after = await reopened(toDisk(b));
    expect(b.controller.curveShift(id)).toBeLessThan(20);
    b.clock.step(100);
    expect(picture(after)).toEqual(picture(b));
  });

  it('stays guarded, out of the undo history, and does not scroll', async () => {
    const after = await reopened(toDisk(await lesson()));
    expect(after.clearHistory).toHaveBeenCalledTimes(1);
    expect(after.captures).not.toContain('IMMEDIATELY');
    const good = picture(after);
    expect(after.scene().filter((e) => e.customData?.author === 'tutor' && !e.locked)).toEqual([]);
    after.setScene(
      after
        .scene()
        .map((e) =>
          e.customData?.author === 'tutor' ? { ...e, isDeleted: true, locked: false } : e,
        ),
    );
    expect(after.controller.guard().length).toBeGreaterThan(0);
    expect(picture(after)).toEqual(good);
    expect(after.controller.hasPendingScroll()).toBe(false);
    after.controller.syncInsets();
    expect(after.appState().scrollX).toBe(-123.5);
  });

  it('continues with the same ids: update, new elements, never a reused one', async () => {
    const before = await lesson();
    const { api, controller } = await reopened(toDisk(before));
    await api.update({ id: before.ids.step1, element: { frame: 'Крок 1, ще раз' } });
    const next = (await api.add({ element: { frame: 'Крок 3' } })).id;
    const same = (await before.api.add({ element: { frame: 'Крок 3' } })).id;
    expect(next).toBe(same);
    expect(controller.verdict(before.ids.free)).not.toBeNull();
    expect(controller.scene().frames[before.ids.step2]).toEqual(
      before.controller.scene().frames[before.ids.step2],
    );
  });

  it('a check still running when the board was saved can be sent again', async () => {
    const before = await lesson();
    const { ids, controller: c } = before;
    c.submitCheck(ids.free, () => new Promise(() => {}));
    expect(c.canSubmitAnswer(ids.free)).toBe(false);
    const after = await reopened(toDisk(before));
    expect(after.controller.canSubmitAnswer(ids.free)).toBe(true);
    const onCheck = vi.fn();
    expect(after.controller.submitCheck(undefined, onCheck)).toBe(true);
    expect(onCheck).toHaveBeenCalledWith(expect.objectContaining({ frameId: ids.free }));
    after.controller.dispose();
  });

  it('replaces whatever the board had before and does not touch the caller’s object', async () => {
    const save = JSON.parse(toDisk(await lesson())) as SavedBoard;
    const copy = structuredClone(save);
    const other = await lesson();
    other.draw(stroke('ink-of-another-lesson'));
    await other.controller.restore(save);
    expect(JSON.parse(toDisk(other))).toEqual(copy);
    (other.scene()[0] as unknown as { points: number[][] }).points[0]![0] = 999;
    expect(save).toEqual(copy);
  });
});

describe('unusable saves', () => {
  const broken = async (change: (save: SavedBoard) => void) => {
    const save = JSON.parse(toDisk(await lesson())) as SavedBoard;
    change(save);
    return save;
  };
  type Json = Record<string, unknown>;

  it.each<[string, string, (save: SavedBoard) => void]>([
    ['a newer version', 'unsupported_version', (s) => ((s as unknown as Json).version = 2)],
    ['another format', 'corrupt', (s) => ((s as unknown as Json).format = 'excalidraw')],
    ['a missing layer', 'corrupt', (s) => delete (s as unknown as Json).student],
    [
      'a point that is not a number',
      'corrupt',
      (s) => ((s.student.elements[0] as Json).points = [[0, null]]),
    ],
    ['a stroke without groups', 'corrupt', (s) => delete (s.student.elements[0] as Json).groupIds],
    [
      'ink that claims the tutor',
      'corrupt',
      (s) => (s.student.elements[0]!.customData = { author: 'tutor' }),
    ],
    ['ink with a tutor id', 'corrupt', (s) => (s.student.elements[0]!.id = 't1')],
    [
      'ink with an id missing from the order',
      'corrupt',
      (s) => ((s.student.elements[0]!.id = 't1-new'), s.order.pop()),
    ],
    ['duplicate ink', 'corrupt', (s) => (s.student.elements[1]!.id = s.student.elements[0]!.id)],
    ['a verdict of another task', 'corrupt', (s) => (s.verdicts[0]!.verdict.taskId = 'mt-9')],
    ['an answer of a removed frame', 'corrupt', (s) => (s.answers[0]!.frameId = 't99')],
    ['an orphan tutor element', 'corrupt', (s) => (s.tutor.elements[1]!.parentId = 't99')],
    [
      'a remote image',
      'corrupt',
      (s) => (s.student.files[0]!.dataURL = 'https://example.com/a.png'),
    ],
    [
      'an unknown curve',
      'unsupported_content',
      (s) =>
        (s.tutor.elements.find((e) => 'curve' in e.primitive)!.primitive = { curve: 'not-yet' }),
    ],
    [
      'a primitive of a later board',
      'unsupported_content',
      (s) => (s.tutor.elements[1]!.primitive = { slide: 'l5.pdf', page: 2 }),
    ],
  ])('%s → %s, and the board stays as it was', async (_name, code, change) => {
    const b = await lesson();
    const before = toDisk(b);
    expect(await rejection(b.controller.restore(await broken(change)))).toBe(code);
    expect(toDisk(b)).toBe(before);
  });

  it.each(['', '{"format":"tutor-board","version":1,"tut', 'null', '[]', '{}'])(
    'text %j is corrupt',
    async (text) => {
      expect(await rejection(mount().controller.restore(text))).toBe('corrupt');
    },
  );

  it('one unreadable student element is left out instead of spoiling the whole save', async () => {
    const b = await lesson();
    b.draw(
      stroke('nan', { points: [[0, NaN]] }),
      { ...baseElement('embed', 'embeddable') },
      stroke('fine'),
    );
    const { json, skipped } = b.controller.serialize();
    expect(skipped).toEqual(['nan', 'embed']);
    const restored = parseSavedBoard(json);
    expect(restored.student.elements.at(-1)?.id).toBe('fine');
  });
});

describe('repeated saves', () => {
  it('unchanged ink is not written again, edited ink always is', async () => {
    const b = await lesson();
    b.controller.serialize();
    const stringify = vi.spyOn(JSON, 'stringify');
    await b.api.add({ element: { frame: 'Крок 3' } });
    stringify.mockClear();
    const { json } = b.controller.serialize();
    const ink = stringify.mock.calls.filter(([v]) => (v as El | null)?.type === 'freedraw');
    stringify.mockRestore();
    expect(ink).toEqual([]);
    expect(picture(await reopened(json))).toEqual(picture(b));

    // As Excalidraw does it: the same object, new values, a higher version.
    const edited = b.scene().find((e) => e.id === 'ink-answer') as unknown as El;
    Object.assign(edited, {
      points: [
        [0, 0],
        [9, 9],
      ],
      pressures: [0.3, 0.4],
      version: 99,
    });
    expect(picture(await reopened(toDisk(b)))).toEqual(picture(b));
  });
});

describe('restore while Excalidraw is starting', () => {
  it('waits for the scene reset, refuses commands and saves meanwhile', async () => {
    const json = toDisk(await lesson());
    const b = mount();
    b.setAppState({ isLoading: true });
    let done = false;
    const restoring = b.controller.restore(json).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    expect(b.controller.flushPendingRestore()).toBe(false);
    expect(() => b.controller.serialize()).toThrow(expect.objectContaining({ code: 'not_ready' }));
    expect(b.controller.hasUnsavedChanges()).toBe(false);
    await expect(b.api.add({ element: { frame: 'F' } })).rejects.toMatchObject({
      code: 'not_ready',
    });
    expect(await rejection(b.controller.restore(json))).toBe('not_ready');

    b.setScene([]);
    b.setAppState({ isLoading: false, scrollX: 0, scrollY: 0 });
    expect(b.controller.flushPendingRestore()).toBe(true);
    await restoring;
    expect(JSON.parse(toDisk(b))).toEqual(JSON.parse(json));
  });

  it('is rejected if the board is disposed first', async () => {
    const b = mount();
    b.setAppState({ isLoading: true });
    const restoring = rejection(b.controller.restore(toDisk(await lesson())));
    b.controller.dispose();
    expect(await restoring).toBe('not_ready');
  });
});

describe('unsaved changes', () => {
  it('an untouched and a freshly restored board have none', async () => {
    const b = mount();
    b.controller.trackChanges();
    expect(b.controller.hasUnsavedChanges()).toBe(false);
    const before = await lesson();
    expect(before.controller.hasUnsavedChanges()).toBe(true);
    const listener = vi.fn();
    b.controller.subscribeChanges(() => {
      listener(b.controller.hasUnsavedChanges());
    });
    await b.controller.restore(toDisk(before));
    expect(listener.mock.calls as unknown[][]).toEqual([[false]]);
    expect(b.controller.hasUnsavedChanges()).toBe(false);
  });

  it.each<[string, (b: Awaited<ReturnType<typeof lesson>>) => unknown]>([
    ['a stroke', (b) => b.draw(stroke('new'))],
    ['an erasure', (b) => b.setScene(b.scene().filter((e) => e.id !== 'ink-free'))],
    ['a change of order', (b) => b.setScene([...b.scene().slice(1), b.scene()[0]])],
    ['a tutor element', (b) => b.api.add({ element: { frame: 'F' } })],
    ['a tutor update', (b) => b.api.update({ id: b.ids.step1, element: { frame: 'F' } })],
    ['confidence', (b) => b.controller.setAnswerConfidence(b.ids.free, 'confident')],
    ['typing', (b) => b.controller.setAnswerRawNumber(b.ids.number, '7')],
    ['a cleared verdict', (b) => b.controller.clearVerdict(b.ids.free)],
    ['scrolling', (b) => b.setAppState({ scrollY: 5 })],
    ['the background', (b) => b.controller.setCanvasBackground('#000000')],
  ])('%s is one', async (_name, change) => {
    const b = await lesson();
    b.controller.markSaved(b.controller.serialize().revision);
    expect(b.controller.hasUnsavedChanges()).toBe(false);
    await change(b);
    expect(b.controller.hasUnsavedChanges()).toBe(true);
  });

  it('a change made while the file was being written stays unsaved', async () => {
    const b = await lesson();
    const { revision } = b.controller.serialize();
    b.draw(stroke('during-write'));
    b.controller.trackChanges();
    b.controller.markSaved(revision);
    expect(b.controller.hasUnsavedChanges()).toBe(true);
    b.controller.markSaved(b.controller.serialize().revision);
    expect(b.controller.hasUnsavedChanges()).toBe(false);
  });

  it('a replayed animation is not a change', async () => {
    const b = await lesson();
    b.controller.markSaved(b.controller.serialize().revision);
    b.api.replay(b.ids.curve);
    b.clock.step(40);
    expect(b.controller.hasUnsavedChanges()).toBe(false);
    b.clock.step(100);
    expect(b.controller.hasUnsavedChanges()).toBe(false);
  });
});
