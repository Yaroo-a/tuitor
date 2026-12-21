import { describe, expect, it } from 'vitest';
import { BoardElementId } from '@tutor/contracts';
import { BoardApiError } from '../errors';
import { TutorDocument } from './document';
import { contains, overlaps, type Rect } from './layout';
import { ANSWER_TITLE, ORIGIN, buildTutorScene } from './scene';

function demo() {
  const doc = new TutorDocument();
  const step = doc.add({ element: { frame: 'Крок 2: зсув попиту' } }).id;
  const formula = doc.add({ frameId: step, element: { text: 'P = a - bQ', latex: true } }).id;
  const note = doc.add({ frameId: step, element: { text: 'Попит зсувається праворуч' } }).id;
  const answer = doc.add({ frameId: step, element: { answer: 'mt-2', check: 'freehand' } }).id;
  const step2 = doc.add({ element: { frame: 'Крок 3' } }).id;
  return { doc, step, formula, note, answer, step2 };
}

describe('buildTutorScene', () => {
  const d = demo();
  const s = buildTutorScene(d.doc.list());
  const byId = new Map(s.skeletons.map((k) => [k.id, k]));

  it('marks every element as a locked tutor element with its board id', () => {
    expect(s.skeletons).toHaveLength(5);
    for (const k of s.skeletons) {
      expect(k).toMatchObject({ locked: true, customData: { author: 'tutor', boardId: k.id } });
      expect(BoardElementId.safeParse(k.id).success).toBe(true);
    }
  });

  it('renders the frame with its title and its items as children', () => {
    expect(byId.get(d.step)).toMatchObject({
      type: 'frame',
      name: 'Крок 2: зсув попиту',
      children: [d.formula, d.note],
    });
    expect(byId.get(d.formula)).toMatchObject({ type: 'image', customData: { part: 'formula' } });
    expect(byId.get(d.note)).toMatchObject({ type: 'text', text: 'Попит зсувається праворуч' });
  });

  it('renders LaTeX as a MathJax SVG file (fully offline, light palette)', () => {
    const img = byId.get(d.formula) as { fileId: string };
    const file = s.files.find((f) => f.id === img.fileId)!;
    expect(file.mimeType).toBe('image/svg+xml');
    const svg = atob(file.dataURL.split(',')[1]!);
    expect(svg).toMatch(/^<svg/);
    expect(svg).not.toContain('currentColor');
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it('places the answer frame next to its tutor frame, without overlaps', () => {
    expect(byId.get(d.answer)).toMatchObject({
      type: 'frame',
      name: ANSWER_TITLE,
      customData: { part: 'answer' },
    });
    const fr = s.frames[d.step]!;
    const ar = s.frames[d.answer]!;
    expect(ar.y).toBe(fr.y);
    expect(ar.x).toBeGreaterThan(fr.x + fr.w);
    const all: Rect[] = Object.values(s.frames);
    for (const [i, a] of all.entries())
      for (const b of all.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    for (const id of [d.formula, d.note]) expect(contains(fr, s.items[id]!)).toBe(true);
  });

  it('starts at the origin offset (Excalidraw treats a frame at 0,0 as unset)', () => {
    expect(s.frames[d.step]).toMatchObject({ x: ORIGIN.x, y: ORIGIN.y });
  });

  it('rejects LaTeX that does not parse with a typed error', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'F' } }).id;
    doc.add({ frameId: f, element: { text: '\\frac{1}{', latex: true } });
    expect(() => buildTutorScene(doc.list())).toThrow(BoardApiError);
  });
});
