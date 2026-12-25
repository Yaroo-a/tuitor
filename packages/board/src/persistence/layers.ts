// Splitting the scene into what a save stores and putting both layers back in order (BOARD-12).
import { isTutor } from '../tutor/guard';
import { StudentElement, StudentFile, type SavedBoard } from './format';

interface SceneElementLike {
  readonly id: string;
  readonly type: string;
  readonly isDeleted: boolean;
  readonly version: number;
  readonly versionNonce: number;
  readonly seed: number;
  readonly fileId?: string | null;
  readonly customData?: Record<string, unknown> | undefined;
}

export interface SavedLayers {
  readonly student: SavedBoard['student'];
  readonly order: SavedBoard['order'];
  /**
   * Ids left out because they could not be read back: a shape still being started, a web embed,
   * broken geometry. One such element must not make the whole save unreadable.
   */
  readonly skipped: string[];
}

/**
 * Student elements as independent copies (Excalidraw mutates its own in place) without the
 * fractional `index`: Excalidraw assigns a new one from the order. Deleted elements are dropped,
 * they only matter to the undo history, which is not saved.
 */
export function splitLayers(
  scene: readonly SceneElementLike[],
  files: Readonly<Record<string, unknown>>,
  tutorIds: ReadonlySet<string>,
): SavedLayers {
  const elements: StudentElement[] = [];
  const savedFiles = new Map<string, StudentFile>();
  const order: (string | number)[] = [];
  const skipped: string[] = [];
  for (const e of scene) {
    if (e.isDeleted) continue;
    if (isTutor(e)) {
      if (tutorIds.has(e.id)) order.push(e.id);
      continue;
    }
    const parsed = StudentElement.safeParse(e);
    if (!parsed.success) {
      skipped.push(e.id);
      continue;
    }
    const copy = structuredClone(parsed.data);
    delete copy.index;
    elements.push(copy);
    const last = order.at(-1);
    if (typeof last === 'number') order[order.length - 1] = last + 1;
    else order.push(1);
    if (copy.type === 'image' && !savedFiles.has(copy.fileId)) {
      const file = StudentFile.safeParse(files[copy.fileId]);
      if (file.success) savedFiles.set(copy.fileId, structuredClone(file.data));
    }
  }
  return { student: { elements, files: [...savedFiles.values()] }, order, skipped };
}

/**
 * Both layers in the saved order. Tutor parts the save does not know (the catalogue gained a
 * label since) go to the bottom, as new tutor elements always do; parts that are gone are skipped.
 */
export function mergeLayers<T extends { readonly id: string }>(
  tutor: readonly T[],
  student: readonly T[],
  order: SavedBoard['order'],
): T[] {
  const rest = new Map(tutor.map((e) => [e.id, e]));
  const merged: T[] = [];
  let next = 0;
  for (const entry of order) {
    if (typeof entry === 'number') {
      merged.push(...student.slice(next, next + entry));
      next += entry;
      continue;
    }
    const el = rest.get(entry);
    if (!el) continue;
    merged.push(el);
    rest.delete(entry);
  }
  return [...rest.values(), ...merged];
}

/**
 * Changes with every edit of the student layer and every reordering, but not with a frame of a
 * curve animation (a rebuilt tutor element gets a new seed, a moved one keeps it).
 */
export function sceneStamp(scene: readonly SceneElementLike[]): number {
  let h = 0x811c9dc5;
  for (const e of scene) {
    if (e.isDeleted) continue;
    const part = isTutor(e) ? e.seed : e.versionNonce ^ Math.imul(e.version, 0x9e3779b1);
    h = Math.imul(h ^ part, 0x01000193);
  }
  return h;
}
