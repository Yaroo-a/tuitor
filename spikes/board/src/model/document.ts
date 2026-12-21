// Board document: two layers that never mix.
//
// - Tutor layer: contract `BoardElement`s (packages/contracts/src/board.ts). Created only through
//   the `BoardApi`-shaped methods below, validated with the contract's zod schemas. No geometry:
//   layout derives positions (src/tutor/layout.ts).
// - Student layer: pen strokes. Strokes are not primitives (ADR 0004); they carry board
//   coordinates because the student drew them there.
//
// Student eraser and undo/redo operate on the student layer only. The tutor layer is not even
// in their hit set, so «гумка й undo студента не чіпають елементи тютора» holds by construction.
import {
  BoardElement,
  boardApiSchemas,
  primitiveKind,
  type AnswerFramePrimitive,
  type BoardPrimitive,
  type PrimitiveKind,
} from '../../../../packages/contracts/src/board';
import type { InputKind } from '../pen/input';

/** Stroke point: board CSS px + normalised pressure 0..1. */
export type StrokePoint = readonly [x: number, y: number, pressure: number];

export interface Stroke {
  readonly id: string;
  readonly author: 'student';
  readonly input: InputKind;
  /** true when the device gave no usable pressure (mouse, or pen stuck at 0 / 0.5). */
  readonly simulatePressure: boolean;
  /** Base stroke width in CSS px. */
  readonly width: number;
  readonly points: readonly StrokePoint[];
}

type StudentOp =
  | { kind: 'add'; stroke: Stroke }
  | { kind: 'erase'; removed: { stroke: Stroke; index: number }[] };

export class BoardError extends Error {}

export class BoardDocument {
  private readonly tutor = new Map<string, BoardElement>();
  /** Answer frame id → tutor frame it sits next to (contract keeps `parentId: null`). */
  private readonly answerNextTo = new Map<string, string>();
  private strokes: Stroke[] = [];
  private undoStack: StudentOp[] = [];
  private redoStack: StudentOp[] = [];
  private seq = 0;
  private strokeSeq = 0;
  private listeners = new Set<() => void>();
  /** Bumped on every change; cheap change detection for renderers. */
  version = 0;

  // ---- tutor layer (BoardApi semantics) -------------------------------------------------

  /** `BoardApi.add`. Validates the contract input; returns the new id. */
  add(input: unknown): { id: string } {
    const parsed = boardApiSchemas.add.input.parse(input);
    const id = `t${++this.seq}`;
    if ('frameId' in parsed) {
      const parent = this.requireKind(parsed.frameId, 'frame');
      const isAnswer = 'answer' in parsed.element;
      this.putTutor({
        id,
        author: 'tutor',
        parentId: isAnswer ? null : parent.id,
        primitive: parsed.element as BoardPrimitive,
      });
      if (isAnswer) this.answerNextTo.set(id, parent.id);
    } else {
      this.putTutor({ id, author: 'tutor', parentId: null, primitive: parsed.element });
    }
    return { id };
  }

  /** `BoardApi.update`: replaces the primitive, the kind must stay the same. */
  update(input: unknown): { id: string } {
    const parsed = boardApiSchemas.update.input.parse(input);
    const prev = this.tutor.get(parsed.id);
    if (!prev) throw new BoardError(`unknown element ${parsed.id}`);
    const next = parsed.element as BoardPrimitive;
    if (primitiveKind(next) !== primitiveKind(prev.primitive)) {
      throw new BoardError(
        `cannot change kind ${primitiveKind(prev.primitive)} → ${primitiveKind(next)}`,
      );
    }
    this.putTutor({ ...prev, primitive: next });
    return { id: prev.id };
  }

  /** `BoardApi.annotate`. */
  annotate(input: unknown): { id: string } {
    const parsed = boardApiSchemas.annotate.input.parse(input);
    const target = this.tutor.get(parsed.annotate);
    if (!target) throw new BoardError(`unknown annotation target ${parsed.annotate}`);
    const id = `t${++this.seq}`;
    this.putTutor({ id, author: 'tutor', parentId: target.parentId ?? target.id, primitive: parsed });
    return { id };
  }

  tutorElements(): readonly BoardElement[] {
    return [...this.tutor.values()];
  }

  tutorElement(id: string): BoardElement | undefined {
    return this.tutor.get(id);
  }

  answerFrameFor(answerId: string): string | undefined {
    return this.answerNextTo.get(answerId);
  }

  answerPrimitive(id: string): AnswerFramePrimitive | undefined {
    const el = this.tutor.get(id);
    return el && primitiveKind(el.primitive) === 'answer'
      ? (el.primitive as AnswerFramePrimitive)
      : undefined;
  }

  // ---- student layer ----------------------------------------------------------------------

  /** Commits a finished stroke (one undo step). */
  addStroke(stroke: Omit<Stroke, 'id' | 'author'>): Stroke {
    const s: Stroke = { ...stroke, id: `s${++this.strokeSeq}`, author: 'student' };
    this.apply({ kind: 'add', stroke: s });
    this.undoStack.push({ kind: 'add', stroke: s });
    this.redoStack = [];
    return s;
  }

  strokesList(): readonly Stroke[] {
    return this.strokes;
  }

  /** Eraser at a point: removes student strokes within `radius`. Tutor elements are never hit. */
  eraseAt(x: number, y: number, radius: number): string[] {
    const hit = this.strokes.filter((s) => strokeHit(s, x, y, radius)).map((s) => s.id);
    return this.erase(hit);
  }

  /** Erases strokes by id. Ids of tutor elements (or unknown ids) are ignored. */
  erase(ids: readonly string[]): string[] {
    const wanted = new Set(ids);
    const removed = this.strokes
      .map((stroke, index) => ({ stroke, index }))
      .filter(({ stroke }) => wanted.has(stroke.id));
    if (removed.length === 0) return [];
    const op: StudentOp = { kind: 'erase', removed };
    this.apply(op);
    this.undoStack.push(op);
    this.redoStack = [];
    return removed.map((r) => r.stroke.id);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Undoes the last *student* operation. Tutor changes are not in this history. */
  undo(): boolean {
    const op = this.undoStack.pop();
    if (!op) return false;
    this.revert(op);
    this.redoStack.push(op);
    return true;
  }

  redo(): boolean {
    const op = this.redoStack.pop();
    if (!op) return false;
    this.apply(op);
    this.undoStack.push(op);
    return true;
  }

  // ---- serialisation ----------------------------------------------------------------------

  toJSON(): {
    tutor: BoardElement[];
    answerNextTo: Record<string, string>;
    strokes: Stroke[];
  } {
    return {
      tutor: [...this.tutor.values()],
      answerNextTo: Object.fromEntries(this.answerNextTo),
      strokes: [...this.strokes],
    };
  }

  static fromJSON(data: unknown): BoardDocument {
    const d = data as ReturnType<BoardDocument['toJSON']>;
    const doc = new BoardDocument();
    for (const raw of d.tutor) {
      const el = BoardElement.parse(raw);
      doc.tutor.set(el.id, el);
      doc.seq = Math.max(doc.seq, Number(el.id.slice(1)) || 0);
    }
    for (const [a, f] of Object.entries(d.answerNextTo)) doc.answerNextTo.set(a, f);
    doc.strokes = d.strokes.map((s) => ({ ...s, author: 'student' as const }));
    doc.strokeSeq = Math.max(0, ...doc.strokes.map((s) => Number(s.id.slice(1)) || 0));
    return doc;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---- internals --------------------------------------------------------------------------

  private requireKind(id: string, kind: PrimitiveKind): BoardElement {
    const el = this.tutor.get(id);
    if (!el || primitiveKind(el.primitive) !== kind) {
      throw new BoardError(`${id} is not a ${kind}`);
    }
    return el;
  }

  private putTutor(el: BoardElement): void {
    this.tutor.set(el.id, BoardElement.parse(el));
    this.changed();
  }

  private apply(op: StudentOp): void {
    if (op.kind === 'add') this.strokes = [...this.strokes, op.stroke];
    else {
      const gone = new Set(op.removed.map((r) => r.stroke.id));
      this.strokes = this.strokes.filter((s) => !gone.has(s.id));
    }
    this.changed();
  }

  private revert(op: StudentOp): void {
    if (op.kind === 'add') this.strokes = this.strokes.filter((s) => s.id !== op.stroke.id);
    else {
      const next = [...this.strokes];
      for (const { stroke, index } of [...op.removed].sort((a, b) => a.index - b.index)) {
        next.splice(Math.min(index, next.length), 0, stroke);
      }
      this.strokes = next;
    }
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}

/** Distance from (x, y) to the stroke polyline ≤ radius + half the stroke width. */
export function strokeHit(s: Stroke, x: number, y: number, radius: number): boolean {
  const r = radius + s.width / 2;
  const pts = s.points;
  if (pts.length === 1) {
    const p = pts[0]!;
    return Math.hypot(p[0] - x, p[1] - y) <= r;
  }
  for (let i = 1; i < pts.length; i++) {
    if (segmentDistance(pts[i - 1]!, pts[i]!, x, y) <= r) return true;
  }
  return false;
}

function segmentDistance(a: StrokePoint, b: StrokePoint, x: number, y: number): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2));
  return Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y);
}
