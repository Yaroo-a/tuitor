// Incremental index of student answer marks per answer frame (BOARD-06, BOARD-16). Excalidraw
// calls `onChange` on every pointer move, so geometry/content is recomputed only for marks whose
// version changed; the rest costs one map lookup per element. Pure: no DOM, no Excalidraw imports.
import { isTutor } from '../tutor/guard';
import {
  STUDENT_ANSWER_ELEMENT_TYPES,
  isBoundText,
  isStudentAnswerContentInFrame,
  type FrameBounds,
  type SceneElementBounds,
} from './geometry';

export interface InkElement extends SceneElementBounds {
  readonly version?: number | undefined;
  readonly versionNonce?: number | undefined;
  readonly strokeColor?: string | undefined;
  readonly backgroundColor?: string | undefined;
  readonly fillStyle?: string | undefined;
  readonly strokeWidth?: number | undefined;
  readonly strokeStyle?: string | undefined;
}

interface Entry {
  version: number;
  versionNonce: number;
  // Excalidraw mutates elements in place but replaces `points` when a stroke/line/arrow changes.
  points: InkElement['points'];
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
  /** Answer frames where this element counts toward the freehand answer count. */
  countedIn: readonly string[];
  /** Answer frames affected when this element changes (includes bound text). */
  touchedIn: readonly string[];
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
   * geometry/content changed or it was deleted/undone since the previous update. Frame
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
        const sameContent =
          prev.points === el.points &&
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
          prev.strokeStyle === el.strokeStyle;
        if (sameContent && !framesChanged) continue;
        const { countedIn, touchedIn } = this.classify(el, excludedElementIds);
        if (!sameContent) {
          for (const id of prev.touchedIn) {
            if (!touchedIn.includes(id)) erasedSet.add(id);
          }
        }
        this.move(prev.countedIn, countedIn);
        prev.countedIn = countedIn;
        prev.touchedIn = touchedIn;
        if (!sameContent) {
          touched.push(...touchedIn);
          Object.assign(prev, contentOf(el));
        }
        continue;
      }
      const { countedIn, touchedIn } = this.classify(el, excludedElementIds);
      this.move(NONE, countedIn);
      touched.push(...touchedIn);
      this.entries.set(el.id, {
        ...contentOf(el),
        version,
        versionNonce,
        countedIn,
        touchedIn,
        seen: generation,
      });
    }
    // Erased, undone or removed marks.
    if (this.entries.size !== present) {
      for (const [id, entry] of this.entries) {
        if (entry.seen === generation) continue;
        for (const frameId of entry.touchedIn) erasedSet.add(frameId);
        this.move(entry.countedIn, NONE);
        this.entries.delete(id);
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
  ): { countedIn: readonly string[]; touchedIn: readonly string[] } {
    const bound = isBoundText(el);
    let countedIn: string[] | null = null;
    let touchedIn: string[] | null = null;
    for (const frame of this.frames) {
      if (excludedElementIds?.get(frame.id)?.has(el.id)) continue;
      if (!isStudentAnswerContentInFrame(el, frame)) continue;
      if (!bound) {
        (countedIn ??= []).push(frame.id);
        touchedIn = countedIn;
      } else {
        (touchedIn ??= []).push(frame.id);
      }
    }
    return { countedIn: countedIn ?? NONE, touchedIn: touchedIn ?? NONE };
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

function contentOf(el: InkElement) {
  return {
    points: el.points,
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
  };
}
