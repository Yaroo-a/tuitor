// Board controller: Excalidraw imperative API + tutor document + guard + frame snapshot.
// No React here; <Board/> mounts Excalidraw and hands the API over. BoardApi (api.ts) is the
// validated facade over this class.
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
} from '@excalidraw/excalidraw';
import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeleted,
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { AnswerValue, type BoardElement } from '@tutor/contracts';
import { BoardApiError } from './errors';
import { TutorDocument } from './tutor/document';
import { guardTutor, isTutor } from './tutor/guard';
import { buildTutorScene, type TutorSceneSpec } from './tutor/scene';

export const SNAPSHOT_SCALE = 2;

type SceneElement = ExcalidrawElement;

/**
 * `exportToBlob` options we use. Its published type comes from `@excalidraw/utils`, which the
 * package does not ship, so the signature is spelled out here (checked against 0.18.1 dist).
 */
interface ExportToBlobOptions {
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  exportingFrame: ExcalidrawFrameLikeElement;
  exportPadding: number;
  mimeType: 'image/png';
  getDimensions: (w: number, h: number) => { width: number; height: number; scale: number };
  appState: Partial<AppState>;
}
const exportBlob = exportToBlob as unknown as (opts: ExportToBlobOptions) => Promise<Blob>;

/** The part of Excalidraw's imperative API the controller uses (a fake in unit tests). */
export type ExcalidrawHost = Pick<
  ExcalidrawImperativeAPI,
  | 'addFiles'
  | 'getAppState'
  | 'getFiles'
  | 'getSceneElements'
  | 'getSceneElementsIncludingDeleted'
  | 'updateScene'
>;

export interface GuardStats {
  /** Tutor elements restored by the guard since start. */
  restores: number;
  /** Elements adopted as canonical (harmless version bumps). */
  adopted: number;
}

export class BoardController {
  readonly doc = new TutorDocument();
  readonly guardStats: GuardStats = { restores: 0, adopted: 0 };
  private canonical = new Map<string, SceneElement>();
  private last: TutorSceneSpec | null = null;
  private readonly answers = new Map<string, AnswerValue>();

  constructor(readonly host: ExcalidrawHost) {}

  /**
   * Re-derive the tutor layer from the document and write it with `captureUpdate: NEVER`
   * (never in the student's undo stack). Student elements are kept as they are.
   */
  sync(): TutorSceneSpec {
    const spec = buildTutorScene(this.doc.list());
    const built = convertToExcalidrawElements(spec.skeletons, { regenerateIds: false }).map(
      (e) => ({ ...e, locked: true }),
    );
    this.host.addFiles(spec.files);
    const fresh = new Map(built.map((e) => [e.id, e]));
    const merged: SceneElement[] = [];
    for (const e of this.host.getSceneElementsIncludingDeleted()) {
      const t = fresh.get(e.id);
      if (t) {
        merged.push({ ...t, version: e.version + 1 });
        fresh.delete(e.id);
      } else if (!isTutor(e)) merged.push(e);
    }
    // New tutor elements go *below* student ink (start of the list) so ink stays on top.
    // Indices are reassigned by Excalidraw (index: null) to keep the fractional order valid.
    const elements = [...fresh.values(), ...merged].map((e) => ({ ...e, index: null }));
    this.host.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    this.last = spec;
    this.refreshCanonical();
    return spec;
  }

  /** Canonical copies are clones: Excalidraw mutates scene elements in place. */
  private refreshCanonical() {
    const ids = new Set(this.last?.skeletons.map((s) => s.id) ?? []);
    this.canonical = new Map(
      this.host
        .getSceneElementsIncludingDeleted()
        .filter((e) => isTutor(e) && ids.has(e.id))
        .map((e) => [e.id, structuredClone(e)]),
    );
  }

  /** `onChange` hook: restore tutor elements if anything touched them. Returns restored ids. */
  guard(): string[] {
    if (!this.canonical.size) return [];
    const r = guardTutor(this.host.getSceneElementsIncludingDeleted(), this.canonical);
    for (const e of r.adopted) this.canonical.set(e.id, structuredClone(e));
    this.guardStats.adopted += r.adopted.length;
    if (!r.scene) return [];
    this.guardStats.restores += r.restored.length;
    this.host.updateScene({ elements: r.scene, captureUpdate: CaptureUpdateAction.NEVER });
    this.refreshCanonical();
    return r.restored;
  }

  /**
   * `onChange` hook: drop tutor elements from the selection. "Unlock all" selects everything it
   * unlocked; once the guard re-locks them they must not stay selected (Delete would act on them).
   */
  deselectTutor(appState: Pick<AppState, 'selectedElementIds'>): boolean {
    const ids = Object.keys(appState.selectedElementIds);
    if (!ids.some((id) => this.canonical.has(id))) return false;
    const keep = Object.fromEntries(
      ids.filter((id) => !this.canonical.has(id)).map((id) => [id, true as const]),
    );
    this.host.updateScene({
      appState: { selectedElementIds: keep },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    return true;
  }

  /** Last built tutor scene (frame/item rects in scene px). */
  scene(): TutorSceneSpec {
    if (!this.last) throw new BoardApiError('not_ready', 'tutor layer not synced yet');
    return this.last;
  }

  tutorElements(): SceneElement[] {
    return this.host.getSceneElementsIncludingDeleted().filter(isTutor);
  }

  /** Structured answer of an answer frame (widgets arrive with BOARD-06). */
  setAnswerValue(frameId: string, value: AnswerValue | null): void {
    if (value === null) this.answers.delete(frameId);
    else this.answers.set(frameId, AnswerValue.parse(value));
  }

  answerValue(frameId: string): AnswerValue | null {
    return this.answers.get(frameId) ?? null;
  }

  /** A frame plus everything that belongs to it: children by frameId and ink overlapping it. */
  frameContent(frameId: string) {
    const all = this.host.getSceneElements();
    const frame = all.find((e) => e.id === frameId && e.type === 'frame') as
      NonDeleted<ExcalidrawFrameLikeElement> | undefined;
    if (!frame) throw new BoardApiError('not_found', `no frame "${frameId}" on the board`);
    const elements = all.filter((e) => {
      if (e.id === frameId || e.frameId === frameId) return true;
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
    return { frame, elements };
  }

  /**
   * PNG (base64) of exactly this frame: fixed light palette regardless of the on-screen theme,
   * ×SNAPSHOT_SCALE. `exportToBlob` ignores `appState.exportScale`, the scale is in getDimensions.
   */
  async snapshotPng(frameId: string): Promise<{ data: string; width: number; height: number }> {
    const { frame, elements } = this.frameContent(frameId);
    const appState: Partial<AppState> = {
      exportBackground: true,
      viewBackgroundColor: '#ffffff',
      exportWithDarkMode: false,
      frameRendering: { enabled: true, name: false, outline: true, clip: true },
    };
    const blob = await exportBlob({
      elements,
      files: this.host.getFiles(),
      exportingFrame: frame,
      exportPadding: 0,
      mimeType: 'image/png',
      getDimensions: (w: number, h: number) => ({
        width: w * SNAPSHOT_SCALE,
        height: h * SNAPSHOT_SCALE,
        scale: SNAPSHOT_SCALE,
      }),
      appState,
    });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return {
      data: btoa(bin),
      width: Math.round(frame.width * SNAPSHOT_SCALE),
      height: Math.round(frame.height * SNAPSHOT_SCALE),
    };
  }

  /** Board elements of the tutor document (for serialisation and tests). */
  documentElements(): readonly BoardElement[] {
    return this.doc.list();
  }
}
