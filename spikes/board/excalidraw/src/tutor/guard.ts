// Tutor-layer guard. Excalidraw itself already keeps tutor elements out of the student's way:
// they are `locked` (no selection, eraser skips them) and are written with
// `captureUpdate: NEVER` (not in the undo stack). The guard closes the remaining holes — the
// "Unlock all" context-menu action, a stray `updateScene` from student-side code, a paste over
// an id — by restoring the tutor's canonical copy of every tutor element whenever the scene
// diverges. Pure function over plain objects, so it is unit-tested without a DOM.

/** The fields of an Excalidraw element the guard looks at. */
export interface GuardedElement {
  id: string;
  version: number;
  isDeleted: boolean;
  locked: boolean;
  customData?: Record<string, unknown> | undefined;
}

export const isTutor = (e: { customData?: Record<string, unknown> | undefined }): boolean =>
  e.customData?.author === 'tutor';

export interface GuardResult<E extends GuardedElement> {
  /** Scene to apply (with `captureUpdate: NEVER`), or null when nothing was touched. */
  scene: E[] | null;
  /** Ids of tutor elements that were restored. */
  restored: string[];
}

/**
 * Compare the scene with the canonical tutor elements. A tutor element is "touched" when it is
 * missing, deleted, unlocked or its version differs from the canonical one. Restored elements
 * get a version above anything seen so Excalidraw's reconciliation keeps them.
 */
export function guardTutor<E extends GuardedElement>(
  scene: readonly E[],
  canonical: ReadonlyMap<string, E>,
): GuardResult<E> {
  const restored: string[] = [];
  const seen = new Set<string>();
  const next = scene.map((e) => {
    const c = canonical.get(e.id);
    if (!c) {
      // A non-tutor element that claims to be tutor (e.g. pasted copy): strip the claim.
      if (isTutor(e)) {
        restored.push(e.id);
        return { ...e, customData: { ...e.customData, author: 'student' }, version: e.version + 1 };
      }
      return e;
    }
    seen.add(e.id);
    if (!e.isDeleted && e.locked && e.version === c.version) return e;
    restored.push(e.id);
    return { ...c, version: Math.max(e.version, c.version) + 1 };
  });
  for (const [id, c] of canonical) {
    if (!seen.has(id)) {
      restored.push(id);
      next.push(c);
    }
  }
  return { scene: restored.length ? next : null, restored };
}
