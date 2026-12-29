import { describe, expect, it } from 'vitest';
import { overlaps, type Rect } from '../layout';
import { layoutDiagram, type DiagramArrow, type DiagramLayout, type DiagramPoint } from './layout';

const blocks = (n: number, label = (i: number) => `Блок ${i + 1}`) =>
  Array.from({ length: n }, (_, i) => ({ id: `b${i}`, label: label(i) }));
const link = (from: number, to: number, label?: string): DiagramArrow => ({
  from: `b${from}`,
  to: `b${to}`,
  ...(label === undefined ? {} : { label }),
});

type Segment = readonly [DiagramPoint, DiagramPoint];
const segments = (points: readonly DiagramPoint[]): Segment[] =>
  points.slice(1).map((p, i) => [points[i]!, p]);
const rectOf = ([a, b]: Segment): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.max(Math.abs(a.x - b.x), 0.01),
  h: Math.max(Math.abs(a.y - b.y), 0.01),
});
/** Lines that lie on top of each other, not lines that cross. */
const collinear = ([a, b]: Segment, [c, d]: Segment): boolean => {
  const shared = (p: number, q: number, r: number, s: number) =>
    Math.min(Math.max(p, q), Math.max(r, s)) - Math.max(Math.min(p, q), Math.min(r, s));
  if (a.x === b.x && c.x === d.x) return Math.abs(a.x - c.x) < 1 && shared(a.y, b.y, c.y, d.y) > 1;
  if (a.y === b.y && c.y === d.y) return Math.abs(a.y - c.y) < 1 && shared(a.x, b.x, c.x, d.x) > 1;
  return false;
};

/** Free space between a rect and a vertical stretch beside it; Infinity if they are not level. */
const besideBy = (r: Rect, [a, b]: Segment): number =>
  a.x === b.x && Math.min(a.y, b.y) < r.y + r.h && Math.max(a.y, b.y) > r.y
    ? Math.max(r.x - a.x, a.x - r.x - r.w)
    : Infinity;

/** Everything is collected first: an `expect` per pair is too slow for the random graphs. */
function expectReadable(l: DiagramLayout, arrows: readonly DiagramArrow[], maxWidth: number) {
  const faults: unknown[] = [];
  const must = (ok: boolean, ...what: unknown[]) => void (ok || faults.push(what));
  must(l.w <= maxWidth, 'too wide', l.w);
  const inside = (r: Rect) =>
    must(r.x >= 0 && r.y >= 0 && r.x + r.w <= l.w + 0.02 && r.y + r.h <= l.h + 0.02, 'outside', r);
  l.blocks.forEach((a, i) => {
    inside(a);
    for (const b of l.blocks.slice(i + 1)) must(!overlaps(a, b), 'blocks overlap', a, b);
  });
  const labels = l.arrows.flatMap((a) => (a.label ? [a.label] : []));
  must(labels.length === arrows.filter((a) => a.label !== undefined).length, 'a label is lost');
  labels.forEach((a, i) => {
    inside(a);
    for (const b of [...l.blocks, ...labels.slice(i + 1)]) {
      must(!overlaps(a, b), 'a label overlaps', a, b);
    }
  });
  const lines = l.arrows.map((a) => segments(a.points));
  lines.forEach((own, i) => {
    for (const s of own) {
      const r = rectOf(s);
      inside(r);
      must(s[0].x === s[1].x || s[0].y === s[1].y, 'a slanted line', s);
      for (const b of l.blocks) must(!overlaps(r, b), 'a line crosses a block', s, b);
      // Its own label or another one.
      for (const t of labels) must(!overlaps(r, t), 'a line crosses a label', s, t);
    }
    const { label, points } = l.arrows[i]!;
    if (label) {
      // The labels of several loops of one block stand in a stack beside all of them.
      const loop = arrows[i]!.from === arrows[i]!.to;
      const gap = loop
        ? label.x - Math.max(...points.map((p) => p.x))
        : Math.min(...own.map((s) => besideBy(label, s)));
      must(gap > 0 && gap <= (loop ? 11 : 9), 'a label is away from its arrow', label, gap);
    }
    const from = l.blocks[Number(arrows[i]!.from.slice(1))]!;
    const to = l.blocks[Number(arrows[i]!.to.slice(1))]!;
    const touches = (b: Rect, p: DiagramPoint) =>
      p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y - 1e-6 && p.y <= b.y + b.h + 1e-6;
    must(touches(from, points[0]!), 'an arrow does not start at its block', i);
    must(touches(to, points.at(-1)!), 'an arrow does not reach its block', i);
  });
  expect(faults).toEqual([]);
  return lines;
}

/** Arrows into different blocks from different blocks never share a stretch of line. */
function expectDistinct(lines: readonly Segment[][], arrows: readonly DiagramArrow[]) {
  const shared = lines.flatMap((own, i) =>
    lines.slice(i + 1).flatMap((other, k) => {
      const [a, b] = [arrows[i]!, arrows[i + 1 + k]!];
      if (a.to === b.to || a.from === b.from) return [];
      return own.some((s) => other.some((t) => collinear(s, t))) ? [[a, b]] : [];
    }),
  );
  expect(shared).toEqual([]);
}

const cases: [string, number, DiagramArrow[]][] = [
  ['one block', 1, []],
  ['a chain', 4, [link(0, 1), link(1, 2), link(2, 3)]],
  ['a cycle', 3, [link(0, 1, 'зростає'), link(1, 2), link(2, 0, 'назад')]],
  ['two blocks pointing at each other', 2, [link(0, 1, 'купує'), link(1, 0, 'продає')]],
  ['a block pointing at itself', 2, [link(0, 0, 'повтор'), link(0, 1)]],
  ['the same arrow twice', 2, [link(0, 1, 'а'), link(0, 1, 'б')]],
  ['a shortcut past a block', 3, [link(0, 1), link(1, 2), link(0, 2, 'навпростець')]],
  ['20 blocks without arrows', 20, []],
  ['20 blocks in a tree', 20, Array.from({ length: 19 }, (_, i) => link((i / 3) | 0, i + 1))],
  ['separate parts', 7, [link(0, 1), link(2, 3), link(3, 4), link(4, 2)]],
  [
    'a small fan with labels (review of #64)',
    4,
    [link(0, 1, 'збирає'), link(0, 2, 'фінансує'), link(0, 3, 'виплачує')],
  ],
  [
    'every block linked to every other, all labelled',
    5,
    Array.from({ length: 20 }, (_, i) =>
      link((i / 4) | 0, (((i / 4) | 0) + 1 + (i % 4)) % 5, 'вплив'),
    ),
  ],
  ['ten loops', 2, Array.from({ length: 10 }, (_, i) => link(0, 0, `№${i + 1}`))],
  ['a fan', 12, Array.from({ length: 11 }, (_, i) => link(0, i + 1, `№${i + 1}`))],
];

describe('layoutDiagram (BOARD-11)', () => {
  it.each(cases)('%s: nothing overlaps, no arrow crosses a block', (_name, n, arrows) => {
    for (const width of [1200, 512, 272, 240]) {
      expectDistinct(
        expectReadable(layoutDiagram(blocks(n), arrows, width), arrows, width),
        arrows,
      );
    }
  });

  it('holds for random graphs up to the limits of the contract', () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % n;
    };
    for (let round = 0; round < 150; round++) {
      const n = 1 + rnd(round % 10 === 0 ? 50 : 20);
      const arrows = Array.from({ length: rnd(round % 10 === 0 ? 101 : 2 * n) }, () =>
        link(rnd(n), rnd(n), rnd(3) === 0 ? 'дуже довгий підпис '.repeat(1 + rnd(4)) : undefined),
      );
      const width = 240 + rnd(300);
      const b = blocks(n, (i) => 'Сукупний попит '.repeat(1 + rnd(5)) + String(i));
      const l = layoutDiagram(b, arrows, width);
      const lines = expectReadable(l, arrows, width);
      if (n <= 20) expectDistinct(lines, arrows);
      expect(layoutDiagram(b, arrows, width)).toEqual(l);
    }
    // Slow on a busy machine: many checks per graph.
  }, 20_000);

  it('every label is clean and beside its arrow in 1000 small graphs with every arrow labelled', () => {
    const words = ['збирає', 'фінансує', 'виплачує', 'знижує попит', 'монополістична', 'ДОХІД'];
    let seed = 7;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % n;
    };
    for (let round = 0; round < 1000; round++) {
      const n = 3 + rnd(10);
      const arrows = Array.from({ length: n - 1 + rnd(n) }, () =>
        link(rnd(n), rnd(n), words[rnd(words.length)]),
      );
      const width = [512, 1200, 300][round % 3]!;
      expectReadable(layoutDiagram(blocks(n), arrows, width), arrows, width);
    }
  }, 20_000);

  it('puts causes above their effects and starts a cycle with its first block', () => {
    const y = (arrows: DiagramArrow[], n: number) =>
      layoutDiagram(blocks(n), arrows, 512).blocks.map((b) => b.y);
    const chain = y([link(2, 1), link(1, 0)], 3);
    expect(chain[2]).toBeLessThan(chain[1]!);
    expect(chain[1]).toBeLessThan(chain[0]!);
    const cycle = y([link(0, 1), link(1, 2), link(2, 0)], 3);
    expect(cycle).toEqual([...cycle].sort((a, b) => a - b));
  });

  it('an arrow that leaves upwards keeps off the arrowhead that comes in', () => {
    for (const label of ['A', 'Сукупна пропозиція']) {
      const l = layoutDiagram(
        blocks(2, () => label),
        [link(0, 1), link(1, 0)],
        512,
      );
      const leaves = l.arrows[1]!.points[0]!.x;
      const enters = l.arrows[0]!.points.at(-1)!.x;
      expect(Math.abs(leaves - enters)).toBeGreaterThanOrEqual(16);
    }
  });

  it('reserves the real width of capitals and keeps a word that fits in one piece', () => {
    const labels = ['ДОВГОСТРОКОВА', 'ЗАОЩАДЖЕННЯ', 'монополістична'];
    const l = layoutDiagram(
      blocks(4),
      labels.map((label, i) => link(i, i + 1, label)),
      512,
    );
    expect(l.arrows.map((a) => a.label!.text)).toEqual(labels);
    // Widths by the metrics of Excalifont at 14 px: 131.1, 107.0, 104.0.
    const widths = l.arrows.map((a) => a.label!.w);
    expect(widths[0]).toBeGreaterThanOrEqual(131);
    expect(widths[1]).toBeGreaterThanOrEqual(107);
    expect(widths[2]).toBeGreaterThanOrEqual(104);
  });

  it('a chain is drawn with straight arrows', () => {
    const l = layoutDiagram(blocks(4), [link(0, 1), link(1, 2), link(2, 3)], 512);
    expect(l.arrows.map((a) => a.points.length)).toEqual([2, 2, 2]);
  });

  it('wraps long labels and breaks a word that is too long, losing nothing', () => {
    const words = 'Рівновага на ринку праці '.repeat(8).trim();
    const l = layoutDiagram(
      [
        { id: 'b0', label: words },
        { id: 'b1', label: 'Ж'.repeat(200) },
      ],
      [link(0, 1, words)],
      512,
    );
    expectReadable(l, [link(0, 1, words)], 512);
    expect(l.blocks[0]!.text.replaceAll('\n', ' ')).toBe(words);
    expect(l.blocks[1]!.text.replaceAll('\n', '')).toBe('Ж'.repeat(200));
    expect(l.arrows[0]!.label!.text.replaceAll('\n', ' ')).toBe(words);
  });

  it('a bad width falls back to the smallest one', () => {
    for (const w of [0, -5, NaN]) {
      expect(layoutDiagram(blocks(3), [link(0, 1)], w).w).toBeLessThanOrEqual(240);
    }
  });
});
