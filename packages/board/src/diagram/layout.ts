// Deterministic layout of a `blocks` diagram (BOARD-11). Pure: no DOM, no Excalidraw.
//
// Blocks stand in rows, top to bottom along the arrows. Arrows are orthogonal and only ever run
// where no block can be:
// - horizontally in the channel above or below a row, one track per net;
// - vertically inside a channel, or in a lane at the left or right edge past several rows.
// A net is all the arrows into one block: they join and enter it through one arrowhead, from
// above.
//
// A label stands next to a stretch of its own arrow, and no line runs through it:
// - at the stem that leaves the source block, if the space beside it is free;
// - else above the target block, if no other arrow enters it (a fan);
// - else in a column of its own at the right edge: the arrow makes a detour around it. Nothing
//   else is ever there, so there is a clean place for every label of every diagram.
// An arrow from a block to itself has its label in the row, beside the block.
//
// Verticals keep to three classes of x (mod GRID), so that lines of different nets never lie on
// top of each other inside a channel: entering a block 0, leaving down 4, leaving up 8. Only a
// block with more arrows than places for them shares a place.
import { longestLine, longestWord, wrapDiagramText } from './text';
import type { WrappedText } from '../tutor/text';

export interface DiagramBlock {
  readonly id: string;
  readonly label: string;
}
export interface DiagramArrow {
  readonly from: string;
  readonly to: string;
  readonly label?: string | undefined;
}
export interface DiagramPoint {
  readonly x: number;
  readonly y: number;
}
export interface PlacedText {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly text: string;
}
export interface PlacedLabel extends PlacedText {
  /** The side the arrow is on: the text leans on its own line. */
  readonly align: 'left' | 'right';
}
export interface PlacedArrow {
  readonly points: readonly DiagramPoint[];
  readonly label: PlacedLabel | null;
}
export interface DiagramLayout {
  readonly w: number;
  readonly h: number;
  /** In the order of the input. */
  readonly blocks: readonly PlacedText[];
  /** In the order of the input. */
  readonly arrows: readonly PlacedArrow[];
}

export const BLOCK_FONT_SIZE = 16;
export const ARROW_FONT_SIZE = 14;

const GRID = 12;
const LEAVE_DOWN = 4;
const LEAVE_UP = 8;
/** An arrow that leaves upwards keeps off the arrowhead that comes in at the middle. */
const HEAD_ROOM = 16;
const PAD_X = 10;
export const PAD_Y = 10;
const GAP_X = 36;
const MIN_BLOCK_W = 72;
/** Text wider than this wraps. */
const MAX_BLOCK_W = 240;
/** A label wraps at this width, unless a word of it is longer (up to the second one). */
const ARROW_LABEL_W = 120;
const ARROW_WORD_W = 168;
const LABEL_GAP = 5;
/** Free space beside a line, and beside a line that ends in an arrowhead. */
const LINE_ROOM = 3;
const HEAD_HALF = 9;
/** Around a label in the column: the detour above and below it. */
const DETOUR = 4;
const TRACK = 12;
/** Straight run above the first track and room for an arrowhead below the last one. */
const CHANNEL_TOP = 16;
const CHANNEL_BOTTOM = 30;
const ROW_GAP = 24;
const LANE = 12;
/** Rows keep at least this much when lanes take their width. */
const MIN_ROW = 120;
/** Narrower than this the layout engine scales the finished diagram down. */
const MIN_WIDTH = 240;
const PART_GAP = 36;
/** How far an arrow from a block to itself stands out. */
const LOOP_OUT = 8;

const up = (v: number, step: number) => Math.ceil(v / step) * step;

interface Node {
  readonly index: number;
  readonly label: string;
  readonly minW: number;
  readonly naturalW: number;
  /** Labels of the arrows to itself, in order; null for an arrow without one. */
  readonly loops: readonly (string | null)[];
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** Loops and their labels: width to the right of the block, texts, height of all of them. */
  side: number;
  loopTexts: (WrappedText | null)[];
  loopH: number;
}

interface Edge {
  readonly index: number;
  readonly from: Node;
  readonly to: Node;
  readonly label: string | null;
}

const byIndex = (a: { index: number }, b: { index: number }) => a.index - b.index;

function makeNode(
  block: DiagramBlock,
  index: number,
  maxW: number,
  loops: readonly (string | null)[],
): Node {
  const cap = Math.floor(Math.min(MAX_BLOCK_W, maxW) / (2 * GRID)) * 2 * GRID;
  const width = (text: number) =>
    Math.min(cap, up(Math.max(MIN_BLOCK_W, text + 2 * PAD_X), 2 * GRID));
  return {
    index,
    label: block.label,
    minW: width(longestWord(block.label, BLOCK_FONT_SIZE)),
    naturalW: width(longestLine(block.label, BLOCK_FONT_SIZE)),
    loops,
    row: 0,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    text: '',
    side: 0,
    loopTexts: [],
    loopH: 0,
  };
}

/** Width an arrow label wraps to where there is room. */
const labelWidth = (label: string): number =>
  Math.max(ARROW_LABEL_W, Math.min(ARROW_WORD_W, longestWord(label, ARROW_FONT_SIZE)));

/** Room for the loops of a block and their labels. Leaves the block at least MIN_BLOCK_W. */
function measureLoops(n: Node, avail: number) {
  if (n.loops.length === 0) return;
  const room = avail - MIN_BLOCK_W - LOOP_OUT - LABEL_GAP;
  n.loopTexts = n.loops.map((l) =>
    l === null ? null : wrapDiagramText(l, Math.min(labelWidth(l), room), ARROW_FONT_SIZE),
  );
  const texts = n.loopTexts.filter((t) => t !== null);
  const w = texts.length > 0 ? LABEL_GAP + Math.max(...texts.map((t) => t.w)) : 0;
  n.side = up(LOOP_OUT + w, 2 * GRID);
  n.loopH = texts.reduce((sum, t) => sum + t.h + 2, 0);
}

/** Connected parts, in the order of their first block; blocks without arrows form the last one. */
function partsOf(nodes: readonly Node[], edges: readonly Edge[]): Node[][] {
  const root = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (root[i] !== i) i = root[i]!;
    return i;
  };
  const linked = new Set<number>();
  for (const e of edges) {
    linked.add(e.from.index).add(e.to.index);
    const a = find(e.from.index);
    const b = find(e.to.index);
    root[Math.max(a, b)] = Math.min(a, b);
  }
  const parts = new Map<number, Node[]>();
  const alone: Node[] = [];
  for (const n of nodes) {
    if (!linked.has(n.index)) alone.push(n);
    else {
      const r = find(n.index);
      const part = parts.get(r);
      if (part) part.push(n);
      else parts.set(r, [n]);
    }
  }
  return [...parts.values(), ...(alone.length > 0 ? [alone] : [])];
}

/** Longest-path layers. An arrow that closes a cycle, in input order, is left out of the count. */
function layersOf(nodes: readonly Node[], edges: readonly Edge[]): Node[][] {
  const out = new Map<Node, Edge[]>(nodes.map((n) => [n, []]));
  for (const e of edges) if (e.from !== e.to) out.get(e.from)!.push(e);
  const state = new Map<Node, 'open' | 'done'>();
  const finished: Node[] = [];
  const forward: Edge[] = [];
  const visit = (n: Node) => {
    state.set(n, 'open');
    for (const e of out.get(n)!) {
      if (state.get(e.to) === 'open') continue;
      forward.push(e);
      if (!state.has(e.to)) visit(e.to);
    }
    state.set(n, 'done');
    finished.push(n);
  };
  // Blocks nothing points at come first: they are where the reader starts.
  const entered = new Set(edges.filter((e) => e.from !== e.to).map((e) => e.to));
  for (const n of nodes) if (!entered.has(n) && !state.has(n)) visit(n);
  for (const n of nodes) if (!state.has(n)) visit(n);

  const layer = new Map<Node, number>(nodes.map((n) => [n, 0]));
  const incoming = new Map<Node, Edge[]>(nodes.map((n) => [n, []]));
  for (const e of forward) incoming.get(e.to)!.push(e);
  for (const n of finished.reverse()) {
    for (const e of incoming.get(n)!) {
      layer.set(n, Math.max(layer.get(n)!, layer.get(e.from)! + 1));
    }
  }
  const layers: Node[][] = [];
  for (const n of nodes) (layers[layer.get(n)!] ??= []).push(n);

  // Fewer crossings: order each layer by the mean place of its neighbours, down and up again.
  const place = new Map<Node, number>();
  const note = (l: readonly Node[]) =>
    l.forEach((n, i) => place.set(n, (i + 0.5) / Math.max(1, l.length)));
  layers.forEach(note);
  const near = new Map<Node, Node[]>(nodes.map((n) => [n, []]));
  for (const e of forward) {
    near.get(e.from)!.push(e.to);
    near.get(e.to)!.push(e.from);
  }
  const reorder = (at: number, side: -1 | 1) => {
    const mean = new Map<Node, number>();
    for (const n of layers[at]!) {
      const ns = near.get(n)!.filter((m) => Math.sign(layer.get(m)! - at) === side);
      const sum = ns.reduce((s, m) => s + place.get(m)!, 0);
      mean.set(n, ns.length > 0 ? sum / ns.length : place.get(n)!);
    }
    layers[at]!.sort((a, b) => mean.get(a)! - mean.get(b)! || a.index - b.index);
    note(layers[at]!);
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let i = 1; i < layers.length; i++) reorder(i, -1);
    for (let i = layers.length - 2; i >= 0; i--) reorder(i, 1);
  }
  return layers;
}

/** Cut layers that are too wide into rows, then share the width of each row out. */
function rowsOf(layers: readonly (readonly Node[])[], avail: number): Node[][] {
  const least = (n: Node) => Math.min(n.minW, avail - n.side);
  const natural = (n: Node) => Math.min(n.naturalW, avail - n.side);
  const rows: Node[][] = [];
  for (const layer of layers) {
    let row: Node[] = [];
    let used = 0;
    for (const n of layer) {
      measureLoops(n, avail);
      const w = least(n) + n.side;
      if (row.length > 0 && used + GAP_X + w > avail) {
        rows.push(row);
        row = [];
        used = 0;
      }
      used += (row.length > 0 ? GAP_X : 0) + w;
      row.push(n);
    }
    rows.push(row);
  }
  rows.forEach((row, r) => {
    const free = avail - GAP_X * (row.length - 1) - row.reduce((s, n) => s + n.side, 0);
    const min = row.reduce((s, n) => s + least(n), 0);
    const all = row.reduce((s, n) => s + natural(n), 0);
    const share = all <= free ? 1 : Math.max(0, (free - min) / (all - min));
    for (const n of row) {
      const w = least(n) + (natural(n) - least(n)) * share;
      n.w = Math.max(least(n), Math.floor(w / (2 * GRID)) * 2 * GRID);
      const t = wrapDiagramText(n.label, n.w - 2 * PAD_X, BLOCK_FONT_SIZE);
      n.text = t.text;
      n.h = t.h + 2 * PAD_Y;
      n.row = r;
    }
  });
  return rows;
}

/** Put each block under the blocks that point at it, as far as its row has room. */
function placeRows(rows: readonly (readonly Node[])[], edges: readonly Edge[], avail: number) {
  for (const row of rows) {
    const total = row.reduce((s, n) => s + n.w + n.side, 0) + GAP_X * (row.length - 1);
    let x = (avail - total) / 2;
    const wanted = row.map((n) => {
      const above = edges.filter((e) => e.to === n && e.from.row < n.row).map((e) => e.from);
      const own = x;
      x += n.w + n.side + GAP_X;
      if (above.length === 0) return own;
      return above.reduce((s, m) => s + m.x + m.w / 2, 0) / above.length - n.w / 2;
    });
    let least = 0;
    row.forEach((n, i) => {
      n.x = Math.max(least, wanted[i]!);
      least = n.x + n.w + n.side + GAP_X;
    });
    // Blocks that want the same place were pushed to the right: centre them on it.
    const drift = row.reduce((sum, n, i) => sum + wanted[i]! - n.x, 0) / row.length;
    least = 0;
    for (const n of row) {
      n.x = Math.max(least, n.x + drift);
      least = n.x + n.w + n.side + GAP_X;
    }
    let most = avail;
    for (let i = row.length - 1; i >= 0; i--) {
      const n = row[i]!;
      // Both ends of the room are on the grid, so rounding down cannot push a block out.
      n.x = Math.max(0, Math.floor(Math.min(n.x, most - n.w - n.side) / GRID) * GRID);
      most = n.x - GAP_X;
    }
  }
}

/** Smallest free slot for every interval; intervals in one slot keep `gap` apart. */
function packIntervals(
  items: readonly { readonly from: number; readonly to: number }[],
  gap: number,
): { slots: number[]; count: number } {
  const taken: { from: number; to: number }[][] = [];
  const slots = items.map((it) => {
    let s = 0;
    while (taken[s]?.some((t) => it.from < t.to + gap && t.from < it.to + gap)) s++;
    (taken[s] ??= []).push(it);
    return s;
  });
  return { slots, count: taken.length };
}

interface Port {
  readonly edge: Edge;
  x: number;
}

/** Spread the arrows that leave one side of a block over it, ordered by where they go. */
function placePorts(
  node: Node,
  edges: readonly Edge[],
  phase: number,
  straight: boolean,
  goal: (e: Edge) => number,
): Port[] {
  const sorted = [...edges].sort((a, b) => goal(a) - goal(b) || a.index - b.index);
  const spots: number[] = [];
  for (let x = up(node.x + 6 - phase, GRID) + phase; x <= node.x + node.w - 6; x += GRID) {
    if (phase !== LEAVE_UP || Math.abs(x - node.x - node.w / 2) >= HEAD_ROOM) spots.push(x);
  }
  const ports = sorted.map((edge, i) => {
    const at = Math.floor(((i + 0.5) / sorted.length) * spots.length);
    return { edge, x: spots[Math.min(at, spots.length - 1)]! };
  });
  const only = ports.length === 1 ? ports[0]! : null;
  if (straight && only && only.edge.to.row === node.row + 1) {
    const x = only.edge.to.x + only.edge.to.w / 2;
    if (x >= node.x + 6 && x <= node.x + node.w - 6) only.x = x;
  }
  return ports;
}

function groupBySource(ports: readonly Port[]): Port[][] {
  const groups = new Map<Node, Port[]>();
  for (const p of ports) groups.set(p.edge.from, [...(groups.get(p.edge.from) ?? []), p]);
  return [...groups.values()];
}

/** A vertical line in the part of a channel where labels are; `half` is its free space. */
interface Line {
  readonly x: number;
  readonly half: number;
}

/** Where a label stands: beside a line at x, or (x is null) in the column. */
interface Spot {
  readonly x: number | null;
  readonly text: WrappedText;
  readonly align: 'left' | 'right';
}

/** A clean place beside the line at `own`, or null. Words are not broken to make one. */
function spotBeside(
  label: string,
  own: number,
  gap: number,
  lines: readonly Line[],
  right: number,
): Spot | null {
  const most = labelWidth(label);
  const word = Math.min(most, longestWord(label, ARROW_FONT_SIZE));
  const others = lines.filter((l) => Math.abs(l.x - own) > 0.5);
  const until = Math.min(right, ...others.filter((l) => l.x > own).map((l) => l.x - l.half));
  const since = Math.max(0, ...others.filter((l) => l.x < own).map((l) => l.x + l.half));
  const wrap = (room: number) =>
    room >= word ? wrapDiagramText(label, Math.min(most, room), ARROW_FONT_SIZE) : null;
  const after = wrap(until - own - gap);
  const before = wrap(own - gap - since);
  if (after && !(before && before.lines < after.lines)) {
    return { x: own + gap, text: after, align: 'left' };
  }
  return before && { x: own - gap - before.w, text: before, align: 'right' };
}

/** Labels on one side of a row. Offsets count from the row. */
class LabelZone {
  readonly labels: { edge: Edge; x: number; y: number; w: number; h: number }[] = [];
  readonly detours = new Map<Edge, { from: number; to: number }>();
  height = 0;

  constructor(
    spots: readonly (readonly [Edge, Spot])[],
    columnX: number,
    /** Detours keep off the arrowheads. */
    firstDetour: number,
  ) {
    for (const [edge, { x, text }] of spots) {
      if (x === null) continue;
      let y = 6;
      for (;;) {
        const hit = this.labels.find(
          (p) =>
            x < p.x + p.w + 4 && p.x < x + text.w + 4 && y < p.y + p.h + 2 && p.y < y + text.h + 2,
        );
        if (!hit) break;
        y = hit.y + hit.h + 2;
      }
      this.labels.push({ edge, x, y, w: text.w, h: text.h });
      this.height = Math.max(this.height, y + text.h);
    }
    for (const [edge, { x, text }] of spots) {
      if (x !== null) continue;
      const from = Math.max(firstDetour, this.height + 6);
      const to = from + text.h + 2 * DETOUR;
      this.detours.set(edge, { from, to });
      this.labels.push({
        edge,
        x: columnX + LABEL_GAP,
        y: from + DETOUR,
        w: text.w,
        h: text.h,
      });
      this.height = to;
    }
  }
}

/** Rows an arrow passes on its way, or null if one channel is enough. */
function laneSpan(e: Edge): { from: number; to: number } | null {
  // Blocks of one row are never linked: an arrow always leads to another layer.
  if (e.to.row === e.from.row + 1) return null;
  // Channel c is above row c.
  const start = e.to.row > e.from.row ? e.from.row + 1 : e.from.row;
  return { from: Math.min(start, e.to.row), to: Math.max(start, e.to.row) };
}

interface Part {
  readonly w: number;
  readonly h: number;
}

function layoutPart(
  nodes: readonly Node[],
  edges: readonly Edge[],
  fullWidth: number,
  arrows: PlacedArrow[],
  /** Width of the labels in the column, 0 without one. */
  columnW = 0,
): Part {
  const width = fullWidth - (columnW > 0 ? LANE / 2 + LABEL_GAP + columnW : 0);
  const layers = layersOf(nodes, edges);
  const plain = edges.filter((e) => e.from !== e.to);

  // Lanes take width from the rows and rows decide which arrows need a lane: grow to a fixpoint.
  const maxLanes = Math.floor(Math.min(width / 4, width - MIN_ROW) / LANE);
  let reserved = 0;
  let rows: Node[][];
  let lanes: { target: Node; from: number; to: number }[];
  let packed: { slots: number[]; count: number };
  for (;;) {
    const avail = Math.floor((width - reserved * LANE) / (2 * GRID)) * 2 * GRID;
    rows = rowsOf(layers, avail);
    const spans = new Map<Node, { target: Node; from: number; to: number }>();
    for (const e of plain) {
      const s = laneSpan(e);
      if (!s) continue;
      const known = spans.get(e.to);
      if (known) {
        known.from = Math.min(known.from, s.from);
        known.to = Math.max(known.to, s.to);
      } else spans.set(e.to, { target: e.to, ...s });
    }
    lanes = [...spans.values()].sort(
      (a, b) => a.to - a.from - (b.to - b.from) || byIndex(a.target, b.target),
    );
    packed = packIntervals(lanes, 1);
    const need = Math.min(maxLanes, packed.count > 0 ? packed.count + 1 : 0);
    if (need <= reserved) {
      placeRows(rows, plain, avail);
      break;
    }
    reserved = need;
  }

  // Even lanes run on the left, odd ones on the right, the shortest closest to the blocks.
  const leftCount = Math.ceil(packed.count / 2);
  const leftSpace = up((reserved * LANE * leftCount) / Math.max(1, packed.count), GRID);
  const rightSpace = Math.max(0, reserved * LANE - leftSpace);
  for (const n of nodes) n.x += leftSpace;
  const bodyRight = Math.max(...nodes.map((n) => n.x + n.w + n.side));
  const laneX = new Map<Node, number>();
  lanes.forEach((lane, i) => {
    const slot = packed.slots[i]!;
    const k = Math.floor(slot / 2) + 1;
    const step = (space: number, count: number) => Math.min(LANE, space / (count + 0.5));
    laneX.set(
      lane.target,
      slot % 2 === 0
        ? leftSpace - k * step(leftSpace, leftCount)
        : bodyRight + k * step(rightSpace, packed.count - leftCount),
    );
  });

  const entry = (n: Node) => n.x + n.w / 2;
  const goal = (e: Edge) => (laneSpan(e) ? laneX.get(e.to)! : entry(e.to));
  const down = new Map<Node, Edge[]>();
  const upward = new Map<Node, Edge[]>();
  for (const e of plain) {
    const side = e.to.row > e.from.row ? down : upward;
    side.set(e.from, [...(side.get(e.from) ?? []), e]);
  }
  const portX = new Map<Edge, number>();
  const portsOf = (row: readonly Node[], side: Map<Node, Edge[]>, phase: number) => {
    const ports = row.flatMap((n) =>
      placePorts(n, side.get(n) ?? [], phase, phase === LEAVE_DOWN, goal),
    );
    for (const p of ports) portX.set(p.edge, p.x);
    return ports;
  };
  const downPorts = rows.map((row) => portsOf(row, down, LEAVE_DOWN));
  const upPorts = rows.map((row) => portsOf(row, upward, LEAVE_UP));
  const entries = rows.map((row) => row.filter((n) => plain.some((e) => e.to === n)).map(entry));

  // Lines beside the labels below row c - 1 and above row c. A lane counts for its whole length.
  const lanesAt = (c: number): Line[] =>
    lanes
      .filter((l) => l.from <= c && c <= l.to)
      .map((l) => ({ x: laneX.get(l.target)!, half: LINE_ROOM }));
  const stem = (p: Port): Line => ({ x: p.x, half: LINE_ROOM });
  const topLines = [...rows, null].map((_, c) => [
    ...(downPorts[c - 1] ?? []).map(stem),
    ...lanesAt(c),
  ]);
  const bottomLines = rows.map((_, c) => [
    ...upPorts[c]!.map(stem),
    ...entries[c]!.map((x) => ({ x, half: HEAD_HALF })),
    ...lanesAt(c),
  ]);
  const columnX = bodyRight + rightSpace + LANE / 2;
  const labelRight = columnW > 0 ? columnX - LINE_ROOM : width;
  const inDegree = new Map<Node, number>();
  for (const e of plain) inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  const topSpots: [Edge, Spot][][] = topLines.map(() => []);
  const bottomSpots: [Edge, Spot][][] = topLines.map(() => []);
  const spots = new Map<Edge, Spot>();
  for (const ports of [...downPorts, ...upPorts].flatMap((row) => groupBySource(row))) {
    const labelled = ports.flatMap(({ edge, x }) => {
      const { label } = edge;
      if (label === null) return [];
      const goesDown = edge.to.row > edge.from.row;
      const lines = goesDown ? topLines[edge.from.row + 1]! : bottomLines[edge.from.row]!;
      return [
        { edge, label, goesDown, atStem: spotBeside(label, x, LABEL_GAP, lines, labelRight) },
      ];
    });
    // Labels of one block stand alike: all at its stems, or all at the targets that allow it.
    const allAtStems = labelled.every((l) => l.atStem);
    for (const { edge, label, goesDown, atStem } of labelled) {
      const target = edge.to;
      const atTarget =
        allAtStems || inDegree.get(target) !== 1
          ? null
          : spotBeside(label, entry(target), HEAD_HALF, bottomLines[target.row]!, labelRight);
      let spot = atTarget ?? atStem;
      if (!spot) {
        if (columnW === 0) {
          const need = plain.map((e) =>
            Math.min(labelWidth(e.label ?? ''), longestLine(e.label ?? '', ARROW_FONT_SIZE)),
          );
          const w = Math.min(Math.floor(fullWidth / 3), Math.ceil(Math.max(44, ...need)));
          return layoutPart(nodes, edges, fullWidth, arrows, w);
        }
        spot = { x: null, text: wrapDiagramText(label, columnW, ARROW_FONT_SIZE), align: 'left' };
      }
      spots.set(edge, spot);
      if (atTarget) bottomSpots[target.row]!.push([edge, spot]);
      else if (goesDown) topSpots[edge.from.row + 1]!.push([edge, spot]);
      else bottomSpots[edge.from.row]!.push([edge, spot]);
    }
  }
  const topZones = topSpots.map((s) => new LabelZone(s, columnX, 6));
  const bottomZones = bottomSpots.map((s) => new LabelZone(s, columnX, 20));

  // Channel c lies above row c: labels of row c - 1, tracks, labels of row c.
  const trackY = new Map<string, number>();
  const labelTop: number[] = [];
  const labelBottom: number[] = [];
  let y = 0;
  for (let c = 0; c <= rows.length; c++) {
    const nets = new Map<Node, number[]>();
    const reach = (target: Node, x: number) => nets.set(target, [...(nets.get(target) ?? []), x]);
    for (const e of plain) {
      const span = laneSpan(e);
      const leaves = e.to.row > e.from.row ? e.from.row + 1 : e.from.row;
      if (leaves === c) reach(e.to, portX.get(e)!);
      if (e.to.row === c) reach(e.to, entry(e.to));
      if (span && (leaves === c || e.to.row === c)) reach(e.to, laneX.get(e.to)!);
    }
    // A straight arrow needs no track.
    const runs = [...nets]
      .map(([target, xs]) => ({ target, from: Math.min(...xs), to: Math.max(...xs) }))
      .filter((r) => r.to > r.from)
      .sort((a, b) => a.to - a.from - (b.to - b.from) || byIndex(a.target, b.target));
    const tracks = packIntervals(runs, 6);

    labelTop[c] = y;
    y += topZones[c]!.height;
    if (nets.size > 0) {
      runs.forEach((r, i) => {
        trackY.set(`${c}:${r.target.index}`, y + CHANNEL_TOP + tracks.slots[i]! * TRACK);
      });
      y += CHANNEL_TOP + Math.max(0, tracks.count - 1) * TRACK;
    }
    y += bottomZones[c]!.height;
    if (nets.size > 0) y += CHANNEL_BOTTOM;
    else if (c > 0 && c < rows.length) y += ROW_GAP;
    labelBottom[c] = y;
    const row = rows[c];
    if (!row) break;
    const h = Math.max(...row.map((n) => Math.max(n.h, n.loopH)));
    for (const n of row) n.y = y + Math.floor((h - n.h) / 2);
    y += h;
  }

  const placedLabels = new Map<Edge, PlacedLabel>();
  const place = (zone: LabelZone, top: (l: { y: number; h: number }) => number) => {
    for (const l of zone.labels) {
      const { text, align } = spots.get(l.edge)!;
      placedLabels.set(l.edge, { x: l.x, y: top(l), w: l.w, h: l.h, text: text.text, align });
    }
  };
  topZones.forEach((zone, c) => place(zone, (l) => labelTop[c]! + l.y));
  bottomZones.forEach((zone, c) => place(zone, (l) => labelBottom[c]! - l.y - l.h));

  const loops = new Map<Node, number>();
  let right = 0;
  for (const e of edges) {
    if (e.from === e.to) {
      const n = e.from;
      const nth = loops.get(n) ?? 0;
      loops.set(n, nth + 1);
      const out = n.x + n.w + LOOP_OUT - Math.min(nth, 2) * 3;
      const t = n.loopTexts[nth] ?? null;
      const before = n.loopTexts.slice(0, nth).reduce((sum, u) => sum + (u ? u.h + 2 : 0), 0);
      const label: PlacedLabel | null = t && {
        x: n.x + n.w + LOOP_OUT + LABEL_GAP,
        y: n.y + Math.floor((n.h - n.loopH) / 2) + 1 + before,
        w: t.w,
        h: t.h,
        text: t.text,
        align: 'left',
      };
      const inset = Math.min(n.h / 2 - 4, 8 + nth * 3);
      arrows[e.index] = {
        points: [
          { x: n.x + n.w, y: n.y + n.h - inset },
          { x: out, y: n.y + n.h - inset },
          { x: out, y: n.y + inset },
          { x: n.x + n.w, y: n.y + inset },
        ],
        label,
      };
      right = Math.max(right, out, label ? label.x + label.w : 0);
      continue;
    }
    const goesDown = e.to.row > e.from.row;
    const x0 = portX.get(e)!;
    const x1 = entry(e.to);
    const start = { x: x0, y: goesDown ? e.from.y + e.from.h : e.from.y };
    const end = { x: x1, y: e.to.y };
    const c = goesDown ? e.from.row + 1 : e.from.row;
    const first = trackY.get(`${c}:${e.to.index}`);
    const last = trackY.get(`${e.to.row}:${e.to.index}`);
    const points: DiagramPoint[] = [start];
    const detour = (goesDown ? topZones : bottomZones)[c]!.detours.get(e);
    if (detour) {
      const at = (d: number) => (goesDown ? labelTop[c]! + d : labelBottom[c]! - d);
      points.push({ x: x0, y: at(detour.from) }, { x: columnX, y: at(detour.from) });
      points.push({ x: columnX, y: at(detour.to) }, { x: x0, y: at(detour.to) });
    }
    if (laneSpan(e)) {
      const lane = laneX.get(e.to)!;
      points.push({ x: x0, y: first! }, { x: lane, y: first! });
      points.push({ x: lane, y: last! }, { x: x1, y: last! });
    } else if (x0 !== x1) points.push({ x: x0, y: last! }, { x: x1, y: last! });
    points.push(end);
    const label = placedLabels.get(e) ?? null;
    arrows[e.index] = { points, label };
    right = Math.max(right, ...points.map((p) => p.x), label ? label.x + label.w : 0);
  }
  right = Math.max(right, bodyRight);
  return { w: right, h: y };
}

/** Lay a diagram out inside `maxWidth` (at least MIN_WIDTH). Same input, same result. */
export function layoutDiagram(
  blocks: readonly DiagramBlock[],
  arrows: readonly DiagramArrow[],
  maxWidth: number,
): DiagramLayout {
  const width = Math.max(MIN_WIDTH, Math.floor(Number.isFinite(maxWidth) ? maxWidth : MIN_WIDTH));
  const nodes = blocks.map((b, i) =>
    makeNode(
      b,
      i,
      width,
      arrows.filter((a) => a.from === b.id && a.to === b.id).map((a) => a.label ?? null),
    ),
  );
  const byId = new Map(blocks.map((b, i) => [b.id, nodes[i]!]));
  const edges: Edge[] = arrows.map((a, index) => {
    const from = byId.get(a.from);
    const to = byId.get(a.to);
    if (!from || !to) throw new Error(`arrow ${index} refers to an unknown block`);
    return { index, from, to, label: a.label ?? null };
  });
  const placed: PlacedArrow[] = [];
  let y = 0;
  let w = 0;
  let x = Infinity;
  for (const part of partsOf(nodes, edges)) {
    const members = new Set(part);
    const own = edges.filter((e) => members.has(e.from));
    if (y > 0) y += PART_GAP;
    const size = layoutPart(part, own, width, placed);
    const top = y;
    for (const n of part) n.y += top;
    for (const e of own) {
      const a = placed[e.index]!;
      placed[e.index] = {
        points: a.points.map((p) => ({ x: p.x, y: p.y + top })),
        label: a.label && { ...a.label, y: a.label.y + top },
      };
    }
    y += size.h;
    w = Math.max(w, size.w);
    for (const n of part) x = Math.min(x, n.x);
    for (const e of own) {
      const a = placed[e.index]!;
      x = Math.min(x, ...a.points.map((p) => p.x), a.label?.x ?? Infinity);
    }
  }
  // Nothing hangs in an empty margin on the left.
  const left = Number.isFinite(x) ? Math.floor(x) : 0;
  return {
    w: Math.ceil(w - left),
    h: Math.ceil(y),
    blocks: nodes.map((n) => ({ x: n.x - left, y: n.y, w: n.w, h: n.h, text: n.text })),
    arrows: placed.map((a) => ({
      points: a.points.map((p) => ({ x: p.x - left, y: p.y })),
      label: a.label && { ...a.label, x: a.label.x - left },
    })),
  };
}
