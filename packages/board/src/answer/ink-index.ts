// Incremental index of student ink per answer frame (BOARD-06). Excalidraw calls `onChange` on
// every pointer move, so geometry is recomputed only for strokes whose geometry changed; the
// rest costs one map lookup per element. Pure: no DOM, no Excalidraw imports.
import { isTutor } from '../tutor/guard';
import { isStudentStrokeInFrame, type FrameBounds, type SceneElementBounds } from './geometry';

export interface InkElement extends SceneElementBounds {
  readonly version?: number | undefined;
  readonly versionNonce?: number | undefined;
}

interface Entry {
  version: number;
  versionNonce: number;
  // Excalidraw mutates elements in place but replaces `points` whenever the stroke changes.
  points: InkElement['points'];
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  frameId: string | null;
  /** Answer frames holding ink of this stroke. */
  inside: readonly string[];
  seen: number;
}

export interface InkUpdate {
  /**
   * Answer frames holding ink of the strokes drawn or edited since the previous update, in scene
   * order (the last one is the newest). Version bumps without a geometry change (index
   * reassignment after a tutor update), erased strokes, and excluded old strokes are not reported.
   */
  readonly touched: readonly string[];
  /**
   * Answer frames that lost ink of a non-excluded stroke (erased, undone, or moved out) since the
   * previous update. Excluded strokes dropped during a question reset are not reported here.
   */
  readonly erased: readonly string[];
  /** Whether any frame's stroke count differs from the previous update. */
  readonly changed: boolean;
}

const NONE: readonly string[] = [];

export class InkIndex {
  /** Strokes whose frame membership was computed (tests and benchmarks). */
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
    excludedStrokeIds?: ReadonlyMap<string, ReadonlySet<string>>,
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
      if (el.type !== 'freedraw' || el.isDeleted || isTutor(el)) continue;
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
        const sameGeometry =
          prev.points === el.points &&
          prev.x === el.x &&
          prev.y === el.y &&
          prev.width === el.width &&
          prev.height === el.height &&
          prev.angle === (el.angle ?? 0) &&
          prev.frameId === el.frameId;
        if (sameGeometry && !framesChanged) continue;
        const inside = this.framesWithInk(el, excludedStrokeIds);
        if (!excludedChanged) {
          for (const id of prev.inside) {
            if (!inside.includes(id)) erasedSet.add(id);
          }
        }
        this.move(prev.inside, inside);
        prev.inside = inside;
        if (!sameGeometry) {
          touched.push(...inside);
          Object.assign(prev, geometryOf(el));
        }
        continue;
      }
      const inside = this.framesWithInk(el, excludedStrokeIds);
      this.move(NONE, inside);
      touched.push(...inside);
      this.entries.set(el.id, {
        ...geometryOf(el),
        version,
        versionNonce,
        inside,
        seen: generation,
      });
    }
    // Erased, undone or removed strokes.
    if (this.entries.size !== present) {
      for (const [id, entry] of this.entries) {
        if (entry.seen === generation) continue;
        if (!excludedChanged) {
          for (const frameId of entry.inside) erasedSet.add(frameId);
        }
        this.move(entry.inside, NONE);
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

  private framesWithInk(
    el: InkElement,
    excludedStrokeIds?: ReadonlyMap<string, ReadonlySet<string>>,
  ): readonly string[] {
    let inside: string[] | null = null;
    for (const frame of this.frames) {
      if (excludedStrokeIds?.get(frame.id)?.has(el.id)) continue;
      if (isStudentStrokeInFrame(el, frame)) (inside ??= []).push(frame.id);
    }
    return inside ?? NONE;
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

function geometryOf(el: InkElement) {
  return {
    points: el.points,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    angle: el.angle ?? 0,
    frameId: el.frameId,
  };
}
