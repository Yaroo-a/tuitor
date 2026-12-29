// @vitest-environment jsdom
// Real <Board> and real React, with an Excalidraw that has the lifecycle of 0.18.1: an
// asynchronous start that replaces the scene, and an unmount that leaves an empty one behind
// (BOARD-12). The self-test repeats the unmount on the real Excalidraw.
import type { Verdict } from '@tutor/contracts';
import { Activity, act, StrictMode, useEffect, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type El = Record<string, unknown> & { id: string };

/** What the fake Excalidraw waits for before it replaces its scene. */
const start = vi.hoisted(() => ({ gate: Promise.resolve() }));

vi.mock('@excalidraw/excalidraw/index.css', () => ({}));
vi.mock('./board.css', () => ({}));
vi.mock('./asset-path', () => ({}));
vi.mock('@excalidraw/excalidraw', async () => {
  const { Component } = await import('react');
  interface Props {
    excalidrawAPI: (api: unknown) => void;
    onChange: (elements: unknown, appState: unknown, files: unknown) => void;
  }
  let nonce = 100;
  const initial = () => ({
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    viewBackgroundColor: '#ffffff',
    activeTool: { type: 'freedraw' },
    currentItemStrokeWidth: 0.5,
    selectedElementIds: {},
    selectedGroupIds: {},
    width: 1280,
    height: 800,
    isLoading: true,
  });
  class Excalidraw extends Component<Props, ReturnType<typeof initial>> {
    override state = initial();
    elements: unknown[] = [];
    files: Record<string, unknown> = {};
    unmounted = false;
    constructor(props: Props) {
      super(props);
      props.excalidrawAPI({
        getAppState: () => this.state,
        getFiles: () => this.files,
        getSceneElements: () => (this.elements as El[]).filter((e) => !e.isDeleted),
        getSceneElementsIncludingDeleted: () => this.elements,
        addFiles: (list: El[]) => {
          for (const f of list) this.files[f.id] = f;
        },
        updateScene: (data: { elements?: unknown[]; appState?: object }) => {
          if (data.appState) this.setState(data.appState);
          if (data.elements) this.replace(data.elements);
        },
        history: { clear: () => {} },
      });
    }
    replace(elements: unknown[]) {
      // `syncInvalidIndices`: an element without an index gets one, and a new version.
      for (const e of elements as El[]) {
        if (e.index !== null) continue;
        Object.assign(e, { index: 'a1', version: Number(e.version) + 1, versionNonce: nonce++ });
      }
      this.elements = elements;
      this.setState({});
    }
    override componentDidMount() {
      this.unmounted = false;
      if (!this.state.isLoading) this.setState({ isLoading: true });
      void start.gate.then(() => {
        if (this.unmounted) return;
        this.replace([]);
        this.setState({ ...initial(), isLoading: false });
      });
    }
    override componentDidUpdate() {
      if (!this.state.isLoading) this.props.onChange(this.elements, this.state, this.files);
    }
    override componentWillUnmount() {
      this.elements = [];
      this.files = {};
      this.unmounted = true;
    }
    override render() {
      return null;
    }
  }
  const Item = () => null;
  const MainMenu = Object.assign(Item, {
    DefaultItems: new Proxy({}, { get: () => Item }),
    Item,
    Separator: Item,
  });
  return {
    Excalidraw,
    MainMenu,
    CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
    convertToExcalidrawElements: (skeletons: El[]) =>
      skeletons.map(({ children: _, ...s }) => ({ ...ink(s.id), ...s })),
    newElementWith: (el: El, updates: object) => ({ ...el, ...updates }),
    exportToBlob: vi.fn(),
  };
});
vi.mock('./pen/addon', () => ({ installPenAddon: () => ({ dispose: () => {} }) }));

import { Board, type BoardHandle } from './Board';
import { isBoardSaveError, parseSavedBoard } from './persistence';
import { DEFAULT_VERDICT_LABELS, VerdictFrameView } from './verdict';

function ink(id: string): El {
  return {
    id,
    type: 'freedraw',
    x: 5,
    y: 5,
    width: 9,
    height: 9,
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
    updated: 1,
    index: 'a1',
    isDeleted: false,
    locked: false,
    groupIds: [],
    frameId: null,
    boundElements: null,
    link: null,
    points: [
      [0, 0],
      [9, 9],
    ],
    pressures: [0.2, 0.9],
    simulatePressure: false,
  };
}

/** Run it and let React and the start of Excalidraw finish. */
const update = (run: () => void) =>
  act(() => {
    run();
    return Promise.resolve();
  });

const draw = (h: BoardHandle, id: string) =>
  update(() => {
    const elements = [...h.excalidraw.getSceneElementsIncludingDeleted(), ink(id)];
    h.excalidraw.updateScene({ elements: elements as never });
  });
const strokesOf = (json: string) => parseSavedBoard(json).student.elements.map((e) => e.id);
const parsed = (json: string) => JSON.parse(json) as unknown;
const outcome = (run: () => unknown): string => {
  try {
    run();
    return 'ok';
  } catch (e) {
    return isBoardSaveError(e) ? e.code : String(e);
  }
};
const settled = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (isBoardSaveError(e) ? e.code : String(e)),
  );

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // Excalidraw hands its API over from its constructor, i.e. while React renders.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await update(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(wrap: (board: React.ReactNode) => React.ReactNode = (b) => b) {
  const ready: BoardHandle[] = [];
  const board = <Board langCode="uk-UA" onReady={(h) => ready.push(h)} />;
  await update(() => root.render(wrap(board)));
  return { board, ready, handle: ready.at(-1)! };
}

/** A saved lesson with one stroke. */
async function aSave() {
  const { handle } = await open();
  await act(() => handle.api.add({ element: { frame: 'Крок 1' } }));
  await draw(handle, 'stroke');
  await update(() => handle.excalidraw.updateScene({ appState: { scrollX: 40 } as never }));
  const { json, revision } = handle.serialize();
  handle.markSaved(revision);
  return { handle, json };
}

describe('the languages of <Board>', () => {
  const texts = (h: BoardHandle) =>
    h.excalidraw
      .getSceneElements()
      .flatMap((e) => (e.type === 'text' ? [e.text] : e.type === 'frame' ? [e.name] : []));
  type Props = Partial<React.ComponentProps<typeof Board>>;
  let handle: BoardHandle | undefined;
  const show = (props: Props) =>
    update(() => root.render(<Board langCode="uk-UA" onReady={(h) => (handle = h)} {...props} />));
  const addCurve = async (curve: string) => {
    await act(async () => {
      const { id: frameId } = await handle!.api.add({ element: { frame: 'F' } });
      await handle!.api.add({ frameId, element: { curve } });
    });
  };

  it('answer frames are renamed as soon as the interface language changes (BOARD-19)', async () => {
    await show({ labels: { answerFrameAria: 'Твоя відповідь' } });
    await act(async () => {
      const { id: frameId } = await handle!.api.add({ element: { frame: 'F' } });
      await handle!.api.add({ frameId, element: { answer: 'mt-1', check: 'freehand' } });
    });
    expect(texts(handle!)).toContain('Твоя відповідь');
    await show({ langCode: 'en', labels: { answerFrameAria: 'Your answer' } });
    expect(texts(handle!)).toContain('Your answer');
    expect(texts(handle!)).not.toContain('Твоя відповідь');
  });

  it('curves take the language of the lesson and keep it, also when reopened (BOARD-30)', async () => {
    await show({ lessonLanguage: 'en' });
    await addCurve('demand');
    expect(texts(handle!)).toContain('Demand');
    await show({ lessonLanguage: 'uk' });
    await addCurve('supply');
    expect(texts(handle!)).toEqual(expect.arrayContaining(['Demand', 'Supply']));
    const { json } = handle!.serialize();

    await update(() => root.render(null));
    await show({ lessonLanguage: 'uk' });
    await update(() => void handle!.restore(json));
    await addCurve('ppf');
    expect(texts(handle!)).toContain('Production possibilities frontier (PPF)');
    expect(texts(handle!).join(' ')).not.toMatch(/\p{Script=Cyrillic}/u);
  });

  it.each([
    ['uk-UA', 'Попит'],
    ['en', 'Demand'],
  ])('without its own language a lesson takes the one of the interface: %s', async (code, name) => {
    await show({ langCode: code });
    await addCurve('demand');
    expect(texts(handle!)).toContain(name);
  });
});

describe('a verdict card', () => {
  it('a new verdict starts folded again, also after the student unfolded the last one', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const cards = createRoot(container);
    const show = (verdict: Verdict) =>
      update(() =>
        cards.render(
          <VerdictFrameView
            frameId="t2"
            verdict={verdict}
            stale={false}
            frameSceneRect={{ x: 0, y: 0, w: 400, h: 300 }}
            viewport={{ scrollX: 0, scrollY: 0, zoom: 1 }}
            offset={{ x: 0, y: 0 }}
            labels={DEFAULT_VERDICT_LABELS}
          />,
        ),
      );
    const verdict = (summary: string): Verdict => ({
      taskId: 'mt-1',
      frameId: 't2',
      status: 'partial',
      summary,
      comments: Array.from({ length: 9 }, (_, i) => ({ text: `${i}` })),
      checkedBy: 'model',
    });
    const isOpen = () =>
      container.querySelector('[data-verdict-panel-for]')!.getAttribute('data-verdict-open');

    const first = verdict('Перша');
    await show(first);
    expect(isOpen()).toBe('false');
    await act(() => container.querySelector<HTMLElement>('.tutor-verdict-fold')!.click());
    await show(first);
    expect(isOpen()).toBe('true');
    await show(verdict('Друга'));
    expect(isOpen()).toBe('false');
    await update(() => cards.unmount());
  });
});

describe('saving around the life of <Board>', () => {
  it('an unmounted board refuses to save and asks for nothing', async () => {
    const { handle, json } = await aSave();
    expect(strokesOf(json)).toEqual(['stroke']);
    const asked = vi.fn();
    handle.subscribeChanges(asked);
    await update(() => root.render(null));

    expect(handle.hasUnsavedChanges()).toBe(false);
    expect(outcome(() => handle.serialize())).toBe('not_ready');
    expect(await settled(handle.restore(json))).toBe('not_ready');
    expect(asked).not.toHaveBeenCalled();
  });

  it('a host leaving saves in its layout cleanup; its effect cleanup is refused', async () => {
    const seen: Record<string, unknown> = {};
    let handle: BoardHandle | undefined;
    function Lesson() {
      useLayoutEffect(
        () => () => {
          seen.unsaved = handle!.hasUnsavedChanges();
          seen.layout = strokesOf(handle!.serialize().json);
        },
        [],
      );
      useEffect(
        () => () => {
          seen.effectUnsaved = handle!.hasUnsavedChanges();
          seen.effect = outcome(() => handle!.serialize());
        },
        [],
      );
      return <Board langCode="uk-UA" onReady={(h) => (handle = h)} />;
    }
    await update(() => root.render(<Lesson />));
    await draw(handle!, 'stroke');
    await update(() => root.render(null));
    expect(seen).toEqual({
      unsaved: true,
      layout: ['stroke'],
      effectUnsaved: false,
      effect: 'not_ready',
    });
  });

  it.each([
    ['plain', (b: React.ReactNode) => b],
    ['StrictMode', (b: React.ReactNode) => <StrictMode>{b}</StrictMode>],
  ])('%s: a restore right from onReady ends with the saved board and view', async (_name, wrap) => {
    const { json } = await aSave();
    await update(() => root.render(null));

    const results: Record<string, unknown>[] = [];
    let loading: boolean | undefined;
    const onReady = (h: BoardHandle) => {
      loading = h.excalidraw.getAppState().isLoading;
      const early = { save: outcome(() => h.serialize()), unsaved: h.hasUnsavedChanges() };
      void h.restore(json).then(() => {
        // No frame, no timer: this is the first thing that runs after the restore.
        results.push({ early, save: parsed(h.serialize().json), unsaved: h.hasUnsavedChanges() });
      });
    };
    await update(() => root.render(wrap(<Board langCode="uk-UA" onReady={onReady} />)));
    expect(loading).toBe(true);
    expect(results).toEqual([
      { early: { save: 'not_ready', unsaved: false }, save: parsed(json), unsaved: false },
    ]);
  });

  it('the view is already the restored one after a restore into a running board', async () => {
    const { handle, json } = await aSave();
    await update(() => handle.excalidraw.updateScene({ appState: { scrollX: 999 } as never }));
    // `act` would hold back the very rendering the restore has to wait for.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    await handle.restore(json);
    expect(handle.excalidraw.getAppState().scrollX).toBe(40);
    expect(handle.hasUnsavedChanges()).toBe(false);
    expect(parsed(handle.serialize().json)).toEqual(parsed(json));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  it('a board unmounted while a restore waits rejects it', async () => {
    const { json } = await aSave();
    await update(() => root.render(null));
    let restoring: Promise<string> | undefined;
    start.gate = new Promise(() => {});
    await update(() =>
      root.render(
        <Board langCode="uk-UA" onReady={(h) => void (restoring = settled(h.restore(json)))} />,
      ),
    );
    expect(restoring).toBeDefined();
    await update(() => root.render(null));
    start.gate = Promise.resolve();
    expect(await restoring).toBe('not_ready');
  });

  it('a hidden and shown board gets its ink, view and later tutor elements back', async () => {
    const show = (mode: 'visible' | 'hidden') => (b: React.ReactNode) => (
      <Activity mode={mode}>{b}</Activity>
    );
    const { board, ready, handle } = await open(show('visible'));
    await act(() => handle.api.add({ element: { frame: 'Крок 1' } }));
    await draw(handle, 'stroke');
    await update(() => handle.excalidraw.updateScene({ appState: { scrollX: 40 } as never }));
    const before = handle.serialize();
    handle.markSaved(before.revision);

    await update(() => root.render(show('hidden')(board)));
    expect(handle.excalidraw.getSceneElementsIncludingDeleted()).toEqual([]);
    expect(outcome(() => handle.serialize())).toBe('not_ready');
    expect(handle.hasUnsavedChanges()).toBe(false);

    await update(() => root.render(show('visible')(board)));
    expect(ready).toHaveLength(1);
    expect(handle.hasUnsavedChanges()).toBe(false);
    expect(handle.serialize().json).toBe(before.json);

    await update(() => root.render(show('hidden')(board)));
    await act(() => handle.api.add({ element: { frame: 'Крок 2' } }));
    await update(() => root.render(show('visible')(board)));
    expect(handle.hasUnsavedChanges()).toBe(true);
    const save = parseSavedBoard(handle.serialize().json);
    expect(save.tutor.elements).toHaveLength(2);
    expect(handle.controller.tutorElements().some((e) => e.id === 't2')).toBe(true);
    expect(save.student.elements.map((e) => e.id)).toEqual(['stroke']);
  });
});
