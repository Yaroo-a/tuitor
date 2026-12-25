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

/** Collaboration bookkeeping Excalidraw rewrites whenever a scene is loaded: noise in a save. */
const RENEWED_FIELDS = { index: null, version: 1, versionNonce: 0, updated: 1 } as const;

export interface SavedLayers {
  /** JSON text of `SavedBoard['student']`. */
  readonly studentJson: string;
  readonly order: SavedBoard['order'];
  readonly studentIds: ReadonlySet<string>;
  /**
   * Ids left out because they could not be read back: a shape still being started, a web embed,
   * broken geometry. One such element must not make the whole save unreadable.
   */
  readonly skipped: string[];
}

/**
 * Writes the student layer as JSON text. A save runs on the drawing thread every few seconds, so
 * the text of everything that has not changed is kept: per element (an edit bumps its version) and
 * per point list, because the board copies all elements, but not their points, on every tutor
 * command. A lesson of 2000 strokes is saved in a few milliseconds instead of half a second.
 */
export class StudentLayerWriter {
  private readonly elements = new WeakMap<object, { version: number; json: string | null }>();
  private readonly lists = new WeakMap<object, { length: number; json: string }>();
  private readonly files = new WeakMap<object, string | null>();

  /** Deleted elements are dropped: they only matter to the undo history, which is not saved. */
  write(
    scene: readonly SceneElementLike[],
    files: Readonly<Record<string, unknown>>,
    tutorIds: ReadonlySet<string>,
  ): SavedLayers {
    const elements: string[] = [];
    const studentIds = new Set<string>();
    const savedFiles = new Map<string, string>();
    const order: (string | number)[] = [];
    const skipped: string[] = [];
    for (const e of scene) {
      if (e.isDeleted) continue;
      if (isTutor(e)) {
        if (tutorIds.has(e.id)) order.push(e.id);
        continue;
      }
      const json = this.elementJson(e);
      if (json === null) {
        skipped.push(e.id);
        continue;
      }
      elements.push(json);
      studentIds.add(e.id);
      const last = order.at(-1);
      if (typeof last === 'number') order[order.length - 1] = last + 1;
      else order.push(1);
      if (typeof e.fileId === 'string' && !savedFiles.has(e.fileId)) {
        const file = this.fileJson(files[e.fileId]);
        if (file !== null) savedFiles.set(e.fileId, file);
      }
    }
    return {
      studentJson: `{"elements":[${elements.join(',')}],"files":[${[...savedFiles.values()].join(',')}]}`,
      order,
      studentIds,
      skipped,
    };
  }

  private elementJson(e: SceneElementLike): string | null {
    const known = this.elements.get(e);
    if (known?.version === e.version) return known.json;
    let json: string | null = null;
    if (StudentElement.safeParse(e).success) {
      const rest: Record<string, unknown> = { ...e };
      for (const field of Object.keys(RENEWED_FIELDS)) delete rest[field];
      let lists = '';
      for (const field of ['points', 'pressures']) {
        const list = rest[field];
        if (!Array.isArray(list)) continue;
        delete rest[field];
        lists += `,"${field}":${this.listJson(list)}`;
      }
      json = `${JSON.stringify(rest).slice(0, -1)}${lists}}`;
    }
    this.elements.set(e, { version: e.version, json });
    return json;
  }

  private listJson(list: readonly unknown[]): string {
    const known = this.lists.get(list);
    if (known?.length === list.length) return known.json;
    const json = JSON.stringify(list);
    this.lists.set(list, { length: list.length, json });
    return json;
  }

  private fileJson(file: unknown): string | null {
    if (typeof file !== 'object' || file === null) return null;
    let json = this.files.get(file);
    if (json === undefined) {
      json = StudentFile.safeParse(file).success ? JSON.stringify(file) : null;
      this.files.set(file, json);
    }
    return json;
  }
}

/** Saved student elements as Excalidraw expects them in a scene. */
export const reviveStudent = (elements: SavedBoard['student']['elements']) =>
  elements.map((e) => ({ ...e, ...RENEWED_FIELDS }));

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
 * curve animation: a tutor element counts by its seed, which belongs to its id.
 */
export function sceneStamp(scene: readonly SceneElementLike[]): number {
  let h = 0x811c9dc5;
  for (const e of scene) {
    if (e.isDeleted) continue;
    const edit = isTutor(e) ? 0 : e.versionNonce ^ Math.imul(e.version, 0x9e3779b1);
    h = Math.imul(h ^ e.seed ^ edit, 0x01000193);
  }
  return h;
}
