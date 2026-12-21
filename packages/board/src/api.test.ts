import { describe, expect, it, vi } from 'vitest';
import { FrameSnapshot, type AnswerValue } from '@tutor/contracts';
import { createBoardApi, type BoardEngine } from './api';
import { BoardApiError, type BoardApiErrorCode } from './errors';
import { TutorDocument } from './tutor/document';
import { buildTutorScene } from './tutor/scene';

// 1×1 transparent PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function engine(over: Partial<BoardEngine> = {}) {
  const doc = new TutorDocument();
  const answers = new Map<string, AnswerValue>();
  const e = {
    doc,
    sync: vi.fn(() => buildTutorScene(doc.list())),
    snapshotPng: vi.fn(() => Promise.resolve({ data: PNG })),
    answerValue: (id: string) => answers.get(id) ?? null,
    answers,
    ...over,
  };
  return { e, api: createBoardApi(e) };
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

  it.each([
    ['curve', { curve: 'demand', shift: { from: 0, to: 20 } }],
    ['series', { series: 'inflation', country: 'UA', years: [2015, 2025] }],
    ['slide', { slide: 'lecture5.pdf', page: 3 }],
    ['image', { image: 'supply and demand', license: 'free' }],
    ['diagram', { diagram: 'mermaid', src: 'graph TD; A-->B' }],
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

  it('reverts the document when rendering fails (bad LaTeX)', async () => {
    const { e, api } = engine();
    const f = await api.add({ element: { frame: 'F' } });
    const t = await api.add({ frameId: f.id, element: { text: 'x', latex: true } });
    expect(await code(api.add({ frameId: f.id, element: { text: '\\frac{', latex: true } }))).toBe(
      'invalid_input',
    );
    expect(e.doc.list()).toHaveLength(2);
    expect(await code(api.update({ id: t.id, element: { text: '\\frac{', latex: true } }))).toBe(
      'invalid_input',
    );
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
