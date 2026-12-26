// The tutor's document: contract `BoardElement`s in insertion order. This is the source of truth
// of the tutor layer — Excalidraw elements are derived from it (scene.ts), never the other way
// round. Inputs here are already validated by the contract schemas (api.ts does that at the
// boundary); this class enforces the board-level rules: which primitives are supported, which
// frame an element belongs to, one answer frame per tutor frame, no change of kind on update.
import {
  primitiveKind,
  type AddElementInput,
  type BoardElement,
  type BoardPrimitive,
  type PrimitiveKind,
  type UpdateElementInput,
} from '@tutor/contracts';
import { BoardApiError } from '../errors';

/** Primitives rendered by this version of the board. The rest arrive with BOARD-04+. */
export const SUPPORTED_KINDS: readonly PrimitiveKind[] = [
  'frame',
  'text',
  'curve',
  'diagram',
  'answer',
];

export const isSupportedKind = (k: PrimitiveKind): boolean => SUPPORTED_KINDS.includes(k);

export function assertSupported(p: BoardPrimitive): PrimitiveKind {
  const kind = primitiveKind(p);
  if (!isSupportedKind(kind)) {
    throw new BoardApiError(
      'unsupported_primitive',
      `primitive "${kind}" is not supported by the board yet (supported: ${SUPPORTED_KINDS.join(', ')})`,
      { kind, supported: SUPPORTED_KINDS },
    );
  }
  if ('diagram' in p && p.diagram === 'mermaid') {
    throw new BoardApiError(
      'unsupported_primitive',
      'Mermaid diagrams are not supported by the board yet: send {"diagram":"blocks"} instead',
      { kind, diagram: 'mermaid' },
    );
  }
  return kind;
}

export class TutorDocument {
  private readonly elements: BoardElement[] = [];
  private seq = 0;

  list(): readonly BoardElement[] {
    return this.elements;
  }

  get(id: string): BoardElement | undefined {
    return this.elements.find((e) => e.id === id);
  }

  kindOf(id: string): PrimitiveKind | undefined {
    const el = this.get(id);
    return el ? primitiveKind(el.primitive) : undefined;
  }

  /** Answer frame of a tutor frame, if any. */
  answerOf(frameId: string): BoardElement | undefined {
    return this.elements.find(
      (e) => e.parentId === frameId && primitiveKind(e.primitive) === 'answer',
    );
  }

  /** Add a validated element; returns the stored element (with its new id). */
  add(input: AddElementInput): BoardElement {
    assertSupported(input.element);
    let parentId: string | null = null;
    if ('frameId' in input) {
      if (this.kindOf(input.frameId) !== 'frame') {
        throw new BoardApiError('not_found', `no tutor frame "${input.frameId}"`, {
          frameId: input.frameId,
        });
      }
      if (primitiveKind(input.element) === 'answer' && this.answerOf(input.frameId)) {
        throw new BoardApiError(
          'conflict',
          `frame "${input.frameId}" already has an answer frame "${this.answerOf(input.frameId)!.id}"`,
          { frameId: input.frameId },
        );
      }
      parentId = input.frameId;
    }
    let id: string;
    do id = `t${++this.seq}`;
    while (this.get(id));
    // parentId of an answer frame = the tutor frame it stands next to (ADR 0005, CONTRACT-06).
    const el: BoardElement = { id, author: 'tutor', parentId, primitive: input.element };
    this.elements.push(el);
    return el;
  }

  /** Replace the primitive of an element; the kind must stay the same. Returns the old one. */
  update(input: UpdateElementInput): { before: BoardElement; after: BoardElement } {
    const i = this.elements.findIndex((e) => e.id === input.id);
    const before = this.elements[i];
    if (!before) throw new BoardApiError('not_found', `no element "${input.id}"`, { id: input.id });
    const from = primitiveKind(before.primitive);
    const to = primitiveKind(input.element);
    if (from !== to) {
      throw new BoardApiError(
        'kind_mismatch',
        `cannot change "${input.id}" from ${from} to ${to}`,
        {
          id: input.id,
          from,
          to,
        },
      );
    }
    assertSupported(input.element);
    const after: BoardElement = { ...before, primitive: input.element };
    this.elements[i] = after;
    return { before, after };
  }

  /** Remove all tutor elements (keeps the id sequence monotonic to avoid colliding with old ids). */
  clear(): void {
    this.elements.length = 0;
  }

  /** Last id number given out (saved with the board, see `load`). */
  get lastSeq(): number {
    return this.seq;
  }

  /** Replace the document with saved, already validated elements. */
  load(elements: readonly BoardElement[], seq: number): void {
    this.elements.length = 0;
    for (const el of elements) this.elements.push(el);
    this.seq = seq;
  }

  /** Undo an `add` or `update` whose rendering failed (keeps the document consistent). */
  revert(change: { added: BoardElement } | { before: BoardElement }): void {
    if ('added' in change) {
      const i = this.elements.findIndex((e) => e.id === change.added.id);
      if (i >= 0) this.elements.splice(i, 1);
    } else {
      const i = this.elements.findIndex((e) => e.id === change.before.id);
      if (i >= 0) this.elements[i] = change.before;
    }
  }
}
