// Board controller: Excalidraw imperative API + tutor document + guard + frame snapshot.
// No React here; <Board/> mounts Excalidraw and hands the API over. BoardApi (api.ts) is the
// validated facade over this class.
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
  newElementWith,
} from '@excalidraw/excalidraw';
import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  ExcalidrawLinearElement,
  ExcalidrawTextElement,
  NonDeleted,
} from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  AnswerValue,
  type BoardElement,
  type Confidence,
  type CurveShift,
  type ShiftDirection,
} from '@tutor/contracts';
import {
  EMPTY_ANSWER_STATE,
  asAnswerPrimitive,
  buildCheckPayload,
  buildNumberAnswerValue,
  canSubmitAnswer,
  createEmptyAnswerState,
  isElementInFrameSnapshot,
  isStudentStrokeInFrame,
  parseNumberInput,
  reconcileAnswerStates,
  type AnswerCheckPayload,
  type AnswerFrameState,
  type OnCheckCallback,
} from './answer';
import {
  CurveAnimator,
  DEFAULT_CURVE_ANIMATION_MS,
  curveElementIds,
  defaultCurveCatalog,
  formulaShifts,
  linearElementGeometry,
  plotArea,
  seriesLabelOffset,
  seriesPointsInPlot,
  type AnimationScheduler,
  type CurveCatalog,
  type CurveSeriesDef,
  type Point2D,
} from './curves';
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

export interface BoardControllerOptions {
  /** Curve catalogue used to validate and render `curve` primitives. */
  readonly catalog?: CurveCatalog | undefined;
  /** Custom animation scheduler (fake rAF/clock in tests). */
  readonly scheduler?: AnimationScheduler | undefined;
  /** Default shift animation duration in ms. */
  readonly animationDurationMs?: number | undefined;
}

function sameShift(a: CurveShift | null, b: CurveShift | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.from === b.from && a.to === b.to;
}

/** Shallow canonical copy for a linear element (avoids `structuredClone` per animation frame). */
function snapshotLinearElement(el: ExcalidrawLinearElement): SceneElement {
  // `LocalPoint` comes from `@excalidraw/math`, which the package does not ship: read the
  // points as plain tuples and hand them back as the element's own point type.
  const points = el.points as unknown as readonly (readonly [number, number])[];
  return {
    ...el,
    points: points.map(([x, y]) => [x, y]) as unknown as ExcalidrawLinearElement['points'],
    groupIds: [...el.groupIds],
    ...(el.customData ? { customData: { ...el.customData } } : {}),
  };
}

/** Shallow canonical copy for a text label (avoids `structuredClone` per animation frame). */
function snapshotTextElement(el: ExcalidrawTextElement): SceneElement {
  return {
    ...el,
    groupIds: [...el.groupIds],
    ...(el.customData ? { customData: { ...el.customData } } : {}),
  };
}

export class BoardController {
  readonly doc = new TutorDocument();
  readonly catalog: CurveCatalog;
  readonly guardStats: GuardStats = { restores: 0, adopted: 0 };
  private readonly animator: CurveAnimator;
  private readonly animationDurationMs: number;
  private readonly shifts = new Map<string, number>();
  private readonly curveSpecs = new Map<string, CurveShift | null>();
  private canonical = new Map<string, SceneElement>();
  private last: TutorSceneSpec | null = null;
  private readonly answerStates = new Map<string, AnswerFrameState>();
  private readonly inFlightChecks = new Set<string>();
  private readonly lastStrokeCounts = new Map<string, number>();
  private readonly answerListeners = new Set<() => void>();
  private activeAnswerFrameId: string | null = null;
  private checkPending = false;

  constructor(
    readonly host: ExcalidrawHost,
    options?: BoardControllerOptions,
  ) {
    this.catalog = options?.catalog ?? defaultCurveCatalog;
    this.animationDurationMs = options?.animationDurationMs ?? DEFAULT_CURVE_ANIMATION_MS;
    this.animator = new CurveAnimator(
      { onFrame: (curveId, shift) => this.setCurveShift(curveId, shift) },
      options?.scheduler,
    );
  }

  /**
   * Re-derive the tutor layer from the document and write it with `captureUpdate: NEVER`
   * (never in the student's undo stack). Student elements are kept as they are.
   */
  sync(): TutorSceneSpec {
    const docList = this.doc.list();
    const currentCurves = new Map<string, CurveShift | null>();
    for (const el of docList) {
      if ('curve' in el.primitive) {
        currentCurves.set(el.id, el.primitive.shift ?? null);
      }
    }

    // Plan animator transitions without mutating state until `buildTutorScene` succeeds.
    const toForget: string[] = [];
    for (const id of this.curveSpecs.keys()) {
      if (!currentCurves.has(id)) {
        toForget.push(id);
      }
    }

    const toCancel: string[] = [];
    const toPlay: { id: string; shift: CurveShift }[] = [];
    const nextShifts = new Map<string, number>();
    const nextSpecs = new Map<string, CurveShift | null>();
    for (const [id, shiftSpec] of currentCurves) {
      const prevSpec = this.curveSpecs.get(id);
      nextSpecs.set(id, shiftSpec);
      if (prevSpec === undefined) {
        nextShifts.set(id, shiftSpec?.from ?? 0);
        if (shiftSpec) toPlay.push({ id, shift: shiftSpec });
      } else if (!sameShift(prevSpec, shiftSpec)) {
        toCancel.push(id);
        nextShifts.set(id, shiftSpec?.from ?? 0);
        if (shiftSpec) toPlay.push({ id, shift: shiftSpec });
      } else {
        nextShifts.set(id, this.shifts.get(id) ?? shiftSpec?.from ?? 0);
      }
    }

    // Validate and build the scene first so errors (e.g. `unknown_curve`) leave animator state intact.
    const spec = buildTutorScene(docList, { catalog: this.catalog, shifts: nextShifts });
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

    for (const id of toForget) {
      this.animator.forget(id);
    }
    for (const id of toCancel) {
      this.animator.cancel(id);
    }
    this.shifts.clear();
    for (const [id, value] of nextShifts) this.shifts.set(id, value);
    this.curveSpecs.clear();
    for (const [id, value] of nextSpecs) this.curveSpecs.set(id, value);
    this.refreshCanonical();

    reconcileAnswerStates(this.answerStates, docList);
    const activeAnswerIds = new Set(
      docList.filter((el) => asAnswerPrimitive(el) !== null).map((el) => el.id),
    );
    for (const id of [...this.inFlightChecks]) {
      if (!activeAnswerIds.has(id)) this.inFlightChecks.delete(id);
    }
    if (this.activeAnswerFrameId !== null && !activeAnswerIds.has(this.activeAnswerFrameId)) {
      this.activeAnswerFrameId = null;
    }
    this.lastStrokeCounts.clear();
    for (const id of activeAnswerIds) {
      this.lastStrokeCounts.set(id, this.countStudentStrokesInFrame(id));
    }
    this.notifyAnswers();

    for (const item of toPlay) {
      this.animator.play(item.id, item.shift.from, item.shift.to, this.animationDurationMs);
    }
    return spec;
  }

  /**
   * Update a curve's shift in place by normalizing geometry (`x`, `y`, `width`, `height`, `points`)
   * of its animated series lines (and moving their labels) with `captureUpdate: NEVER`
   * (ADR 0005 approach that kept 60 fps). Updates only moving elements without cloning the scene.
   */
  setCurveShift(curveId: string, shift: number): void {
    const el = this.doc.get(curveId);
    if (!el || !('curve' in el.primitive)) return;
    const def = this.catalog.get(el.primitive.curve);
    const rect = this.last?.items[curveId];
    if (!def || !rect) return;

    this.shifts.set(curveId, shift);
    const targets = new Map<string, { index: number; series: CurveSeriesDef; isLabel: boolean }>();
    for (let i = 0; i < def.series.length; i++) {
      const series = def.series[i]!;
      if (!formulaShifts(series.formula)) continue;
      targets.set(curveElementIds.seriesLine(curveId, series.id), {
        index: i,
        series,
        isLabel: false,
      });
      if (series.label.trim().length > 0) {
        targets.set(curveElementIds.seriesLabel(curveId, series.id), {
          index: i,
          series,
          isLabel: true,
        });
      }
    }
    if (targets.size === 0) return;

    const plot = plotArea({ x: 0, y: 0, w: rect.w, h: rect.h });
    const all = this.host.getSceneElementsIncludingDeleted();
    const ptsCache = new Map<string, readonly Point2D[]>();
    const getPts = (series: CurveSeriesDef): readonly Point2D[] => {
      let cached = ptsCache.get(series.id);
      if (!cached) {
        cached = seriesPointsInPlot(def, series, shift, plot);
        ptsCache.set(series.id, cached);
      }
      return cached;
    };

    let nextElements: SceneElement[] | null = null;
    let remaining = targets.size;
    for (let idx = 0; idx < all.length && remaining > 0; idx++) {
      const current = all[idx]!;
      const target = targets.get(current.id);
      if (!target) continue;
      remaining--;

      const pts = getPts(target.series);
      if (!target.isLabel) {
        if (pts.length < 2) continue;
        const line = current as ExcalidrawLinearElement;
        const geom = linearElementGeometry(pts, rect.x, rect.y);
        const nextLine = newElementWith(line, {
          x: geom.x,
          y: geom.y,
          width: geom.width,
          height: geom.height,
          points: geom.points as never,
        });
        this.canonical.set(current.id, snapshotLinearElement(nextLine));
        nextElements ??= all.slice();
        nextElements[idx] = nextLine;
      } else {
        const label = current as ExcalidrawTextElement;
        const pos = seriesLabelOffset(pts, plot, target.index);
        const nextLabel = newElementWith(label, {
          x: rect.x + pos.x,
          y: rect.y + pos.y,
        });
        this.canonical.set(current.id, snapshotTextElement(nextLabel));
        nextElements ??= all.slice();
        nextElements[idx] = nextLabel;
      }
    }

    if (!nextElements) return;
    this.host.updateScene({
      elements: nextElements,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  /** Whether a curve element currently has an active shift animation. */
  isAnimating(curveId: string): boolean {
    return this.animator.isAnimating(curveId);
  }

  /** Replay a curve's shift animation (`from → to`). Returns `false` if not replayable. */
  replay(curveId: string): boolean {
    if (this.doc.kindOf(curveId) !== 'curve') return false;
    return this.animator.replay(curveId);
  }

  /** Cancel an active animation for a single curve element. */
  cancelAnimation(curveId: string): boolean {
    return this.animator.cancel(curveId);
  }

  /** Cancel all active animations (specs remain replayable). */
  cancelAllAnimations(): void {
    this.animator.cancelAll();
  }

  /** Stop active curve animations if the document is hidden. */
  pauseAnimationsIfHidden(): void {
    this.animator.pauseIfHidden();
  }

  /** Current shift value of a curve element, if known. */
  curveShift(curveId: string): number | undefined {
    return this.shifts.get(curveId);
  }

  /** Stop all animations and release resources. */
  dispose(): void {
    this.animator.dispose();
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

  /** Last built tutor scene, or `null` before the first `sync()`. */
  tryScene(): TutorSceneSpec | null {
    return this.last;
  }

  tutorElements(): SceneElement[] {
    return this.host.getSceneElementsIncludingDeleted().filter(isTutor);
  }

  private notifyAnswers(): void {
    for (const listener of this.answerListeners) listener();
  }

  /** Subscribe to answer-frame state, stroke-count, pending, or scene-frame updates. */
  subscribeAnswers(listener: () => void): () => void {
    this.answerListeners.add(listener);
    return () => {
      this.answerListeners.delete(listener);
    };
  }

  /** Current input state for an answer frame (never includes defaults for confidence). */
  answerState(frameId: string): AnswerFrameState {
    return this.answerStates.get(frameId) ?? EMPTY_ANSWER_STATE;
  }

  /** Set the host-controlled pending flag (blocks double submit while a check is running). */
  setCheckPending(pending: boolean): void {
    if (this.checkPending === pending) return;
    this.checkPending = pending;
    if (!pending) {
      this.inFlightChecks.clear();
    }
    this.notifyAnswers();
  }

  isCheckPending(): boolean {
    return this.checkPending;
  }

  isCheckInFlight(frameId: string): boolean {
    return this.inFlightChecks.has(frameId);
  }

  /** Set the student's self-reported confidence for an answer frame (never written to canvas/PNG). */
  setAnswerConfidence(frameId: string, confidence: Confidence | null): void {
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    if (prev.confidence === confidence) return;
    this.answerStates.set(frameId, { ...prev, confidence });
    if (asAnswerPrimitive(this.doc.get(frameId))) this.activeAnswerFrameId = frameId;
    this.notifyAnswers();
  }

  /** Keep raw numeric text verbatim and convert only unambiguous input to `AnswerValue`. */
  setAnswerRawNumber(frameId: string, raw: string): void {
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    const parsed = parseNumberInput(raw);
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    const unit = primitive?.check === 'number' ? primitive.unit : undefined;
    const value = buildNumberAnswerValue(parsed, raw, unit);
    const numberError = parsed.status === 'invalid' ? parsed.reason : null;
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: raw,
      numberStatus: parsed.status,
      numberError,
      value,
    });
    if (primitive) this.activeAnswerFrameId = frameId;
    this.notifyAnswers();
  }

  /** Select a direction option for a `direction` answer frame. */
  setAnswerDirection(frameId: string, value: ShiftDirection | null): void {
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    if (
      value !== null &&
      primitive?.check === 'direction' &&
      !primitive.directions.includes(value)
    ) {
      return;
    }
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: '',
      numberStatus: 'empty',
      numberError: null,
      value: value === null ? null : { check: 'direction', value },
    });
    if (primitive) this.activeAnswerFrameId = frameId;
    this.notifyAnswers();
  }

  /** Select a choice option id for a `choice` answer frame. */
  setAnswerChoice(frameId: string, optionId: string | null): void {
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    if (
      optionId !== null &&
      primitive?.check === 'choice' &&
      !primitive.options.some((o) => o.id === optionId)
    ) {
      return;
    }
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: '',
      numberStatus: 'empty',
      numberError: null,
      value: optionId === null ? null : { check: 'choice', optionId },
    });
    if (primitive) this.activeAnswerFrameId = frameId;
    this.notifyAnswers();
  }

  /** Structured answer value of an answer frame (read by `snapshotFrame`). */
  setAnswerValue(frameId: string, value: AnswerValue | null): void {
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    if (value === null) {
      this.answerStates.set(frameId, {
        ...prev,
        rawNumber: '',
        numberStatus: 'empty',
        numberError: null,
        value: null,
      });
    } else {
      const parsed = AnswerValue.parse(value);
      this.answerStates.set(
        frameId,
        parsed.check === 'number'
          ? {
              ...prev,
              rawNumber: String(parsed.value),
              numberStatus: 'valid',
              numberError: null,
              value: parsed,
            }
          : {
              ...prev,
              rawNumber: '',
              numberStatus: 'empty',
              numberError: null,
              value: parsed,
            },
      );
      if (asAnswerPrimitive(this.doc.get(frameId))) this.activeAnswerFrameId = frameId;
    }
    this.notifyAnswers();
  }

  answerValue(frameId: string): AnswerValue | null {
    return this.answerStates.get(frameId)?.value ?? null;
  }

  /** Count non-deleted student freedraw strokes belonging to (or overlapping) an answer frame. */
  countStudentStrokesInFrame(frameId: string): number {
    const all = this.host.getSceneElements();
    const frame = all.find((e) => e.id === frameId && e.type === 'frame');
    if (!frame) return 0;
    let count = 0;
    for (const el of all) {
      if (isStudentStrokeInFrame(el, frame)) count++;
    }
    return count;
  }

  /** Notify overlay subscribers only when the student stroke count of an answer frame changed. */
  notifyIfAnswerStrokesChanged(): void {
    let changed = false;
    const seen = new Set<string>();
    for (const el of this.doc.list()) {
      if (asAnswerPrimitive(el) === null) continue;
      seen.add(el.id);
      const count = this.countStudentStrokesInFrame(el.id);
      if (this.lastStrokeCounts.get(el.id) !== count) {
        this.lastStrokeCounts.set(el.id, count);
        changed = true;
      }
    }
    for (const id of [...this.lastStrokeCounts.keys()]) {
      if (!seen.has(id)) {
        this.lastStrokeCounts.delete(id);
        changed = true;
      }
    }
    if (changed) this.notifyAnswers();
  }

  private resolveTargetAnswerFrameId(explicitFrameId?: string): string | null {
    if (explicitFrameId !== undefined) {
      return asAnswerPrimitive(this.doc.get(explicitFrameId)) ? explicitFrameId : null;
    }
    if (
      this.activeAnswerFrameId !== null &&
      asAnswerPrimitive(this.doc.get(this.activeAnswerFrameId))
    ) {
      return this.activeAnswerFrameId;
    }
    const docList = this.doc.list();
    for (let i = docList.length - 1; i >= 0; i--) {
      const el = docList[i]!;
      if (asAnswerPrimitive(el) !== null) return el.id;
    }
    return null;
  }

  private submitContext(frameId: string) {
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    if (!primitive) return null;
    return {
      primitive,
      state: this.answerState(frameId),
      strokeCount: primitive.check === 'freehand' ? this.countStudentStrokesInFrame(frameId) : 0,
      pending: this.checkPending,
      inFlight: this.inFlightChecks.has(frameId),
    };
  }

  /** Whether «Перевір» is enabled for `frameId`. */
  canSubmitAnswer(frameId: string): boolean {
    const ctx = this.submitContext(frameId);
    return ctx !== null && canSubmitAnswer(ctx);
  }

  /** Payload that would be sent to `onCheck` for `frameId`, or `null` if disabled/pending. */
  buildCheckPayload(frameId: string): AnswerCheckPayload | null {
    const ctx = this.submitContext(frameId);
    return ctx === null ? null : buildCheckPayload(frameId, ctx);
  }

  /**
   * Submit an answer frame using the same enabled rule as the «Перевір» button.
   * Blocks double submission while `pending` or while an async `onCheck` promise is in flight.
   * Returns `true` if `onCheck` was invoked, `false` otherwise.
   */
  submitCheck(frameId?: string, onCheck?: OnCheckCallback): boolean {
    const targetId = this.resolveTargetAnswerFrameId(frameId);
    if (!targetId || !onCheck) return false;
    const payload = this.buildCheckPayload(targetId);
    if (!payload) return false;
    this.activeAnswerFrameId = targetId;
    // Guard before calling out, so a re-entrant submit from `onCheck` is refused too.
    this.inFlightChecks.add(targetId);
    const release = () => {
      this.inFlightChecks.delete(targetId);
      this.notifyAnswers();
    };
    let result: void | Promise<void>;
    try {
      result = onCheck(payload);
    } catch (error) {
      release();
      throw error;
    }
    if (typeof result?.then !== 'function') {
      release();
      return true;
    }
    this.notifyAnswers();
    void result.then(release, (error: unknown) => {
      release();
      console.error('[board] onCheck rejected', error);
    });
    return true;
  }

  /**
   * A frame plus everything that belongs to it: its children (`frameId === frame.id`) and
   * free-canvas student ink (`frameId === null`) overlapping it. Student elements belonging to
   * other frames never appear.
   */
  frameContent(frameId: string) {
    const all = this.host.getSceneElements();
    const frame = all.find((e) => e.id === frameId && e.type === 'frame') as
      NonDeleted<ExcalidrawFrameLikeElement> | undefined;
    if (!frame) throw new BoardApiError('not_found', `no frame "${frameId}" on the board`);
    const elements = all.filter((e) => isElementInFrameSnapshot(e, frame));
    return { frame, elements };
  }

  /**
   * PNG (base64) of exactly this frame rectangle without padding, fixed light palette regardless
   * of the on-screen theme, ×SNAPSHOT_SCALE. Student ink crossing the border is clipped at the
   * frame edge; ink belonging to other frames or the free canvas outside it never appears.
   *
   * Note: answer-frame overlay widgets (number input, direction buttons, choice radio group,
   * confidence selector, «Перевір» button) are HTML elements layered over the canvas and are NOT
   * included in the PNG. Confidence is never placed on the canvas or into the PNG.
   *
   * `exportToBlob` ignores `appState.exportScale`, the scale is in `getDimensions`.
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
        width: Math.round(w * SNAPSHOT_SCALE),
        height: Math.round(h * SNAPSHOT_SCALE),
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
