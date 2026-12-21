// Board controller: Excalidraw API + tutor layer + guard + curve animation + frame snapshot.
// No React here; App.tsx mounts Excalidraw and hands the API over.
import { CaptureUpdateAction, exportToBlob, newElementWith } from '@excalidraw/excalidraw';
import type {
  ExcalidrawFrameLikeElement,
  ExcalidrawLinearElement,
  NonDeleted,
} from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { FrameSnapshot, type AnswerValue } from '../../../../packages/contracts/src/board';
import { shiftAt } from './tutor/curves';
import { guardTutor, isTutor } from './tutor/guard';
import { TutorLayer, type SceneElement, type TutorScene } from './tutor/layer';

export type AnimationMode = 'scene' | 'overlay';
export const SNAPSHOT_SCALE = 2;

export class BoardController {
  readonly tutor = new TutorLayer();
  private canonical = new Map<string, SceneElement>();
  private last: TutorScene | null = null;
  guardRestores = 0;
  private overlay: SVGSVGElement | null = null;

  constructor(readonly api: ExcalidrawImperativeAPI) {}

  /** Re-derive the tutor scene and write it with captureUpdate NEVER (not undoable). */
  sync(): TutorScene {
    const s = this.tutor.scene();
    this.last = s;
    this.api.addFiles(s.files);
    const fresh = new Map(s.elements.map((e) => [e.id, e]));
    const current = this.api.getSceneElementsIncludingDeleted();
    const merged: SceneElement[] = [];
    for (const e of current) {
      const t = fresh.get(e.id);
      if (t) {
        // Keep Excalidraw's fractional index ordering stable; bump version above the old one.
        merged.push({ ...t, version: e.version + 1, index: e.index } as SceneElement);
        fresh.delete(e.id);
      } else if (!isTutor(e)) merged.push(e);
    }
    // New tutor elements go *below* student ink (start of the list) so ink stays on top.
    const added = [...fresh.values()];
    const elements = [...added, ...merged].map(
      (e) => ({ ...e, index: null }) as unknown as SceneElement,
    );
    this.api.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    this.refreshCanonical();
    return s;
  }

  private refreshCanonical() {
    this.canonical = new Map(
      this.api
        .getSceneElementsIncludingDeleted()
        .filter((e) => isTutor(e) && this.last?.elements.some((t) => t.id === e.id))
        .map((e) => [e.id, e]),
    );
  }

  /** onChange hook: restore tutor elements if anything touched them. */
  guard() {
    if (!this.canonical.size) return;
    const r = guardTutor(
      this.api.getSceneElementsIncludingDeleted() as SceneElement[],
      this.canonical,
    );
    if (!r.scene) return;
    this.guardRestores += r.restored.length;
    this.api.updateScene({ elements: r.scene, captureUpdate: CaptureUpdateAction.NEVER });
    this.refreshCanonical();
  }

  scene(): TutorScene {
    if (!this.last) throw new Error('not synced');
    return this.last;
  }

  tutorElements(): SceneElement[] {
    return this.api.getSceneElementsIncludingDeleted().filter(isTutor) as SceneElement[];
  }

  /** Replace one curve's points in the scene (one animation frame), not undoable. */
  setCurveShift(curveId: string, shift: number) {
    this.tutor.shifts.set(curveId, shift);
    const lineId = `${curveId}-curve`;
    const all = this.api.getSceneElementsIncludingDeleted();
    const line = all.find((e) => e.id === lineId) as ExcalidrawLinearElement | undefined;
    if (!line) return;
    const points = this.tutor.curveFrame(curveId, shift, line);
    const next = newElementWith(line, { points: points as never });
    this.canonical.set(lineId, next as SceneElement);
    this.api.updateScene({
      elements: all.map((e) => (e.id === lineId ? next : e)),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  /**
   * Animate a curve's shift from → to. `scene`: every frame replaces the line's points through
   * updateScene. `overlay`: the line is hidden, an SVG path over the canvas follows pan/zoom,
   * and only the final state is written to the scene.
   */
  animate(
    curveId: string,
    from: number,
    to: number,
    ms: number,
    mode: AnimationMode,
    loop = false,
  ): () => void {
    let stop = false;
    const t0 = performance.now();
    const lineId = `${curveId}-curve`;
    const svgPath = mode === 'overlay' ? this.ensureOverlay() : null;
    if (mode === 'overlay') this.setLineOpacity(lineId, 0);
    const tick = (now: number) => {
      if (stop) return;
      let t = (now - t0) / ms;
      if (loop) t = t % 2 > 1 ? 2 - (t % 2) : t % 2;
      const s = shiftAt(from, to, t);
      if (svgPath) this.drawOverlay(svgPath, curveId, s);
      else this.setCurveShift(curveId, s);
      if (!loop && t >= 1) return finish(s);
      requestAnimationFrame(tick);
    };
    const finish = (s: number) => {
      stop = true;
      if (svgPath) {
        svgPath.setAttribute('d', '');
        this.setCurveShift(curveId, s);
        this.setLineOpacity(lineId, 100);
      }
    };
    requestAnimationFrame(tick);
    return () => {
      if (!stop) finish(this.tutor.shifts.get(curveId) ?? to);
    };
  }

  private setLineOpacity(lineId: string, opacity: number) {
    const all = this.api.getSceneElementsIncludingDeleted();
    const line = all.find((e) => e.id === lineId);
    if (!line) return;
    const next = newElementWith(line, { opacity });
    this.canonical.set(lineId, next as SceneElement);
    this.api.updateScene({
      elements: all.map((e) => (e.id === lineId ? next : e)),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  private ensureOverlay(): SVGPathElement {
    if (!this.overlay) {
      const host =
        document.querySelector('.excalidraw .excalidraw__canvas.interactive')?.parentElement ??
        document.body;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'tutor-overlay');
      svg.innerHTML = '<path fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
      host.appendChild(svg);
      this.overlay = svg;
    }
    return this.overlay.querySelector('path')!;
  }

  private drawOverlay(path: SVGPathElement, curveId: string, shift: number) {
    this.tutor.shifts.set(curveId, shift);
    const st = this.api.getAppState();
    const line = this.api
      .getSceneElementsIncludingDeleted()
      .find((e) => e.id === `${curveId}-curve`) as ExcalidrawLinearElement;
    const z = st.zoom.value;
    const pts = this.tutor.curveFrame(curveId, shift, line);
    let d = '';
    for (const [i, [x, y]] of pts.entries()) {
      const vx = (line.x + x + st.scrollX) * z;
      const vy = (line.y + y + st.scrollY) * z;
      d += `${i ? 'L' : 'M'}${vx.toFixed(1)},${vy.toFixed(1)}`;
    }
    path.setAttribute('d', d);
    path.setAttribute('stroke', st.theme === 'dark' ? '#a5d8ff' : line.strokeColor);
    path.setAttribute('stroke-width', String(line.strokeWidth * z));
  }

  /** Elements that belong to a frame: its children by frameId plus any ink overlapping it. */
  frameContent(frameId: string) {
    const all = this.api.getSceneElements();
    const frame = all.find((e) => e.id === frameId) as
      NonDeleted<ExcalidrawFrameLikeElement> | undefined;
    if (!frame) throw new Error(`no frame ${frameId}`);
    const inside = all.filter((e) => {
      if (e.id === frameId) return true;
      if (e.frameId === frameId) return true;
      if (isTutor(e)) return false;
      const x1 = e.x + Math.min(0, e.width);
      const y1 = e.y + Math.min(0, e.height);
      return (
        x1 < frame.x + frame.width &&
        frame.x < x1 + Math.abs(e.width) &&
        y1 < frame.y + frame.height &&
        frame.y < y1 + Math.abs(e.height)
      );
    });
    return { frame, elements: inside };
  }

  /**
   * `snapshotFrame(id)` → contract `FrameSnapshot`: PNG of exactly this frame, fixed light
   * palette (independent of the on-screen theme), ×2.
   */
  async snapshotFrame(frameId: string, answer: AnswerValue | null = null) {
    const t0 = performance.now();
    const { frame, elements } = this.frameContent(frameId);
    const blob = await exportToBlob({
      elements,
      files: this.api.getFiles(),
      exportingFrame: frame,
      exportPadding: 0,
      mimeType: 'image/png',
      // exportToBlob ignores appState.exportScale; the scale comes from getDimensions.
      getDimensions: (w: number, h: number) => ({
        width: w * SNAPSHOT_SCALE,
        height: h * SNAPSHOT_SCALE,
        scale: SNAPSHOT_SCALE,
      }),
      appState: {
        exportBackground: true,
        viewBackgroundColor: '#ffffff',
        exportWithDarkMode: false,
        frameRendering: { enabled: true, name: false, outline: true, clip: true },
      },
    });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const snapshot = {
      frameId,
      image: { mimeType: 'image/png' as const, data: btoa(bin) },
      answer,
    };
    const contract = FrameSnapshot.safeParse(snapshot);
    const bmp = await createImageBitmap(blob);
    return {
      snapshot,
      contractOk: contract.success,
      width: bmp.width,
      height: bmp.height,
      frame: { x: frame.x, y: frame.y, w: frame.width, h: frame.height },
      elementCount: elements.length,
      totalMs: Math.round((performance.now() - t0) * 10) / 10,
    };
  }
}
