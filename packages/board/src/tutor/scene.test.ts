import { describe, expect, it } from 'vitest';
import { BoardElementId } from '@tutor/contracts';
import { contains, overlaps, type Rect } from '../layout';
import { TutorDocument } from './document';
import { ANSWER_TITLE, LATEX_ERROR_PREFIX, ORIGIN, buildTutorScene } from './scene';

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
    const img = byId.get(d.formula);
    expect(img).toBeDefined();
    expect(img?.type).toBe('image');
    const fileId = (img as unknown as { fileId: string }).fileId;
    const file = s.files.find((f) => f.id === fileId)!;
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
    expect(s.warnings).toEqual([]);
  });

  it('renders {"text":"Y = C + I + G","latex":true} as a MathJax SVG formula image', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'Macro' } }).id;
    const eq1 = doc.add({ frameId: f, element: { text: 'Y = C + I + G', latex: true } }).id;
    const eq2 = doc.add({ frameId: f, element: { text: 'Y = C + I + G', latex: true } }).id;
    const scene = buildTutorScene(doc.list());
    const sk1 = scene.skeletons.find((k) => k.id === eq1);
    const sk2 = scene.skeletons.find((k) => k.id === eq2);
    expect(sk1).toBeDefined();
    expect(sk2).toBeDefined();
    expect(sk1).toMatchObject({ type: 'image', customData: { part: 'formula' } });
    expect(sk2?.type).toBe('image');
    const img1 = sk1 as unknown as { fileId: string; width: number; height: number };
    const img2 = sk2 as unknown as { fileId: string };
    expect(img1.width).toBeGreaterThan(0);
    expect(img1.height).toBeGreaterThan(0);
    // Identical formulas reuse the same embedded SVG file.
    expect(img2.fileId).toBe(img1.fileId);
    expect(scene.files).toHaveLength(1);
    expect(scene.warnings).toEqual([]);
    const svg = atob(scene.files[0]!.dataURL.split(',')[1]!);
    expect(svg).toMatch(/^<svg/);
    expect(svg).not.toContain('currentColor');
  });

  it('renders invalid LaTeX as marked plain text with a warning instead of throwing', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'F' } }).id;
    const good = doc.add({ frameId: f, element: { text: 'Y = C + I + G', latex: true } }).id;
    const bad = doc.add({ frameId: f, element: { text: '\\frac{1}{', latex: true } }).id;
    const unknown = doc.add({ frameId: f, element: { text: '\\notarealcommand', latex: true } }).id;
    const scene = buildTutorScene(doc.list());

    const goodSk = scene.skeletons.find((k) => k.id === good);
    const badSk = scene.skeletons.find((k) => k.id === bad);
    const unknownSk = scene.skeletons.find((k) => k.id === unknown);

    expect(goodSk).toMatchObject({ type: 'image', customData: { part: 'formula' } });
    expect(badSk).toMatchObject({
      type: 'text',
      text: `${LATEX_ERROR_PREFIX}\\frac{1}{`,
      customData: { author: 'tutor', boardId: bad, part: 'text' },
    });
    expect(unknownSk).toMatchObject({
      type: 'text',
      text: `${LATEX_ERROR_PREFIX}\\notarealcommand`,
    });
    expect(scene.warnings).toHaveLength(2);
    expect(scene.warnings[0]).toMatchObject({
      id: bad,
      kind: 'latex_error',
      source: '\\frac{1}{',
    });
    expect(scene.warnings[1]).toMatchObject({
      id: unknown,
      kind: 'latex_error',
      source: '\\notarealcommand',
    });
    // Fallback text is measured and contained inside its frame without overlaps.
    const fr = scene.frames[f]!;
    expect(contains(fr, scene.items[good]!)).toBe(true);
    expect(contains(fr, scene.items[bad]!)).toBe(true);
    expect(overlaps(scene.items[good]!, scene.items[bad]!)).toBe(false);
    expect(overlaps(scene.items[bad]!, scene.items[unknown]!)).toBe(false);
  });

  it('places the answer frame below its tutor frame when viewportWidth is narrow', () => {
    const doc = new TutorDocument();
    const f = doc.add({ element: { frame: 'Narrow' } }).id;
    doc.add({ frameId: f, element: { text: 'Тест' } });
    const a = doc.add({ frameId: f, element: { answer: 'mt-n', check: 'freehand' } }).id;
    const scene = buildTutorScene(doc.list(), { viewportWidth: 500 });
    expect(scene.frames[a]!.x).toBe(scene.frames[f]!.x);
    expect(scene.frames[a]!.y).toBeGreaterThan(scene.frames[f]!.y + scene.frames[f]!.h);
  });
});

describe('diagram of blocks (BOARD-11)', () => {
  const doc = new TutorDocument();
  const step = doc.add({ element: { frame: 'Крок' } }).id;
  const id = doc.add({
    frameId: step,
    element: {
      diagram: 'blocks',
      blocks: [
        { id: 'a', label: 'Попит' },
        { id: 'b', label: 'Ціна' },
      ],
      arrows: [{ from: 'a', to: 'b', label: 'підіймає' }],
    },
  }).id;

  it.each([1280, 340])('is locked, belongs to the frame and fits into it (viewport %i)', (w) => {
    const s = buildTutorScene(doc.list(), { viewportWidth: w });
    const parts = s.skeletons.filter((k) => k.type !== 'frame');
    expect(parts.map((k) => k.type)).toEqual([
      'arrow',
      'rectangle',
      'text',
      'rectangle',
      'text',
      'text',
    ]);
    for (const k of parts) {
      expect(k).toMatchObject({ locked: true, customData: { author: 'tutor', boardId: id } });
      // The student layer cannot take ids of this form (persistence/format.ts).
      expect(k.id).toMatch(/^t\d+::/);
    }
    const frame = s.skeletons.find((k) => k.type === 'frame') as unknown as { children: string[] };
    expect(frame.children).toEqual(parts.map((k) => k.id));
    expect(contains(s.frames[step]!, s.items[id]!)).toBe(true);
    for (const k of parts.filter((p) => p.type === 'rectangle')) {
      const r = k as { x: number; y: number; width: number; height: number };
      expect(contains(s.items[id]!, { x: r.x, y: r.y, w: r.width, h: r.height })).toBe(true);
    }
  });
});
