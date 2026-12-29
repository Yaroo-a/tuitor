// Save → restore on a second controller, as an application restart does it (BOARD-12). Excalidraw
// is faked here; the self-test repeats the round trip on the real one across a page reload.
import { readFileSync } from 'node:fs';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { BoardElement, Verdict } from '@tutor/contracts';
import { LessonBoardLoadResponse, LessonBoardSaveRequest } from '@tutor/contracts';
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
import { MermaidPictures } from '../mermaid';
import { mermaidError } from '../mermaid/source';
import { buildTutorScene } from '../tutor/scene';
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

function mount(mermaid?: MermaidPictures) {
  const fake = createHost();
  const clock = createClock();
  const controller = new BoardController(fake.host, {
    scheduler: clock.scheduler,
    animationDurationMs: 100,
    mermaid,
  });
  controller.sync();
  return { ...fake, clock, controller, api: createBoardApi(controller) };
}
type Mounted = ReturnType<typeof mount>;

const failing = () => {
  throw new Error('Excalidraw failed');
};

const verdict = (frameId: string, taskId: string): Verdict => ({
  taskId,
  frameId,
  status: 'wrong',
  summary: 'Перевір напрямок зсуву.',
  comments: [],
  checkedBy: 'model',
});

/** A lesson with everything a save has to carry. */
async function lesson(mermaid?: MermaidPictures) {
  const b = mount(mermaid);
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
  it('restores a diagram of blocks identically, also in a window of another width', async () => {
    const before = mount();
    const f = (await before.api.add({ element: { frame: 'Схема' } })).id;
    await before.api.add({
      frameId: f,
      element: {
        diagram: 'blocks',
        blocks: [
          { id: 'income', label: 'Дохід' },
          { id: 'demand', label: 'Попит' },
          { id: 'price', label: 'Ціна' },
        ],
        arrows: [
          { from: 'income', to: 'demand', label: 'збільшує' },
          { from: 'demand', to: 'price' },
          { from: 'price', to: 'income' },
        ],
      },
    });
    before.draw(stroke('ink'));
    const after = mount();
    after.setAppState({ width: 700 });
    await after.controller.restore(toDisk(before));
    expect(picture(after)).toEqual(picture(before));
    expect(picture(after).length).toBeGreaterThan(10);
  });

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
    // Rough.js draws from the seed: the same one is the same picture.
    const seeds = (b: Mounted) => b.controller.tutorElements().map((e) => [e.id, e.seed]);
    expect(seeds(after)).toEqual(seeds(before));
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

  /** Boards from before version 4 have Ukrainian names on their curves (BOARD-30). */
  const asVersion4 = (old: { tutor: object }) => ({
    ...old,
    version: 4,
    tutor: { ...old.tutor, language: 'uk' },
  });

  it('reads a version 1 save: everything stays where it was, no room is added', async () => {
    const text = readFileSync(new URL('./fixtures/board-v1.json', import.meta.url), 'utf8');
    const old = JSON.parse(text) as { tutor: { elements: BoardElement[]; layoutWidth: number } };
    const board = await reopened(text);
    expect(JSON.parse(toDisk(board))).toEqual(asVersion4(old));
    const { frames } = board.controller.scene();
    const asDrawn = buildTutorScene(old.tutor.elements, { viewportWidth: old.tutor.layoutWidth });
    expect(frames).toEqual(asDrawn.frames);
    // The next step does get its room, the old ones still do not move.
    await board.api.add({ element: { frame: 'Крок 3' } });
    expect(board.controller.scene().frames).toMatchObject(frames);
  });

  it('reads a version 2 save: the room for the verdicts and every place stay', async () => {
    const text = readFileSync(new URL('./fixtures/board-v2.json', import.meta.url), 'utf8');
    const old = JSON.parse(text) as { tutor: { spaceBelow?: object } };
    expect(old.tutor.spaceBelow).toBeDefined();
    const board = await reopened(text);
    expect(JSON.parse(toDisk(board))).toEqual(asVersion4(old));
    expect(board.controller.scene().frames).toEqual((await lesson()).controller.scene().frames);
  });

  it.each([3, 4])('keeps reading the committed version %i save', async (version) => {
    const pictures = () =>
      new MermaidPictures(() => Promise.resolve({ svg: '<svg/>', width: 300, height: 180 }));
    const b = await lesson(pictures());
    const { id: frameId } = await b.api.add({ element: { frame: 'Схема' } });
    const src = 'flowchart TD\n  A[Ціна зросла] --> B[Попит менший]';
    await b.api.add({ frameId, element: { diagram: 'mermaid', src } });
    const file = new URL(`./fixtures/board-v${version}.json`, import.meta.url);
    const text = readFileSync(file, 'utf8');
    const committed = JSON.parse(text) as { tutor: object };
    const now = version === 4 ? committed : asVersion4(committed);
    // A failure here means the format changed: bump the version, add a migration and a new file.
    expect(JSON.parse(toDisk(b))).toEqual(now);
    const c = mount(pictures());
    await c.controller.restore(text);
    expect(JSON.parse(toDisk(c))).toEqual(now);
  });

  it.each([1, 2, 3, 4])(
    'a version %i save passes the IPC of the app as it is, and reopens as version 4',
    async (version) => {
      const text = readFileSync(
        new URL(`./fixtures/board-v${version}.json`, import.meta.url),
        'utf8',
      );
      const save = { lessonId: 'lesson-1', json: text, skippedCount: 0 };
      expect(LessonBoardSaveRequest.parse(save).json).toBe(text);
      const answer = { state: 'loaded', json: text, hasPrevious: false };
      const loaded = LessonBoardLoadResponse.parse(answer);
      if (loaded.state !== 'loaded') throw new Error(loaded.state);
      expect(loaded.json).toBe(text);

      const pictures = new MermaidPictures(() =>
        Promise.resolve({ svg: '<svg/>', width: 300, height: 180 }),
      );
      const board = mount(pictures);
      await board.controller.restore(loaded.json);
      const again = toDisk(board);
      expect(JSON.parse(again)).toMatchObject({ version: 4, tutor: { language: 'uk' } });
      expect(LessonBoardSaveRequest.safeParse({ ...save, json: again }).success).toBe(true);
    },
  );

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
    const save = parseSavedBoard(toDisk(before));
    // Submitted, but the verdict will never come: not "sent" in the file.
    expect(save.answers.find((a) => a.frameId === ids.free)?.sent).toBe(false);
    const after = await reopened(toDisk(before));
    expect(after.controller.canSubmitAnswer(ids.free)).toBe(true);
    const onCheck = vi.fn();
    expect(after.controller.submitCheck(undefined, onCheck)).toBe(true);
    expect(onCheck).toHaveBeenCalledWith(expect.objectContaining({ frameId: ids.free }));
    after.controller.dispose();
  });

  it('a submitted answer stays submitted', async () => {
    const before = await lesson();
    const { ids, controller: c } = before;
    c.submitCheck(ids.free, () => Promise.resolve());
    await vi.waitFor(() => {
      const save = parseSavedBoard(toDisk(before));
      expect(save.answers.find((a) => a.frameId === ids.free)?.sent).toBe(true);
    });
    const after = await reopened(toDisk(before));
    expect(after.controller.answerStatus(ids.free)).toEqual(c.answerStatus(ids.free));
    c.dispose();
  });

  it('forgets erased ink of an earlier question', async () => {
    const b = await lesson();
    const excluded = () =>
      parseSavedBoard(toDisk(b)).answers.find((a) => a.frameId === b.ids.free)?.excluded;
    expect(excluded()).toEqual(['ink-old-question']);
    b.setScene(b.scene().map((e) => (e.id === 'ink-old-question' ? { ...e, isDeleted: true } : e)));
    expect(excluded()).toBeUndefined();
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
    ['a newer version', 'unsupported_version', (s) => ((s as unknown as Json).version = 5)],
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
      'ink with the id of the next tutor element',
      'corrupt',
      (s) => (s.student.elements[0]!.id = `t${s.tutor.seq + 1}`),
    ],
    [
      'ink with the id of a part of a tutor element',
      'corrupt',
      (s) => (s.student.elements[0]!.id = `t${s.tutor.seq + 1}::title`),
    ],
    ['ink missing from the order', 'corrupt', (s) => s.order.pop()],
    [
      'deleted ink',
      'corrupt',
      (s) => ((s.student.elements[0] as unknown as Json).isDeleted = true),
    ],
    ['an id counter that cannot grow', 'corrupt', (s) => (s.tutor.seq = Number.MAX_SAFE_INTEGER)],
    ['an id counter behind the ids', 'corrupt', (s) => (s.tutor.seq = 1)],
    ['a tutor element with a foreign id', 'corrupt', (s) => (s.tutor.elements.at(-1)!.id = 'mine')],
    ['ink beyond any board', 'corrupt', (s) => (s.student.elements[0]!.x = 1e308)],
    [
      'a point beyond any board',
      'corrupt',
      (s) => ((s.student.elements[0] as Json).points = [[0, 1e308]]),
    ],
    ['a zoom that shows nothing', 'corrupt', (s) => (s.view.zoom = 1e-300)],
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

  it('refuses more ink than any lesson has', async () => {
    const save = await broken((s) => {
      s.student.elements = Array(100_001).fill(s.student.elements[0]) as never;
    });
    expect(() => parseSavedBoard(save)).toThrow(/student\.elements: Too big/);
  });

  it('refuses text larger than any lesson without parsing it', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const code = await rejection(mount().controller.restore(' '.repeat(128 * 1024 * 1024 + 1)));
    expect(code).toBe('too_large');
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it('a view Excalidraw got wrong does not make the save unreadable', async () => {
    const b = await lesson();
    b.setAppState({ scrollX: NaN, scrollY: 1e12 });
    expect(parseSavedBoard(toDisk(b)).view).toMatchObject({ scrollX: 0, scrollY: 1e9 });
  });

  it.each<[string, (b: Mounted) => void]>([
    ['files', (b) => (b.host.addFiles = failing)],
    [
      'the scene, half written',
      (b) => {
        const write = b.host.updateScene;
        b.host.updateScene = (data) => {
          b.host.updateScene = write;
          write(data);
          failing();
        };
      },
    ],
    ['the history', (b) => b.clearHistory.mockImplementationOnce(failing)],
  ])('Excalidraw failing on %s leaves the previous board', async (_name, breakHost) => {
    const save = toDisk(await lesson());
    const b = mount();
    await b.api.add({ element: { frame: 'Попередній урок' } });
    b.draw(stroke('previous'));
    b.setAppState({ scrollX: 17 });
    const before = toDisk(b);
    const addFiles = b.host.addFiles;
    breakHost(b);
    expect(await rejection(b.controller.restore(save))).toBe('unsupported_content');
    b.host.addFiles = addFiles;
    expect(toDisk(b)).toBe(before);
    expect(b.controller.hasUnsavedChanges()).toBe(true);
    // Still a working board, not a stuck one.
    await b.api.add({ element: { frame: 'Далі' } });
    await b.controller.restore(save);
    expect(JSON.parse(toDisk(b))).toEqual(JSON.parse(save));
  });

  it('Mermaid pictures are drawn again before the board is replaced', async () => {
    const drawing = () => Promise.resolve({ svg: '<svg/>', width: 100, height: 50 });
    const element = { diagram: 'mermaid' as const, src: 'pie\n"а": 1' };
    const a = mount(new MermaidPictures(drawing));
    const f = await a.api.add({ element: { frame: 'Схема' } });
    const { id } = await a.api.add({ frameId: f.id, element });
    const save = toDisk(a);
    // Only the text is saved.
    expect(save).not.toContain('<svg');

    let release = () => {};
    const b = mount(
      new MermaidPictures(async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return drawing();
      }),
    );
    await b.api.add({ element: { frame: 'Попередній урок' } });
    const restored = b.controller.restore(save);
    await expect(b.api.add({ element: { frame: 'Зарано' } })).rejects.toMatchObject({
      code: 'not_ready',
    });
    expect(() => b.controller.serialize()).toThrow();
    release();
    await restored;
    expect(JSON.parse(toDisk(b))).toEqual(JSON.parse(save));
    expect(b.controller.tutorElements().some((e) => e.id === id)).toBe(true);
  });

  describe('a saved diagram that does not draw any more', () => {
    const src = 'pie\n"а": 1';
    const drawing = () => Promise.resolve({ svg: '<svg/>', width: 300, height: 700 });
    const failing = () =>
      new MermaidPictures(() => Promise.reject(mermaidError('relative_date', 'no.')));
    async function saved() {
      const b = mount(new MermaidPictures(drawing));
      const f = await b.api.add({ element: { frame: 'Схема' } });
      const diagram = await b.api.add({ frameId: f.id, element: { diagram: 'mermaid', src } });
      const next = await b.api.add({ element: { frame: 'Далі' } });
      const answer = await b.api.add({
        frameId: next.id,
        element: { answer: 'mt-1', check: 'freehand' },
      });
      const rect = b.controller.scene().frames[answer.id]!;
      b.draw(stroke('ink', { x: rect.x + 20, y: rect.y + 80, frameId: answer.id }));
      return { b, save: toDisk(b), id: diagram.id, answer: answer.id };
    }

    it('becomes a note; ink, frames and the text of the diagram stay', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { b, save, id, answer } = await saved();
      const c = mount(failing());
      await c.controller.restore(save);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).not.toContain(src);
      warn.mockRestore();

      expect(c.scene().find((e) => e.id === id)).toMatchObject({ type: 'text' });
      expect(c.controller.scene().frames).toEqual(b.controller.scene().frames);
      expect(c.controller.countStudentAnswerMarksInFrame(answer)).toBe(1);
      // Neither this save nor one after the lesson went on loses the diagram.
      expect(JSON.parse(toDisk(c))).toEqual(JSON.parse(save));
      await c.api.add({ element: { frame: 'Ще крок' } });
      const later = toDisk(c);
      const d = mount(new MermaidPictures(drawing));
      await d.controller.restore(later);
      expect(d.scene().find((e) => e.id === id)).toMatchObject({ type: 'image' });
      expect(d.controller.scene().frames).toMatchObject(b.controller.scene().frames);
    });
  });

  it('a stroke still being drawn on the board that is replaced does not get into the restored one', async () => {
    const json = toDisk(await lesson());
    const b = mount();
    const drawn = stroke('drawn');
    b.draw(drawn);
    b.setAppState({ newElement: drawn });
    b.controller.setPointerDown(true);
    await b.controller.restore(json);
    b.setAppState({ newElement: null });
    b.controller.setPointerDown(false);
    expect(JSON.parse(toDisk(b))).toEqual(JSON.parse(json));
  });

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

  it('is finished only when the restored view is there', async () => {
    const json = toDisk(await lesson());
    const b = mount();
    // React applies `appState` after `updateScene` has returned.
    const write = b.host.updateScene;
    let late: object = {};
    b.host.updateScene = ({ appState, ...data }) => {
      late = { ...late, ...appState };
      write(data);
    };
    let done = false;
    const restoring = b.controller.restore(json).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    expect(() => b.controller.serialize()).toThrow(expect.objectContaining({ code: 'not_ready' }));
    expect(b.controller.hasUnsavedChanges()).toBe(false);
    // An earlier render without it, then the one with it, in which the student already scrolls.
    expect(b.controller.flushPendingRestore()).toBe(false);
    b.setAppState({ ...late, scrollX: 1 });
    expect(b.controller.flushPendingRestore()).toBe(false);
    await restoring;
    expect(parseSavedBoard(toDisk(b)).view).toMatchObject({ scrollX: 1, zoom: 0.75 });
  });

  it('nothing is saved from an Excalidraw that has not started', () => {
    const b = mount();
    b.setAppState({ isLoading: true });
    expect(() => b.controller.serialize()).toThrow(expect.objectContaining({ code: 'not_ready' }));
    expect(b.controller.hasUnsavedChanges()).toBe(false);
  });

  it('is rejected if the board is disposed first', async () => {
    const b = mount();
    b.setAppState({ isLoading: true });
    const restoring = rejection(b.controller.restore(toDisk(await lesson())));
    b.controller.dispose();
    expect(await restoring).toBe('not_ready');
  });
});

describe('a board React takes away and gives back', () => {
  /** What an unmounted Excalidraw answers with, and the end of its next start. */
  const wipe = (b: Mounted) => b.setScene([]);
  const start = (b: Mounted) => {
    b.setAppState({ isLoading: false, scrollX: 0, scrollY: 0, zoom: { value: 1 } });
    b.setScene([]);
  };

  it('a board removed while its diagrams are drawn is not restored later', async () => {
    const drawing = () => Promise.resolve({ svg: '<svg/>', width: 300, height: 700 });
    const source = mount(new MermaidPictures(drawing));
    const f = await source.api.add({ element: { frame: 'Схема' } });
    const element = { diagram: 'mermaid' as const, src: 'pie\n"а": 1' };
    await source.api.add({ frameId: f.id, element });
    const save = toDisk(source);
    let release: (() => void) | undefined;
    const c = mount(
      new MermaidPictures(async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return drawing();
      }),
    );
    await c.api.add({ element: { frame: 'Мій урок' } });
    c.draw(stroke('mine'));
    const before = toDisk(c);
    const result = rejection(c.controller.restore(save));
    await vi.waitFor(() => expect(release).toBeDefined());
    c.controller.detach();
    expect(await result).toBe('not_ready');
    // The drawing ends when Excalidraw has started again but has not got its scene back yet.
    wipe(c);
    c.controller.attach();
    start(c);
    release!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    while (c.controller.flushPendingRestore());
    expect(toDisk(c)).toBe(before);
  });

  it('a remount at once does not give up the waiting restore', async () => {
    const json = toDisk(await lesson());
    const b = mount();
    b.setAppState({ isLoading: true });
    const restoring = rejection(b.controller.restore(json));
    b.controller.detach();
    wipe(b);
    b.controller.attach();
    await Promise.resolve();
    start(b);
    expect(b.controller.flushPendingRestore()).toBe(true);
    expect(await restoring).toBe('ok');
    expect(JSON.parse(toDisk(b))).toEqual(JSON.parse(json));
  });

  it('waits for the new start even before Excalidraw reports it, however often', async () => {
    const b = await lesson();
    const json = toDisk(b);
    for (let i = 0; i < 2; i++) {
      b.controller.detach();
      wipe(b);
      b.controller.attach();
      // `isLoading` is still false here, but the scene is about to be replaced.
      expect(b.controller.flushPendingRestore()).toBe(true);
      expect(b.scene()).toEqual([]);
      expect(() => b.controller.serialize()).toThrow(
        expect.objectContaining({ code: 'not_ready' }),
      );
      await expect(b.api.add({ element: { frame: 'F' } })).rejects.toMatchObject({
        code: 'not_ready',
      });
    }
    // Taken away once more when Excalidraw is ready but the ink is not back yet.
    start(b);
    b.controller.detach();
    wipe(b);
    b.controller.attach();
    start(b);
    const write = b.host.updateScene;
    let late: object = {};
    b.host.updateScene = ({ appState, ...data }) => {
      late = { ...late, ...appState };
      write(data);
    };
    expect(b.controller.flushPendingRestore()).toBe(true);
    // The ink is back, the view not yet.
    expect(() => b.controller.serialize()).toThrow(expect.objectContaining({ code: 'not_ready' }));
    b.setAppState(late);
    const [back, saved] = [parseSavedBoard(toDisk(b)), parseSavedBoard(json)];
    // The refused commands have used up two ids, nothing else.
    expect(back).toEqual({ ...saved, tutor: { ...saved.tutor, seq: saved.tutor.seq + 2 } });
  });

  it('an effect that only runs again changes nothing', async () => {
    const b = await lesson();
    const json = toDisk(b);
    b.controller.detach();
    b.controller.attach();
    expect(toDisk(b)).toBe(json);
  });

  it('a verdict that comes while it is away asks for a save only afterwards', async () => {
    const b = await lesson();
    b.controller.markSaved(b.controller.serialize().revision);
    const asked = vi.fn();
    b.controller.subscribeChanges(asked);
    b.controller.detach();
    b.controller.clearVerdict(b.ids.free);
    expect(asked).not.toHaveBeenCalled();
    b.controller.attach();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(b.controller.hasUnsavedChanges()).toBe(true);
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
