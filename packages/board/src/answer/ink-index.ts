// Incremental index of student answer marks per answer frame (BOARD-06, BOARD-16). Excalidraw
// calls `onChange` on every pointer move, so geometry/content is recomputed only for marks whose
// version changed; the rest costs one map lookup per element. Pure: no DOM, no Excalidraw imports.
//
// Bound text (`containerId`, including arrow labels):
// Each entry stores `rawIn` (frames where the element itself is non-excluded, visible, and
// overlaps/enters the frame) and `countedIn` (frames where it actually contributes +1 to `counts`).
// A reverse map `boundByContainer: containerId → Set<textId>` tracks live bound text elements.
// For non-bound elements `countedIn === rawIn`. For bound text, `countedIn` keeps only frames in
// `rawIn` where its container is NOT in `entries` with that frame in `rawIn`. During `update()`,
// any changed/deleted container or changed/added bound text marks only the affected bound text ids
// dirty, and those ids are reconciled once after the loop and deletion pass. That handles any
// update order (container first, text first, or both together) and adds zero work on pointer moves
// for unrelated elements.
import { isTutor } from '../tutor/guard';
import {
  STUDENT_ANSWER_ELEMENT_TYPES,
  isBoundText,
  isStudentAnswerContentInFrame,
  type FrameBounds,
  type SceneElementBounds,
} from './geometry';

export interface RoundnessLike {
  readonly type: number;
  readonly value?: number | undefined;
}

export interface InkElement extends SceneElementBounds {
  readonly version?: number | undefined;
  readonly versionNonce?: number | undefined;
  readonly fillStyle?: string | undefined;
  readonly strokeWidth?: number | undefined;
  readonly strokeStyle?: string | undefined;
  readonly roughness?: number | undefined;
  readonly roundness?: RoundnessLike | null | undefined;
  readonly startArrowhead?: string | null | undefined;
  readonly endArrowhead?: string | null | undefined;
  readonly elbowed?: boolean | undefined;
  readonly pressures?: readonly number[] | undefined;
  readonly simulatePressure?: boolean | undefined;
  readonly fontSize?: number | undefined;
  readonly fontFamily?: number | undefined;
  readonly textAlign?: string | undefined;
  readonly verticalAlign?: string | undefined;
}

interface Entry {
  type: string;
  version: number;
  versionNonce: number;
  // Excalidraw mutates elements in place but replaces `points`/`pressures` when geometry changes.
  points: InkElement['points'];
  pressures: InkElement['pressures'];
  simulatePressure: boolean | undefined;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  frameId: string | null;
  text: string | undefined;
  containerId: string | null | undefined;
  strokeColor: string | undefined;
  backgroundColor: string | undefined;
  fillStyle: string | undefined;
  strokeWidth: number | undefined;
  strokeStyle: string | undefined;
  roughness: number | undefined;
  opacity: number | undefined;
  roundness: RoundnessLike | null | undefined;
  startArrowhead: string | null | undefined;
  endArrowhead: string | null | undefined;
  elbowed: boolean | undefined;
  fontSize: number | undefined;
  fontFamily: number | undefined;
  textAlign: string | undefined;
  verticalAlign: string | undefined;
  /** Answer frames where this element is visible and non-excluded (used for stale tracking). */
  rawIn: readonly string[];
  /** Answer frames where this element currently contributes +1 to `counts`. */
  countedIn: readonly string[];
  seen: number;
}

export interface InkUpdate {
  /**
   * Answer frames holding student answer marks added or edited since the previous update, in scene
   * order (the last one is the newest). Version bumps without a geometry/content/style change
   * (index reassignment after a tutor update), erased marks, and excluded old marks are not
   * reported.
   */
  readonly touched: readonly string[];
  /**
   * Answer frames that lost a non-excluded mark (or bound text content) because the element's own
   * geometry/content/visibility changed or it was deleted/undone since the previous update. Frame
   * moves/resizes and exclusion updates never report `erased`.
   */
  readonly erased: readonly string[];
  /** Whether any frame's counted answer mark total differs from the previous update. */
  readonly changed: boolean;
}

const NONE: readonly string[] = [];

export class InkIndex {
  /** Elements whose frame membership was computed (tests and benchmarks). */
  recomputed = 0;
  private readonly entries = new Map<string, Entry>();
  private readonly boundByContainer = new Map<string, Set<string>>();
  private readonly counts = new Map<string, number>();
  private frames: readonly FrameBounds[] = [];
  private framesKey = '';
  private excludedVersion = 0;
  private generation = 0;

  count(frameId: string): number {
    return this.counts.get(frameId) ?? 0;
  }

  update(
    elements: readonly InkElement[],
    answerFrameIds: ReadonlySet<string>,
    excludedElementIds?: ReadonlyMap<string, ReadonlySet<string>>,
    excludedVersion = 0,
  ): InkUpdate {
    const excludedChanged = excludedVersion !== this.excludedVersion;
    if (excludedChanged) this.excludedVersion = excludedVersion;
    const framesChanged = this.updateFrames(elements, answerFrameIds) || excludedChanged;
    const before = new Map(this.counts);
    const generation = ++this.generation;
    const touched: string[] = [];
    const erasedSet = new Set<string>();
    let dirtyBound: Set<string> | null = null;
    let present = 0;

    for (const el of elements) {
      if (el.isDeleted || isTutor(el) || !STUDENT_ANSWER_ELEMENT_TYPES.has(el.type)) continue;
      present++;
      const version = el.version ?? 0;
      const versionNonce = el.versionNonce ?? 0;
      const prev = this.entries.get(el.id);
      if (prev) {
        prev.seen = generation;
        const sameVersion = prev.version === version && prev.versionNonce === versionNonce;
        if (sameVersion && !framesChanged) continue;
        prev.version = version;
        prev.versionNonce = versionNonce;
        const sameContent = hasSameContent(prev, el);
        if (sameContent && !framesChanged) continue;
        const rawIn = this.classify(el, excludedElementIds);
        const rawChanged = !sameFrameList(prev.rawIn, rawIn);
        if (!sameContent) {
          for (const id of prev.rawIn) {
            if (!rawIn.includes(id)) erasedSet.add(id);
          }
          touched.push(...rawIn);
        }
        const prevBound = isBoundEntry(prev);
        const nextBound = isBoundText(el);
        const containerChanged = prevBound !== nextBound || prev.containerId !== el.containerId;
        if (containerChanged) {
          if (prevBound) this.unlinkBound(el.id, prev.containerId);
          if (nextBound) this.linkBound(el.id, el.containerId);
        }
        prev.rawIn = rawIn;
        if (!sameContent) {
          Object.assign(prev, contentOf(el));
        }
        if (nextBound) {
          if (rawChanged || containerChanged || framesChanged) {
            dirtyBound = addDirty(dirtyBound, el.id);
          }
        } else {
          this.move(prev.countedIn, rawIn);
          prev.countedIn = rawIn;
          if (rawChanged || framesChanged) {
            dirtyBound = this.markBoundDirty(dirtyBound, el.id);
          }
        }
        continue;
      }

      const rawIn = this.classify(el, excludedElementIds);
      const bound = isBoundText(el);
      touched.push(...rawIn);
      const entry: Entry = {
        ...contentOf(el),
        version,
        versionNonce,
        rawIn,
        countedIn: bound ? NONE : rawIn,
        seen: generation,
      };
      this.entries.set(el.id, entry);
      if (bound) {
        this.linkBound(el.id, el.containerId);
        if (rawIn.length > 0) dirtyBound = addDirty(dirtyBound, el.id);
      } else {
        this.move(NONE, rawIn);
        if (rawIn.length > 0) dirtyBound = this.markBoundDirty(dirtyBound, el.id);
      }
    }

    // Erased, undone or removed marks.
    if (this.entries.size !== present) {
      for (const [id, entry] of this.entries) {
        if (entry.seen === generation) continue;
        for (const frameId of entry.rawIn) erasedSet.add(frameId);
        this.move(entry.countedIn, NONE);
        if (isBoundEntry(entry)) {
          this.unlinkBound(id, entry.containerId);
        } else if (entry.rawIn.length > 0) {
          dirtyBound = this.markBoundDirty(dirtyBound, id);
        }
        this.entries.delete(id);
      }
    }

    if (dirtyBound !== null) {
      for (const boundId of dirtyBound) {
        const entry = this.entries.get(boundId);
        if (!entry || !isBoundEntry(entry)) continue;
        const nextCountedIn = this.computeBoundCountedIn(entry);
        if (!sameFrameList(entry.countedIn, nextCountedIn)) {
          this.move(entry.countedIn, nextCountedIn);
          entry.countedIn = nextCountedIn;
        }
      }
    }

    let changed = before.size !== this.counts.size;
    if (!changed) {
      for (const [id, n] of this.counts) {
        if (before.get(id) !== n) {
          changed = true;
          break;
        }
      }
    }
    return { touched, erased: erasedSet.size > 0 ? [...erasedSet] : NONE, changed };
  }

  private updateFrames(elements: readonly InkElement[], ids: ReadonlySet<string>): boolean {
    const frames: FrameBounds[] = [];
    let key = '';
    if (ids.size > 0) {
      for (const el of elements) {
        if (el.type !== 'frame' || el.isDeleted || !ids.has(el.id)) continue;
        frames.push({ id: el.id, x: el.x, y: el.y, width: el.width, height: el.height });
        key += `${el.id}:${el.x},${el.y},${el.width},${el.height};`;
      }
    }
    if (key === this.framesKey) return false;
    this.framesKey = key;
    this.frames = frames;
    for (const id of [...this.counts.keys()]) {
      if (!ids.has(id)) this.counts.delete(id);
    }
    return true;
  }

  private classify(
    el: InkElement,
    excludedElementIds?: ReadonlyMap<string, ReadonlySet<string>>,
  ): readonly string[] {
    let rawIn: string[] | null = null;
    for (const frame of this.frames) {
      if (excludedElementIds?.get(frame.id)?.has(el.id)) continue;
      if (!isStudentAnswerContentInFrame(el, frame)) continue;
      (rawIn ??= []).push(frame.id);
    }
    return rawIn ?? NONE;
  }

  private linkBound(textId: string, containerId: string | null | undefined): void {
    if (containerId === null || containerId === undefined) return;
    let set = this.boundByContainer.get(containerId);
    if (!set) {
      set = new Set<string>();
      this.boundByContainer.set(containerId, set);
    }
    set.add(textId);
  }

  private unlinkBound(textId: string, containerId: string | null | undefined): void {
    if (containerId === null || containerId === undefined) return;
    const set = this.boundByContainer.get(containerId);
    if (!set) return;
    set.delete(textId);
    if (set.size === 0) this.boundByContainer.delete(containerId);
  }

  private markBoundDirty(dirty: Set<string> | null, containerId: string): Set<string> | null {
    const set = this.boundByContainer.get(containerId);
    if (!set) return dirty;
    const target = dirty ?? new Set<string>();
    for (const boundId of set) target.add(boundId);
    return target;
  }

  private computeBoundCountedIn(entry: Entry): readonly string[] {
    if (entry.rawIn.length === 0) return NONE;
    const containerId = entry.containerId;
    if (containerId === null || containerId === undefined) return entry.rawIn;
    const container = this.entries.get(containerId);
    if (!container || container.rawIn.length === 0) return entry.rawIn;
    let filtered: string[] | null = null;
    for (let i = 0; i < entry.rawIn.length; i++) {
      const frameId = entry.rawIn[i];
      if (frameId === undefined) continue;
      if (container.rawIn.includes(frameId)) {
        if (filtered === null) filtered = entry.rawIn.slice(0, i);
      } else if (filtered !== null) {
        filtered.push(frameId);
      }
    }
    if (filtered === null) return entry.rawIn;
    return filtered.length > 0 ? filtered : NONE;
  }

  private move(from: readonly string[], to: readonly string[]): void {
    for (const id of from) {
      const n = (this.counts.get(id) ?? 0) - 1;
      if (n > 0) this.counts.set(id, n);
      else this.counts.delete(id);
    }
    for (const id of to) this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
  }
}

function isBoundEntry(entry: Entry): boolean {
  return entry.type === 'text' && entry.containerId !== null && entry.containerId !== undefined;
}

function addDirty(dirty: Set<string> | null, id: string): Set<string> {
  const target = dirty ?? new Set<string>();
  target.add(id);
  return target;
}

function sameFrameList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameRoundness(
  a: RoundnessLike | null | undefined,
  b: RoundnessLike | null | undefined,
): boolean {
  if (a === b) return true;
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  return a.type === b.type && a.value === b.value;
}

function cloneRoundness(r: RoundnessLike | null | undefined): RoundnessLike | null | undefined {
  if (r === null || r === undefined) return r;
  return r.value === undefined ? { type: r.type } : { type: r.type, value: r.value };
}

function hasSameContent(prev: Entry, el: InkElement): boolean {
  return (
    prev.type === el.type &&
    prev.points === el.points &&
    prev.pressures === el.pressures &&
    prev.simulatePressure === el.simulatePressure &&
    prev.x === el.x &&
    prev.y === el.y &&
    prev.width === el.width &&
    prev.height === el.height &&
    prev.angle === (el.angle ?? 0) &&
    prev.frameId === el.frameId &&
    prev.text === el.text &&
    prev.containerId === el.containerId &&
    prev.strokeColor === el.strokeColor &&
    prev.backgroundColor === el.backgroundColor &&
    prev.fillStyle === el.fillStyle &&
    prev.strokeWidth === el.strokeWidth &&
    prev.strokeStyle === el.strokeStyle &&
    prev.roughness === el.roughness &&
    (prev.opacity ?? 100) === (el.opacity ?? 100) &&
    sameRoundness(prev.roundness, el.roundness) &&
    prev.startArrowhead === el.startArrowhead &&
    prev.endArrowhead === el.endArrowhead &&
    prev.elbowed === el.elbowed &&
    prev.fontSize === el.fontSize &&
    prev.fontFamily === el.fontFamily &&
    prev.textAlign === el.textAlign &&
    prev.verticalAlign === el.verticalAlign
  );
}

function contentOf(el: InkElement) {
  return {
    type: el.type,
    points: el.points,
    pressures: el.pressures,
    simulatePressure: el.simulatePressure,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    angle: el.angle ?? 0,
    frameId: el.frameId,
    text: el.text,
    containerId: el.containerId,
    strokeColor: el.strokeColor,
    backgroundColor: el.backgroundColor,
    fillStyle: el.fillStyle,
    strokeWidth: el.strokeWidth,
    strokeStyle: el.strokeStyle,
    roughness: el.roughness,
    opacity: el.opacity,
    roundness: cloneRoundness(el.roundness),
    startArrowhead: el.startArrowhead,
    endArrowhead: el.endArrowhead,
    elbowed: el.elbowed,
    fontSize: el.fontSize,
    fontFamily: el.fontFamily,
    textAlign: el.textAlign,
    verticalAlign: el.verticalAlign,
  };
}
