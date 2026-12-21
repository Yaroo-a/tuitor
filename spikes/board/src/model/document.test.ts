import { describe, expect, it } from 'vitest';
import { BoardDocument, BoardError, type Stroke } from './document';

const line = (x0: number, y0: number, x1: number, y1: number): Omit<Stroke, 'id' | 'author'> => ({
  input: 'pen',
  simulatePressure: false,
  width: 4,
  points: Array.from({ length: 11 }, (_, i) => [
    x0 + ((x1 - x0) * i) / 10,
    y0 + ((y1 - y0) * i) / 10,
    0.6,
  ]),
});

function lesson() {
  const doc = new BoardDocument();
  const frame = doc.add({ element: { frame: 'Крок 2: зсув попиту' } }).id;
  const formula = doc.add({ frameId: frame, element: { text: 'Y = C + I + G', latex: true } }).id;
  const curve = doc.add({
    frameId: frame,
    element: { curve: 'demand', shift: { from: 0, to: 20 } },
  }).id;
  const answer = doc.add({ frameId: frame, element: { answer: 'mt-1', check: 'freehand' } }).id;
  return { doc, frame, formula, curve, answer };
}

describe('BoardDocument: tutor layer follows the contract', () => {
  it('stores contract BoardElements with author "tutor" and no geometry', () => {
    const { doc, frame, formula, answer } = lesson();
    const els = doc.tutorElements();
    expect(els).toHaveLength(4);
    expect(els.every((e) => e.author === 'tutor')).toBe(true);
    expect(doc.tutorElement(formula)?.parentId).toBe(frame);
    // Answer frame: parentId null (contract), placement remembered separately.
    expect(doc.tutorElement(answer)?.parentId).toBeNull();
    expect(doc.answerFrameFor(answer)).toBe(frame);
    for (const e of els) expect(Object.keys(e).sort()).toEqual(['author', 'id', 'parentId', 'primitive']);
  });

  it('rejects coordinates smuggled into a primitive (strict contract)', () => {
    const { doc, frame } = lesson();
    expect(() => doc.add({ frameId: frame, element: { text: 'x', x: 10, y: 20 } })).toThrow();
  });

  it('rejects content for a non-frame parent and a change of kind on update', () => {
    const { doc, formula } = lesson();
    expect(() => doc.add({ frameId: formula, element: { text: 'x' } })).toThrow(BoardError);
    expect(() => doc.update({ id: formula, element: { curve: 'supply' } })).toThrow(BoardError);
    expect(doc.update({ id: formula, element: { text: 'Y = C + I' } })).toEqual({ id: formula });
  });
});

describe('BoardDocument: student eraser and undo never touch tutor elements', () => {
  it('eraser over a tutor element removes only student strokes there', () => {
    const { doc } = lesson();
    const before = structuredClone(doc.tutorElements());
    const s = doc.addStroke(line(40, 100, 300, 100));
    // Eraser sweeps the whole board area, including where the tutor frame/formula/curve are.
    for (let x = 0; x <= 1000; x += 10) for (let y = 0; y <= 800; y += 10) doc.eraseAt(x, y, 8);
    expect(doc.strokesList()).toHaveLength(0);
    expect(doc.tutorElements()).toEqual(before);
    expect(s.author).toBe('student');
  });

  it('erasing by id ignores tutor ids', () => {
    const { doc, frame, formula, curve, answer } = lesson();
    const before = structuredClone(doc.tutorElements());
    expect(doc.erase([frame, formula, curve, answer])).toEqual([]);
    expect(doc.tutorElements()).toEqual(before);
    expect(doc.canUndo()).toBe(false);
  });

  it('undo/redo walk only the student history, tutor changes in between stay', () => {
    const { doc, frame, formula } = lesson();
    const s1 = doc.addStroke(line(0, 0, 100, 0));
    doc.add({ frameId: frame, element: { text: 'tutor added after s1' } });
    const s2 = doc.addStroke(line(0, 50, 100, 50));
    doc.update({ id: formula, element: { text: 'Y = C + I + G + NX', latex: true } });
    expect(doc.erase([s1.id])).toEqual([s1.id]);
    const tutorAfter = structuredClone(doc.tutorElements());
    expect(tutorAfter).toHaveLength(5);

    expect(doc.undo()).toBe(true); // un-erase s1
    expect(doc.strokesList().map((s) => s.id)).toEqual([s1.id, s2.id]); // original order
    expect(doc.undo()).toBe(true); // remove s2
    expect(doc.undo()).toBe(true); // remove s1
    expect(doc.undo()).toBe(false); // nothing more: tutor ops are not undoable by the student
    expect(doc.strokesList()).toHaveLength(0);
    expect(doc.tutorElements()).toEqual(tutorAfter);

    expect(doc.redo()).toBe(true);
    expect(doc.redo()).toBe(true);
    expect(doc.redo()).toBe(true);
    expect(doc.strokesList().map((s) => s.id)).toEqual([s2.id]);
    expect(doc.tutorElements()).toEqual(tutorAfter);
  });

  it('a new stroke clears redo', () => {
    const { doc } = lesson();
    doc.addStroke(line(0, 0, 10, 0));
    doc.undo();
    doc.addStroke(line(0, 5, 10, 5));
    expect(doc.redo()).toBe(false);
  });
});

describe('BoardDocument serialisation', () => {
  it('round-trips through JSON and keeps validating tutor elements', () => {
    const { doc, answer } = lesson();
    doc.addStroke(line(0, 0, 10, 10));
    const copy = BoardDocument.fromJSON(JSON.parse(JSON.stringify(doc)));
    expect(copy.toJSON()).toEqual(doc.toJSON());
    expect(copy.answerFrameFor(answer)).toBe(doc.answerFrameFor(answer));
    // Ids keep growing after a restore.
    expect(copy.addStroke(line(0, 0, 1, 1)).id).toBe('s2');
    const bad = JSON.parse(JSON.stringify(doc));
    bad.tutor[0].primitive.x = 5;
    expect(() => BoardDocument.fromJSON(bad)).toThrow();
  });
});
