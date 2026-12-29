import { describe, expect, it, vi } from 'vitest';
import { FrameSnapshot, type AnswerValue } from '@tutor/contracts';
import { createBoardApi, type BoardEngine, type BoardSyncResult } from './api';
import { BoardApiError, type BoardApiErrorCode } from './errors';
import { MermaidPictures } from './mermaid';
import { mermaidError } from './mermaid/source';
import { TutorDocument } from './tutor/document';
import { LATEX_ERROR_PREFIX, buildTutorScene, type TutorSceneSpec } from './tutor/scene';

// 1×1 transparent PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function engine(over: Partial<BoardEngine> = {}) {
  const doc = new TutorDocument();
  const answers = new Map<string, AnswerValue>();
  let last: TutorSceneSpec | null = null;
  const sync = vi.fn(() => {
    last = buildTutorScene(doc.list());
    return last;
  });
  const e = {
    doc,
    sync,
    snapshotPng: vi.fn(() => Promise.resolve({ data: PNG })),
    answerValue: (id: string) => answers.get(id) ?? null,
    answers,
    ...over,
  };
  const lastScene = (): TutorSceneSpec => {
    if (!last) throw new Error('engine not synced yet');
    return last;
  };
  return { e, sync, lastScene, api: createBoardApi(e) };
}

async function code(p: Promise<unknown>): Promise<BoardApiErrorCode> {
  const err: unknown = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(err).toBeInstanceOf(BoardApiError);
  return (err as BoardApiError).code;
}

describe('BoardApi facade', () => {
  it('adds a frame, text, a formula and an answer frame; ids follow the contract', async () => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'Крок 1' } });
    const t = await api.add({ frameId: f.id, element: { text: 'x^2', latex: true } });
    const a = await api.add({
      frameId: f.id,
      element: { answer: 'mt-1', check: 'number', unit: 'грн' },
    });
    expect([f.id, t.id, a.id]).toEqual(['t1', 't2', 't3']);
    expect(e.sync).toHaveBeenCalledTimes(3);
    // parentId of the answer frame is the tutor frame it stands next to (CONTRACT-06).
    expect(e.doc.get(a.id)).toMatchObject({ author: 'tutor', parentId: f.id });
  });

  it('rejects coordinates and unknown fields at the boundary (the model never places elements)', async () => {
    const { api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    expect(
      await code(api.add({ frameId: f.id, element: { text: 'a', x: 10, y: 20 } as never })),
    ).toBe('invalid_input');
    expect(await code(api.add({ element: { frame: 'F' }, x: 1 } as never))).toBe('invalid_input');
    expect(await code(api.add({ element: { text: 'no frame' } } as never))).toBe('invalid_input');
  });

  it('adds and updates a curve element via BoardApi and exposes replay', async () => {
    const replay = vi.fn(() => true);
    const { e, lastScene, api } = engine({ replay });
    const f = await api.add({ element: { frame: 'Крок 2' } });
    const c = await api.add({
      frameId: f.id,
      element: { curve: 'demand', shift: { from: 0, to: 20 } },
    });
    expect(c).toEqual({ id: 't2' });
    expect(
      lastScene().skeletons.some(
        (s) =>
          s.type === 'line' &&
          (s.customData as { boardId?: unknown } | undefined)?.boardId === c.id,
      ),
    ).toBe(true);
    expect(api.replay(c.id)).toBe(true);
    expect(replay).toHaveBeenCalledWith(c.id);

    await api.update({ id: c.id, element: { curve: 'supply', shift: { from: 0, to: -10 } } });
    expect(e.doc.get(c.id)?.primitive).toEqual({
      curve: 'supply',
      shift: { from: 0, to: -10 },
    });
  });

  it('rejects an unknown curve id with typed unknown_curve and leaves the board unchanged', async () => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    expect(
      await code(
        api.add({ frameId: f.id, element: { curve: 'unknown-id', shift: { from: 0, to: 10 } } }),
      ),
    ).toBe('unknown_curve');
    expect(e.doc.list()).toHaveLength(1);
    expect(() => api.replay('missing')).toThrow(BoardApiError);
  });

  it.each([
    ['series', { series: 'inflation', country: 'UA', years: [2015, 2025] }],
    ['slide', { slide: 'lecture5.pdf', page: 3 }],
    ['image', { image: 'supply and demand', license: 'free' }],
  ])('rejects the valid but unsupported primitive %s with a typed error', async (kind, element) => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const err = await api
      .add({ frameId: f.id, element: element as never })
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(BoardApiError);
    expect(err).toMatchObject({ code: 'unsupported_primitive', details: { kind } });
    expect(e.doc.list()).toHaveLength(1);
  });

  it('adds and updates a diagram of blocks; a Mermaid picture that is not ready cannot replace it', async () => {
    const { e, lastScene, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const element = {
      diagram: 'blocks' as const,
      blocks: [
        { id: 'd', label: 'Попит' },
        { id: 'p', label: 'Ціна' },
      ],
      arrows: [{ from: 'd', to: 'p', label: 'підіймає' }],
    };
    const { id } = await api.add({ frameId: f.id, element });
    const texts = () =>
      lastScene().skeletons.flatMap((s) =>
        s.type === 'text' ? [(s as { text: string }).text] : [],
      );
    expect(texts()).toEqual(['Попит', 'Ціна', 'підіймає']);
    await api.update({ id, element: { ...element, arrows: [] } });
    expect(texts()).toEqual(['Попит', 'Ціна']);
    expect(
      await code(api.update({ id, element: { diagram: 'mermaid', src: 'graph TD; A-->B' } })),
    ).toBe('render_failed');
    expect(texts()).toEqual(['Попит', 'Ціна']);
    expect(e.doc.get(id)?.primitive).toMatchObject({ diagram: 'blocks', arrows: [] });
  });

  describe('Mermaid (BOARD-11)', () => {
    const mermaid = (src: string) => ({ diagram: 'mermaid' as const, src });
    function setup() {
      const release: (() => void)[] = [];
      const pictures = new MermaidPictures(async (src) => {
        await new Promise<void>((resolve) => release.push(resolve));
        if (src.includes('bad')) throw mermaidError('syntax', 'the text does not parse.');
        return { svg: '<svg/>', width: 100, height: 50 };
      });
      const doc = new TutorDocument();
      const sync = vi.fn(() => buildTutorScene(doc.list(), { mermaid: pictures }));
      const texts = () => doc.list().map((e) => Object.values(e.primitive).at(-1) as string);
      const snapshots: string[][] = [];
      const { api } = engine({
        doc,
        sync,
        prepare: (p) => pictures.prepare('src' in p ? p.src : ''),
        snapshotPng: () => {
          snapshots.push(texts());
          return Promise.resolve({ data: PNG });
        },
      });
      return { api, doc, sync, release, texts, snapshots };
    }

    it('is added once its picture is ready; later commands keep their order', async () => {
      const { api, sync, release, texts } = setup();
      const f = await api.add({ element: { frame: 'F' } });
      const picture = api.add({ frameId: f.id, element: mermaid('pie') });
      const text = api.add({ frameId: f.id, element: { text: 'після' } });
      await vi.waitFor(() => expect(release).toHaveLength(1));
      expect(texts()).toEqual(['F']);
      release[0]!();
      expect([(await picture).id, (await text).id]).toEqual(['t2', 't3']);
      expect(texts()).toEqual(['F', 'pie', 'після']);
      expect(sync.mock.results.at(-1)?.value).toMatchObject({
        files: [{ mimeType: 'image/svg+xml' }],
      });
    });

    it('a snapshot asked for meanwhile waits for the picture', async () => {
      const { api, release, snapshots } = setup();
      const f = await api.add({ element: { frame: 'F' } });
      const picture = api.add({ frameId: f.id, element: mermaid('pie') });
      const shot = api.snapshotFrame({ frameId: f.id });
      await vi.waitFor(() => expect(release).toHaveLength(1));
      expect(snapshots).toEqual([]);
      release[0]!();
      await Promise.all([picture, shot]);
      expect(snapshots).toEqual([['F', 'pie']]);
    });

    it('a bad text is a typed error, the board and the next command are not harmed', async () => {
      const { api, sync, release, texts } = setup();
      const f = await api.add({ element: { frame: 'F' } });
      const bad = api.add({ frameId: f.id, element: mermaid('bad') });
      const failed = code(bad);
      const text = api.add({ frameId: f.id, element: { text: 'після' } });
      await vi.waitFor(() => expect(release).toHaveLength(1));
      release[0]!();
      expect(await failed).toBe('invalid_input');
      expect((await text).id).toBe('t2');
      expect(texts()).toEqual(['F', 'після']);
      expect(sync).toHaveBeenCalledTimes(2);
    });
  });

  it('rejects an arrow to a block that does not exist', async () => {
    const { api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const element = {
      diagram: 'blocks' as const,
      blocks: [{ id: 'd', label: 'Попит' }],
      arrows: [{ from: 'd', to: 'nope' }],
    };
    expect(await code(api.add({ frameId: f.id, element }))).toBe('invalid_input');
  });

  it('rejects annotate as unsupported (after validating the target)', async () => {
    const { api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    expect(await code(api.annotate({ annotate: 'nope', kind: 'arrow' }))).toBe('not_found');
    expect(await code(api.annotate({ annotate: f.id, kind: 'highlight' }))).toBe(
      'unsupported_primitive',
    );
    expect(await code(api.annotate({ annotate: f.id, kind: 'circle' } as never))).toBe(
      'invalid_input',
    );
  });

  it('adds into existing tutor frames only, one answer frame per frame', async () => {
    const { api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const t = await api.add({ frameId: f.id, element: { text: 'a' } });
    expect(await code(api.add({ frameId: 'missing', element: { text: 'a' } }))).toBe('not_found');
    expect(await code(api.add({ frameId: t.id, element: { text: 'a' } }))).toBe('not_found');
    const a = await api.add({ frameId: f.id, element: { answer: 'mt-1', check: 'freehand' } });
    expect(
      await code(api.add({ frameId: f.id, element: { answer: 'mt-2', check: 'freehand' } })),
    ).toBe('conflict');
    expect(await code(api.add({ frameId: a.id, element: { text: 'a' } }))).toBe('not_found');
  });

  it('updates an element of the same kind and refuses a change of kind', async () => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const t = await api.add({ frameId: f.id, element: { text: 'a' } });
    expect(await api.update({ id: t.id, element: { text: 'b', latex: true } })).toEqual({
      id: t.id,
    });
    expect(e.doc.get(t.id)!.primitive).toEqual({ text: 'b', latex: true });
    expect(await code(api.update({ id: t.id, element: { frame: 'F2' } }))).toBe('kind_mismatch');
    expect(await code(api.update({ id: 'zz', element: { text: 'c' } }))).toBe('not_found');
  });

  it('renders invalid LaTeX as marked text with a warning without rolling back the document', async () => {
    const { e, lastScene, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const good = await api.add({ frameId: f.id, element: { text: 'Y = C + I + G', latex: true } });
    expect(good).toEqual({ id: good.id });
    expect(good.warning).toBeUndefined();

    const bad = await api.add({ frameId: f.id, element: { text: '\\frac{', latex: true } });
    expect(bad.id).toBe('t3');
    expect(bad.warning).toMatchObject({ code: 'latex_invalid' });
    expect(bad.warning?.message).toBeTruthy();
    expect(bad.warning?.message).not.toContain('\\frac{');
    expect(e.doc.list()).toHaveLength(3);
    expect(e.doc.get(bad.id)!.primitive).toEqual({ text: '\\frac{', latex: true });

    const addedSpec = lastScene();
    expect(addedSpec.skeletons.find((s) => s.id === good.id)).toMatchObject({
      type: 'image',
      customData: { part: 'formula' },
    });
    expect(addedSpec.skeletons.find((s) => s.id === bad.id)).toMatchObject({
      type: 'text',
      text: `${LATEX_ERROR_PREFIX}\\frac{`,
      customData: { part: 'text' },
    });
    expect(addedSpec.warnings).toHaveLength(1);
    expect(addedSpec.warnings[0]).toMatchObject({
      id: bad.id,
      kind: 'latex_error',
      source: '\\frac{',
    });

    // Adding a valid LaTeX formula while an older invalid element exists must emit no warning.
    const validAfterBad = await api.add({
      frameId: f.id,
      element: { text: 'P = a - bQ', latex: true },
    });
    expect(validAfterBad).toEqual({ id: validAfterBad.id });
    expect(validAfterBad.warning).toBeUndefined();

    const updated = await api.update({ id: good.id, element: { text: '\\left(', latex: true } });
    expect(updated.id).toBe(good.id);
    expect(updated.warning).toMatchObject({ code: 'latex_invalid' });
    expect(updated.warning?.message).not.toContain('\\left(');
    expect(e.doc.get(good.id)!.primitive).toEqual({ text: '\\left(', latex: true });
    const updatedSpec = lastScene();
    expect(updatedSpec.skeletons.find((s) => s.id === good.id)).toMatchObject({
      type: 'text',
      text: `${LATEX_ERROR_PREFIX}\\left(`,
    });
    expect(updatedSpec.warnings).toHaveLength(2);
    expect(updatedSpec.warnings[0]).toMatchObject({
      id: good.id,
      kind: 'latex_error',
      source: '\\left(',
    });
    expect(updatedSpec.warnings[1]).toMatchObject({
      id: bad.id,
      kind: 'latex_error',
      source: '\\frac{',
    });

    // Updating a broken formula to valid LaTeX clears its warning even while `bad` stays broken.
    const fixed = await api.update({ id: good.id, element: { text: 'Y = C + I', latex: true } });
    expect(fixed).toEqual({ id: good.id });
    expect(fixed.warning).toBeUndefined();
    expect(lastScene().warnings).toHaveLength(1);
    expect(lastScene().warnings[0]?.id).toBe(bad.id);
  });

  it('uses typed BoardSyncResult warnings without leaking raw parser messages', async () => {
    const sync = vi.fn((): BoardSyncResult => ({
      warnings: [
        {
          id: 't2',
          kind: 'latex_error',
          message: 'secret parser detail',
          source: '\\broken{',
        },
      ],
    }));
    const { api } = engine({ sync });
    const f = await api.add({ element: { frame: 'F' } });
    expect(f.warning).toBeUndefined();
    const t = await api.add({ frameId: f.id, element: { text: '\\broken{', latex: true } });
    expect(t.id).toBe('t2');
    expect(t.warning).toMatchObject({ code: 'latex_invalid' });
    expect(t.warning?.message).not.toContain('secret parser detail');
    expect(t.warning?.message).not.toContain('\\broken{');
  });

  it('reverts the document when sync throws during add or update', async () => {
    const { e, sync, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const t = await api.add({ frameId: f.id, element: { text: 'x', latex: true } });
    sync.mockImplementation(() => {
      throw new Error('sync boom');
    });
    expect(await code(api.add({ frameId: f.id, element: { text: 'y' } }))).toBe('render_failed');
    expect(e.doc.list()).toHaveLength(2);
    expect(await code(api.update({ id: t.id, element: { text: 'z' } }))).toBe('render_failed');
    expect(e.doc.get(t.id)!.primitive).toEqual({ text: 'x', latex: true });
  });

  it('snapshots a frame into a contract FrameSnapshot; answer value only for answer frames', async () => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const a = await api.add({ frameId: f.id, element: { answer: 'mt-1', check: 'number' } });
    e.answers.set(a.id, { check: 'number', value: 42 });
    const s1 = await api.snapshotFrame({ frameId: f.id });
    const s2 = await api.snapshotFrame({ frameId: a.id });
    expect(FrameSnapshot.parse(s1)).toMatchObject({ frameId: f.id, answer: null });
    expect(FrameSnapshot.parse(s2)).toMatchObject({
      frameId: a.id,
      answer: { check: 'number', value: 42 },
    });
    expect(e.snapshotPng).toHaveBeenCalledWith(a.id);
  });

  it('refuses to snapshot what is not a frame and reports export failures', async () => {
    const { api } = engine({ snapshotPng: () => Promise.reject(new Error('canvas lost')) });
    const f = await api.add({ element: { frame: 'F' } });
    const t = await api.add({ frameId: f.id, element: { text: 'a' } });
    expect(await code(api.snapshotFrame({ frameId: t.id }))).toBe('not_found');
    expect(await code(api.snapshotFrame({ frameId: f.id }))).toBe('render_failed');
    expect(await code(api.snapshotFrame({ frameId: '../x' }))).toBe('invalid_input');
  });
});
