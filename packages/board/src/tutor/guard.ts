// Tutor-layer guard. Excalidraw already keeps tutor elements out of the student's way: they are
// `locked` (no selection, the eraser and Ctrl+A skip them) and written with
// `captureUpdate: NEVER` (not in the undo stack). The guard closes the remaining holes — the
// "Unlock all" context-menu action, "Clear canvas", a stray `updateScene` from student-side code,
// a paste that forges `customData.author` — by restoring the tutor's canonical copy of a tutor
// element whenever the scene diverges from it *semantically*.
//
// Semantic, not by `version`: Excalidraw bumps versions for harmless reasons (text re-measured
// after a font loads, image status, bound elements, z-index repair), and a version-based guard
// would fight those forever. What counts is what the student sees and what the frame snapshot
// contains: type, geometry, content, style, frame membership, locked/deleted, authorship.
// Pure functions over plain objects, unit-tested without a DOM.

/** The fields of an Excalidraw element the guard reads (all optional except identity). */
export interface GuardedElement {
  id: string;
  type: string;
  version: number;
  isDeleted: boolean;
  locked: boolean;
  customData?: Record<string, unknown> | undefined;
}

export const isTutor = (e: { customData?: Record<string, unknown> | undefined }): boolean =>
  e.customData?.author === 'tutor';

/** Fields that define how a tutor element looks and where it is. */
const COMMON = [
  'type',
  'x',
  'y',
  'angle',
  'isDeleted',
  'locked',
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
  'frameId',
  'groupIds',
  'link',
] as const;
/** Text boxes are re-measured by Excalidraw when fonts load: their size is not semantic. */
const SIZED = ['width', 'height'] as const;
const BY_TYPE: Record<string, readonly string[]> = {
  text: [
    'text',
    'originalText',
    'fontSize',
    'fontFamily',
    'textAlign',
    'verticalAlign',
    'containerId',
  ],
  image: [...SIZED, 'fileId', 'scale', 'crop'],
  frame: [...SIZED, 'name'],
  line: [...SIZED, 'points'],
  arrow: [...SIZED, 'points'],
  freedraw: [...SIZED, 'points', 'pressures'],
};

/** Canonical JSON of the semantic fields of an element (stable key order). */
export function semanticKey(e: GuardedElement): string {
  const r = e as unknown as Record<string, unknown>;
  const fields = [...COMMON, ...(BY_TYPE[e.type] ?? SIZED)];
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f] = r[f] ?? null;
  out.author = e.customData?.author ?? null;
  out.boardId = e.customData?.boardId ?? null;
  out.part = e.customData?.part ?? null;
  return JSON.stringify(out);
}

export const sameSemantics = (a: GuardedElement, b: GuardedElement): boolean =>
  semanticKey(a) === semanticKey(b);

export interface GuardResult<E extends GuardedElement> {
  /** Scene to apply (with `captureUpdate: NEVER`), or null when no tutor element was touched. */
  scene: E[] | null;
  /** Ids of tutor elements that were restored (or forged claims that were stripped). */
  restored: string[];
  /**
   * Tutor elements whose version moved but whose semantics did not (e.g. a text re-measured
   * after a font load): the caller adopts them as the new canonical copy.
   */
  adopted: E[];
}

/**
 * Compare the scene with the canonical tutor elements. A tutor element is "touched" when it is
 * missing or any semantic field differs from the canonical copy (deleted, unlocked, moved,
 * resized, restyled, retexted, moved to another frame). Restored elements get a version above
 * anything seen, so Excalidraw's reconciliation keeps them.
 */
export function guardTutor<E extends GuardedElement>(
  scene: readonly E[],
  canonical: ReadonlyMap<string, E>,
): GuardResult<E> {
  const restored: string[] = [];
  const adopted: E[] = [];
  const seen = new Set<string>();
  const next = scene.map((e) => {
    const c = canonical.get(e.id);
    if (!c) {
      // A non-tutor element that claims to be tutor (e.g. a pasted copy): strip the claim.
      if (isTutor(e)) {
        restored.push(e.id);
        return { ...e, customData: { ...e.customData, author: 'student' }, version: e.version + 1 };
      }
      return e;
    }
    seen.add(e.id);
    if (e === c) return e;
    if (sameSemantics(e, c)) {
      if (e.version !== c.version) adopted.push(e);
      return e;
    }
    restored.push(e.id);
    return { ...c, version: Math.max(e.version, c.version) + 1 };
  });
  for (const [id, c] of canonical) {
    if (!seen.has(id)) {
      restored.push(id);
      next.push(c);
    }
  }
  return { scene: restored.length ? next : null, restored, adopted };
}
