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
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import {
  AnswerValue,
  BoardElementId,
  type BoardElement,
  type BoardPrimitive,
  type Confidence,
  type CurveShift,
  type Language,
  type ShiftDirection,
  type Verdict,
} from '@tutor/contracts';
import {
  EMPTY_ANSWER_STATE,
  InkIndex,
  asAnswerPrimitive,
  bboxOverlapsRect,
  buildCheckPayload,
  buildNumberAnswerValue,
  canSubmitAnswer,
  canSubmitAnswerWithoutConfidence,
  closedShapeOutlineInRect,
  createEmptyAnswerState,
  frameHitsClosedLineInterior,
  isClosedLine,
  isClosedShapeType,
  isElementInFrameSnapshot,
  isFillVisible,
  parseAnswerNumber,
  reconcileAnswerStates,
  strokeInkInRect,
  type AnswerCheckPayload,
  type AnswerFrameState,
  type AnswerStatus,
  type FrameBounds,
  type OnCheckCallback,
  type SubmitCheckOptions,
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
import { BoardApiError, isBoardApiError } from './errors';
import {
  computeScrollToShow,
  isUnderInset,
  resolveLayoutWidth,
  type Rect,
  type Size,
  type ScrollTarget,
  type ScrollViewport,
  type ViewInsets,
} from './layout';
import {
  BoardSaveError,
  ChangeTracker,
  MAX_COORDINATE,
  MAX_SAVE_LENGTH,
  MAX_STUDENT_ELEMENTS,
  mergeLayers,
  parseSavedBoard,
  StudentLayerWriter,
  reviveStudent,
  sceneStamp,
  type SavedAnswer,
  type SavedBoard,
} from './persistence';
import { MAX_SPACE_BELOW, SAVED_BOARD_FORMAT, SAVED_BOARD_VERSION } from './persistence/format';
import { TutorDocument, assertSupported } from './tutor/document';
import { guardTutor, isTutor } from './tutor/guard';
import { defaultMermaidPictures, mermaidSource, type MermaidPictures } from './mermaid';
import { ORIGIN, buildTutorScene, type TutorSceneSpec } from './tutor/scene';
import {
  computeAnswerFingerprint,
  parseVerdictInput,
  reconcileVerdicts,
  VERDICT_PANEL_EXPECTED_HEIGHT_PX,
  verdictPanelToSceneRect,
  verdictSpaceBelow,
  type VerdictEntry,
  type VerdictPanelSize,
} from './verdict';

export const SNAPSHOT_SCALE = 2;

/** Default Excalidraw canvas background colour (inverted automatically in dark theme). */
export const DEFAULT_CANVAS_BACKGROUND = '#ffffff';

/**
 * How long a frame refuses a second submit when `onCheck` returns nothing: without a promise or
 * the host's `pending` flag this is all that stops a double click or a repeated hotkey.
 */
export const VOID_CHECK_GUARD_MS = 1000;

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
> & {
  /** Undo history; optional for fakes. Spelled out: its published type is unresolved. */
  readonly history?: { clear: () => void };
};

/** Result of `BoardController.serialize()`. */
export interface BoardSave {
  /** JSON text of a `SavedBoard`: write it to the file as it is. */
  readonly json: string;
  /** Pass to `markSaved` once the data is written. */
  readonly revision: number;
  /** Ids of student elements left out because they could not be read back (normally none). */
  readonly skipped: readonly string[];
}

/** A validated save with its tutor layer already rebuilt: only Excalidraw can still refuse it. */
interface PreparedRestore {
  readonly board: SavedBoard;
  readonly spec: TutorSceneSpec;
  readonly shifts: ReadonlyMap<string, number>;
  readonly elements: readonly SceneElement[];
}

type SavedView = SavedBoard['view'];

/** The scene as `<Board>` left it when React detached it, to be put back if it returns. */
interface KeptScene {
  /** Excalidraw's own array: a different one afterwards means Excalidraw was unmounted. */
  readonly scene: readonly SceneElement[];
  readonly elements: readonly SceneElement[];
  readonly files: readonly BinaryFileData[];
  readonly view: SavedView;
}

const finite = (v: number | undefined, fallback: number, limit: number): number =>
  v !== undefined && Number.isFinite(v) ? Math.max(-limit, Math.min(limit, v)) : fallback;

const savedViewOf = (appState: Partial<AppState>): SavedView => ({
  scrollX: finite(appState.scrollX, 0, MAX_COORDINATE),
  scrollY: finite(appState.scrollY, 0, MAX_COORDINATE),
  zoom: appState.zoom?.value ?? 1,
  background: appState.viewBackgroundColor || DEFAULT_CANVAS_BACKGROUND,
});

/** A listener of the host that throws must not make a finished restore look like a failed one. */
function notifySafely(notify: () => void): void {
  try {
    notify();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

export interface GuardStats {
  /** Tutor elements restored by the guard since start. */
  restores: number;
  /** Elements adopted as canonical (harmless version bumps). */
  adopted: number;
}

export interface BoardControllerOptions {
  /** Curve catalogue used to validate and render `curve` primitives. */
  readonly catalog?: CurveCatalog | undefined;
  /** Mermaid pictures (a fake in unit tests: Mermaid needs a real page). */
  readonly mermaid?: MermaidPictures | undefined;
  /** Text in place of a saved diagram that does not draw any more, in the interface language. */
  readonly pictureFailure?: (() => string) | undefined;
  /** Custom animation scheduler (fake rAF/clock in tests). */
  readonly scheduler?: AnimationScheduler | undefined;
  /** Default shift animation duration in ms. */
  readonly animationDurationMs?: number | undefined;
  /**
   * Optional container size reader (CSS px). Preferred over `appState.width/height` so resizes
   * are seen immediately before Excalidraw's own ResizeObserver fires.
   */
  readonly getContainerSize?:
    (() => { readonly width: number; readonly height: number } | undefined) | undefined;
  /** How far Excalidraw's panels and bars currently reach into the board (CSS px). */
  readonly getInsets?: (() => Partial<ViewInsets>) | undefined;
  /** Whether the student is typing in a widget outside the canvas (the answer number field). */
  readonly isTextEntryFocused?: (() => boolean) | undefined;
  /** Name of the answer frames, see `setAnswerTitle`. */
  readonly answerTitle?: string | undefined;
  /**
   * Language of the names on the board in a new lesson; `setLanguage` changes it. `<Board>`
   * always gives it.
   */
  readonly language?: Language | undefined;
}

/** Answer frames with another answer of the same tutor frame or a later tutor frame below them. */
function answersWithSomethingBelow(docList: readonly BoardElement[]): string[] {
  const frames = docList.filter((e) => 'frame' in e.primitive && e.parentId === null);
  const lastFrame = frames[frames.length - 1]?.id;
  const answers = docList.filter((e) => 'answer' in e.primitive);
  return answers
    .filter(
      (e, i) =>
        e.parentId !== lastFrame || answers.slice(i + 1).some((a) => a.parentId === e.parentId),
    )
    .map((e) => e.id);
}

/** A save from before BOARD-29 kept no room: its frames, with ink in them, stay where they were. */
function savedSpaceBelow(board: SavedBoard): ReadonlyMap<string, number> {
  const saved = board.tutor.spaceBelow ?? {};
  return new Map(
    answersWithSomethingBelow(board.tutor.elements).map((id) => [
      id,
      Object.hasOwn(saved, id) ? saved[id]! : 0,
    ]),
  );
}

/** Every diagram of a save has a size here: without one of its own it could not get a note. */
function savedPicturesOf(board: SavedBoard): ReadonlyMap<string, Size> {
  const saved = new Map(Object.entries(board.tutor.pictures ?? {}));
  return new Map(
    board.tutor.elements
      .filter((e) => mermaidSource(e.primitive) !== null)
      .map(({ id }) => [id, saved.get(id) ?? { w: 480, h: 120 }]),
  );
}

interface FrameTarget {
  readonly primaryId: string;
  readonly contextId: string | null;
  /** The primary frame is an answer frame (its bottom must stay reachable). */
  readonly answer: boolean;
}

interface PendingVerdictScroll {
  readonly frameId: string;
  readonly from: ViewStamp;
  /** Rendered panel size in CSS px, once reported by VerdictOverlay. */
  readonly size: VerdictPanelSize | null;
}

interface SubmittedCheck {
  readonly token: symbol;
  readonly seq: number;
  readonly view: ViewStamp;
}

const NO_INSETS: ViewInsets = { left: 0, top: 0, right: 0, bottom: 0 };
const SIDES = ['left', 'top', 'right', 'bottom'] as const;

/** Where the view was when a scroll was queued; a different view means the student moved it. */
interface ViewStamp {
  readonly scrollX: number | undefined;
  readonly scrollY: number | undefined;
  readonly zoom: number | undefined;
}

const viewStamp = (appState: Partial<AppState>): ViewStamp => ({
  scrollX: appState.scrollX,
  scrollY: appState.scrollY,
  zoom: appState.zoom?.value,
});

const sameView = (a: ViewStamp, b: ViewStamp): boolean =>
  Object.is(a.scrollX, b.scrollX) && Object.is(a.scrollY, b.scrollY) && Object.is(a.zoom, b.zoom);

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

const isDefaultAnswer = (a: SavedAnswer): boolean =>
  a.confidence === null &&
  a.value === null &&
  a.rawNumber === undefined &&
  a.excluded === undefined &&
  !a.sent;

/**
 * Rough.js draws even straight tutor lines with a trace of randomness: a seed that follows from the
 * id makes a rebuilt layer the same picture, pixel by pixel.
 */
const seedOf = (id: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h >>> 1) + 1;
};

/** Excalidraw sizes every text by measuring it; one with a box of its own (diagrams) keeps that. */
const textBox = (skeleton: TutorSceneSpec['skeletons'][number] | undefined) =>
  skeleton?.type === 'text' && skeleton.autoResize === false && skeleton.width && skeleton.height
    ? { x: skeleton.x, y: skeleton.y, width: skeleton.width, height: skeleton.height }
    : {};

const tutorElementsOf = (spec: TutorSceneSpec) => {
  const skeletons = new Map(spec.skeletons.map((s) => [s.id, s]));
  return convertToExcalidrawElements(spec.skeletons, { regenerateIds: false }).map((e) => ({
    ...e,
    ...textBox(skeletons.get(e.id)),
    seed: seedOf(e.id),
    locked: true,
  }));
};

interface PendingRestore {
  prepared: PreparedRestore | null;
  applied: boolean;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

export class BoardController {
  readonly doc = new TutorDocument();
  readonly catalog: CurveCatalog;
  private readonly mermaid: MermaidPictures;
  private readonly pictureFailure: (() => string) | undefined;
  /** Sizes from the restored save, for diagrams that could not be drawn again. */
  private savedPictures: ReadonlyMap<string, Size> = new Map();
  readonly guardStats: GuardStats = { restores: 0, adopted: 0 };
  private readonly animator: CurveAnimator;
  private readonly animationDurationMs: number;
  private readonly shifts = new Map<string, number>();
  private readonly curveSpecs = new Map<string, CurveShift | null>();
  private canonical = new Map<string, SceneElement>();
  private last: TutorSceneSpec | null = null;
  private readonly answerStates = new Map<string, AnswerFrameState>();
  private readonly answerKeys = new Map<string, string>();
  /** Frame id → token of the submit that is still in flight. */
  private readonly inFlightChecks = new Map<string, symbol>();
  /**
   * Frame id → fingerprint captured at `submitCheck`, retained until the next submit, a failed
   * submit with the same token, frame removal, question reset, or `dispose()`, so `showVerdict`
   * can detect edits made while a check was running (BOARD-13).
   */
  private readonly submittedFingerprints = new Map<
    string,
    { readonly token: symbol; readonly fingerprint: string }
  >();
  /**
   * Frame id → `frameSeq` and view stamp captured at `submitCheck`, retained until the next
   * submit, a failed submit with the same token, frame removal, question reset, or `dispose()`,
   * for verdict-vs-frame scroll priority and detecting student pan/zoom between submit and verdict.
   */
  private readonly submittedChecks = new Map<string, SubmittedCheck>();
  private readonly voidCheckTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Answer frame id → active verdict overlay entry (HTML only, never in Excalidraw scene). */
  private readonly verdicts = new Map<string, VerdictEntry>();
  private readonly verdictListeners = new Set<() => void>();
  /** Answer frame id → distance its verdict card needs below, at the zoom it was last seen at. */
  private readonly verdictNeeds = new Map<string, number>();
  /**
   * Answer frame id → distance kept free below it (BOARD-29). Decided once, when something first
   * comes below the frame, and then fixed: what is on the board, with the student's ink in it,
   * never moves for a verdict.
   */
  private spaceBelow: ReadonlyMap<string, number> = new Map();
  private answerTitle: string | undefined;
  /** For the next lesson. */
  private language: Language;
  /** Of the lesson on the board: stays as it was started (BOARD-30). `null`: nothing there. */
  private lessonLanguage: Language | null = null;
  /**
   * Answer frame id → ids of student elements (strokes, text, shapes, arrows, etc., plus any
   * unfinished `appState.newElement`) present when the frame's question was reset. Excluded from
   * ink counting and `snapshotFrame` without deleting the student's work.
   */
  private readonly excludedElementIds = new Map<string, Set<string>>();
  private excludedVersion = 0;
  private readonly ink = new InkIndex();
  private answerIds: ReadonlySet<string> = new Set();
  /** Answer mark counts changed and subscribers have not been told yet. */
  private answerMarkCountsDirty = false;
  /** Last observed `appState.editingTextElement` state (used to refresh «Перевір» gating). */
  private wasEditingText = false;
  private readonly answerListeners = new Set<() => void>();
  /** Cached `answerStatus(frameId?)` snapshots so `useSyncExternalStore` sees stable references. */
  private readonly answerStatusCache = new Map<string, AnswerStatus | null>();
  /** The frame the student interacted with last, see `submitCheck`. */
  private activeAnswerFrameId: string | null = null;
  /** Frames submitted and not touched since. */
  private readonly sentAnswerFrames = new Set<string>();
  private checkPending = false;
  private readonly getContainerSize:
    (() => { readonly width: number; readonly height: number } | undefined) | undefined;
  /** Layout viewport width frozen on the first non-empty sync until the document becomes empty. */
  private frozenLayoutWidth: number | null = null;
  /** Monotonic counter incremented each time `sync()` adds a new frame. */
  private frameSeq = 0;
  /** Latest newly added frame waiting to be scrolled into view once the student is idle. */
  private pendingScroll: (FrameTarget & { readonly from: ViewStamp; readonly seq: number }) | null =
    null;
  /** One-shot scroll request for a newly shown verdict panel, waiting for size and/or idle. */
  private pendingVerdictScroll: PendingVerdictScroll | null = null;
  /** Latest newly added frame, placed again if a panel appears before the student does anything. */
  private latestFrame: FrameTarget | null = null;
  /** Insets seen at the last scroll decision. */
  private lastInsets: ViewInsets = NO_INSETS;
  /** The view and the student's work as the last automatic placement left them. */
  private autoPlaced: { readonly view: ViewStamp; readonly work: number } | null = null;
  /** The answer was submitted from the number field, which may keep the focus. */
  private textEntryDone = false;
  private readonly getInsets: (() => Partial<ViewInsets>) | undefined;
  private readonly isTextEntryFocused: (() => boolean) | undefined;
  private pointerDown = false;
  private disposed = false;
  private readonly changes = new ChangeTracker();
  private readonly studentWriter = new StudentLayerWriter();
  /** Tutor document as `trackChanges` last saw it (its elements are replaced, never edited). */
  private seenDoc: readonly BoardElement[] = [];
  /** Scene and view as `trackChanges` last saw them; `null` until the board has loaded. */
  private seen: {
    readonly scene: number;
    readonly view: ViewStamp;
    readonly background: string;
  } | null = null;
  /** Answers and verdicts as last seen by `trackAnswers`. */
  private seenAnswers = '[[],null,[]]';
  /**
   * A restore waiting for its Mermaid pictures (`prepared` is null, the old board is still
   * there) or for Excalidraw: for its asynchronous start, which would wipe the scene, or
   * (once `applied`) for the restored view, which React puts into `appState` a moment later.
   */
  private pendingRestore: PendingRestore | null = null;
  /** `appState` values handed to Excalidraw and not seen there yet (compared by identity). */
  private arriving: Pick<AppState, 'zoom' | 'selectedElementIds' | 'selectedGroupIds'> | null =
    null;
  /** `<Board>` is not mounted: Excalidraw answers with an empty scene. */
  private detached = false;
  private kept: KeptScene | null = null;
  /** The empty scene of a remounted Excalidraw, until its start replaces it. */
  private blankScene: readonly SceneElement[] | null = null;

  constructor(
    readonly host: ExcalidrawHost,
    options?: BoardControllerOptions,
  ) {
    this.catalog = options?.catalog ?? defaultCurveCatalog;
    this.mermaid = options?.mermaid ?? defaultMermaidPictures;
    this.pictureFailure = options?.pictureFailure;
    this.animationDurationMs = options?.animationDurationMs ?? DEFAULT_CURVE_ANIMATION_MS;
    this.getContainerSize = options?.getContainerSize;
    this.getInsets = options?.getInsets;
    this.isTextEntryFocused = options?.isTextEntryFocused;
    this.answerTitle = options?.answerTitle;
    this.language = options?.language ?? 'uk';
    this.animator = new CurveAnimator(
      { onFrame: (curveId, shift) => this.setCurveShift(curveId, shift) },
      options?.scheduler,
    );
  }

  /** Draw the Mermaid picture of an element, so that `sync` finds it. */
  async prepare(element: BoardPrimitive): Promise<void> {
    const src = mermaidSource(element);
    if (src !== null) await this.mermaid.prepare(src);
  }

  /**
   * Re-derive the tutor layer from the document and write it with `captureUpdate: NEVER`
   * (never in the student's undo stack). Student elements are kept as they are.
   */
  sync(): TutorSceneSpec {
    if (this.pendingRestore || this.blankScene) {
      throw new BoardApiError('not_ready', 'the saved board is still being restored');
    }
    return this.syncScene();
  }

  private syncScene(): TutorSceneSpec {
    const docList = this.doc.list();
    const language = this.lessonLanguage ?? this.language;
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

    const layoutWidth =
      docList.length === 0 ? null : (this.frozenLayoutWidth ?? this.measureLayoutWidth());

    // Validate and build the scene first so errors (e.g. `unknown_curve`) leave animator state
    // and frozen layout width intact.
    const spaceBelow = this.planSpaceBelow(docList);
    const spec = buildTutorScene(docList, {
      language,
      catalog: this.catalog,
      mermaid: this.mermaid,
      savedPictures: this.savedPictures,
      pictureFailure: this.pictureFailure?.(),
      shifts: nextShifts,
      answerTitle: this.answerTitle,
      spaceBelow,
      ...(layoutWidth !== null ? { viewportWidth: layoutWidth } : {}),
    });
    const built = tutorElementsOf(spec);
    this.host.addFiles(spec.files);
    const fresh = new Map(built.map((e) => [e.id, e]));
    const merged: SceneElement[] = [];
    for (const e of this.host.getSceneElementsIncludingDeleted()) {
      const t = fresh.get(e.id);
      if (t) {
        merged.push({ ...t, version: e.version + 1, index: null });
        fresh.delete(e.id);
      } else if (!isTutor(e)) merged.push(e);
    }
    // New tutor elements go *below* student ink (start of the list) so ink stays on top. Excalidraw
    // gives them an index that fits (index: null). The student's elements must stay the same
    // objects: the one being drawn grows in place, and a copy would keep only the points it has
    // now (BOARD-31).
    const elements = [...[...fresh.values()].map((e) => ({ ...e, index: null })), ...merged];
    // Capture previous frame rects before overwriting `this.last` so reset captures old free-canvas
    // strokes even if the new question moved or resized the answer frame.
    const prevFrames = this.last?.frames;
    this.host.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    this.last = spec;
    this.spaceBelow = spaceBelow;

    this.lessonLanguage = docList.length === 0 ? null : language;
    if (docList.length === 0) {
      this.frozenLayoutWidth = null;
      this.pendingScroll = null;
      this.pendingVerdictScroll = null;
      this.latestFrame = null;
      this.autoPlaced = null;
    } else if (this.frozenLayoutWidth === null && layoutWidth !== null) {
      this.frozenLayoutWidth = layoutWidth;
    }

    // Track only frames/answer frames newly added by this sync (never updates, shifts, verdicts,
    // removals, or unchanged re-syncs).
    let addedTarget: FrameTarget | null = null;
    for (const el of docList) {
      const isTutorFrame = 'frame' in el.primitive;
      const isAnswerFrame = 'answer' in el.primitive;
      if (!isTutorFrame && !isAnswerFrame) continue;
      if (prevFrames && Object.hasOwn(prevFrames, el.id)) continue;
      if (!Object.hasOwn(spec.frames, el.id)) continue;
      addedTarget = {
        primaryId: el.id,
        contextId: isAnswerFrame ? el.parentId : null,
        answer: isAnswerFrame,
      };
    }
    if (addedTarget) {
      this.frameSeq++;
      this.latestFrame = addedTarget;
      this.pendingScroll = {
        ...addedTarget,
        from: viewStamp(this.host.getAppState()),
        seq: this.frameSeq,
      };
      this.pendingVerdictScroll = null;
    }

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

    this.reconcileAnswers(docList, prevFrames);

    if (addedTarget) {
      this.flushPendingScroll();
    }

    for (const item of toPlay) {
      this.animator.play(item.id, item.shift.from, item.shift.to, this.animationDurationMs);
    }
    return spec;
  }

  /** Room for verdict cards: fixed for the answers that already had something below them. */
  private planSpaceBelow(docList: readonly BoardElement[]): ReadonlyMap<string, number> {
    const next = new Map<string, number>();
    for (const id of answersWithSomethingBelow(docList)) {
      next.set(
        id,
        this.spaceBelow.get(id) ??
          Math.max(
            verdictSpaceBelow(VERDICT_PANEL_EXPECTED_HEIGHT_PX, 1),
            this.verdictNeeds.get(id) ?? 0,
          ),
      );
    }
    return next;
  }

  /** Language of the next lesson. What is on the board keeps the language it was started in. */
  setLanguage(language: Language): void {
    this.language = language;
  }

  /** Rename the answer frames, e.g. when the interface language changes. Nothing moves. */
  setAnswerTitle(title: string | undefined): void {
    if (this.answerTitle === title) return;
    this.answerTitle = title;
    // A board that is being restored or is not mounted takes the title with its next scene.
    if (this.last && this.isSettled() && this.answerIds.size > 0) this.syncScene();
  }

  private recordExcludedElements(
    resetIds: readonly string[],
    prevFrames?: Readonly<Record<string, Rect>>,
  ): void {
    let changed = false;
    for (const id of [...this.excludedElementIds.keys()]) {
      if (!this.answerIds.has(id)) {
        this.excludedElementIds.delete(id);
        changed = true;
      }
    }
    if (resetIds.length > 0) {
      const all = this.host.getSceneElementsIncludingDeleted();
      const live = this.host.getAppState().newElement;
      const toFrameBounds = (frameId: string, rect: Rect): FrameBounds => ({
        id: frameId,
        x: rect.x,
        y: rect.y,
        width: rect.w,
        height: rect.h,
      });
      for (const frameId of resetIds) {
        // Check both the previous and the new frame rectangle: if the new question moved or
        // resized the frame onto an old free-canvas element, it must not enter the new answer.
        const rects: FrameBounds[] = [];
        const prevRect = prevFrames?.[frameId];
        if (prevRect) rects.push(toFrameBounds(frameId, prevRect));
        const nextRect = this.last?.frames[frameId];
        if (nextRect) {
          const sameRect =
            prevRect &&
            prevRect.x === nextRect.x &&
            prevRect.y === nextRect.y &&
            prevRect.w === nextRect.w &&
            prevRect.h === nextRect.h;
          if (!sameRect) rects.push(toFrameBounds(frameId, nextRect));
        } else if (!prevRect) {
          const fallbackFrame = all.find((e) => e.id === frameId && e.type === 'frame');
          if (fallbackFrame) {
            rects.push({
              id: frameId,
              x: fallbackFrame.x,
              y: fallbackFrame.y,
              width: fallbackFrame.width,
              height: fallbackFrame.height,
            });
          }
        }
        let set = this.excludedElementIds.get(frameId);
        const excludeId = (id: string) => {
          if (!set) {
            set = new Set<string>();
            this.excludedElementIds.set(frameId, set);
          }
          if (!set.has(id)) {
            set.add(id);
            changed = true;
          }
        };
        for (const el of all) {
          if (isTutor(el) || el.type === 'frame') continue;
          // Elements bound to another answer frame never belong to this frame and must stay valid
          // for their own frame.
          const belongs =
            el.frameId === frameId ||
            (el.frameId === null &&
              rects.some((rect) =>
                el.type === 'freedraw' || el.type === 'arrow'
                  ? strokeInkInRect(el, rect)
                  : el.type === 'line'
                    ? strokeInkInRect(el, rect) ||
                      (isClosedLine(el) &&
                        isFillVisible(el) &&
                        frameHitsClosedLineInterior(el, rect))
                    : bboxOverlapsRect(el, rect) ||
                      (isClosedShapeType(el.type) && closedShapeOutlineInRect(el, rect)),
              ));
          if (belongs) excludeId(el.id);
        }
        // An unfinished element started before the question reset (`appState.newElement`) keeps
        // its id when Excalidraw commits it on pointerup, so exclude it from the reset frame.
        if (
          live &&
          !isTutor(live) &&
          live.type !== 'frame' &&
          (live.frameId === null || live.frameId === frameId)
        ) {
          excludeId(live.id);
        }
      }
    }
    if (changed) this.excludedVersion++;
  }

  private reconcileAnswers(
    docList: readonly BoardElement[],
    prevFrames?: Readonly<Record<string, Rect>>,
  ): void {
    const { added, reset } = reconcileAnswerStates(this.answerStates, this.answerKeys, docList);
    this.answerIds = new Set(this.answerKeys.keys());
    this.recordExcludedElements(reset, prevFrames);
    if (reconcileVerdicts(this.verdicts, this.answerIds, reset)) {
      this.notifyVerdicts();
    }
    for (const id of [...this.verdictNeeds.keys()]) {
      if (!this.verdicts.has(id)) this.verdictNeeds.delete(id);
    }
    for (const id of [...this.inFlightChecks.keys()]) {
      if (!this.answerIds.has(id) || reset.includes(id)) this.inFlightChecks.delete(id);
    }
    for (const id of [...this.submittedFingerprints.keys()]) {
      if (!this.answerIds.has(id) || reset.includes(id)) this.submittedFingerprints.delete(id);
    }
    for (const id of [...this.submittedChecks.keys()]) {
      if (!this.answerIds.has(id) || reset.includes(id)) this.submittedChecks.delete(id);
    }
    if (
      this.pendingVerdictScroll !== null &&
      (!this.answerIds.has(this.pendingVerdictScroll.frameId) ||
        reset.includes(this.pendingVerdictScroll.frameId))
    ) {
      this.pendingVerdictScroll = null;
    }
    for (const id of [...this.sentAnswerFrames]) {
      if (!this.answerIds.has(id) || reset.includes(id)) this.sentAnswerFrames.delete(id);
    }
    for (const key of [...this.answerStatusCache.keys()]) {
      if (key.startsWith('id:') && !this.answerIds.has(key.slice(3))) {
        this.answerStatusCache.delete(key);
      }
    }
    const active = this.activeAnswerFrameId;
    if (
      active !== null &&
      (!this.answerIds.has(active) ||
        reset.includes(active) ||
        // A new question appeared (added or reset in another existing frame): an already sent frame
        // is no longer what the student works on.
        ((added.length > 0 || reset.length > 0) && this.sentAnswerFrames.has(active)))
    ) {
      this.activeAnswerFrameId = null;
    }
    this.refreshInk();
    this.notifyAnswers();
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

  /** Frozen layout viewport width for the active document, or `null` when empty/not synced. */
  layoutWidth(): number | null {
    return this.frozenLayoutWidth;
  }

  /** A widget field lost the focus: the next focused one counts as typing again. */
  textEntryBlurred(): void {
    this.textEntryDone = false;
    this.flushPendingScroll();
  }

  /** Whether a scroll to a newly added frame is waiting for the student to finish interacting. */
  hasPendingScroll(): boolean {
    return this.pendingScroll !== null;
  }

  /** Update pointer-down state from window listeners; flushes a postponed scroll on release. */
  setPointerDown(down: boolean): void {
    if (this.pointerDown === down) return;
    this.pointerDown = down;
    if (!down) {
      this.flushPendingScroll();
      this.syncInsets();
    }
  }

  /**
   * Apply a postponed scroll to the latest newly added frame once the student is no longer
   * drawing, dragging, or typing. Dropped if the student moved the view in the meantime. Instant
   * update with `captureUpdate: NEVER` (preserves zoom, stays out of undo history, and respects
   * `prefers-reduced-motion`).
   */
  flushPendingScroll(appState: Partial<AppState> = this.host.getAppState()): boolean {
    if (this.disposed || this.isUserBusy(appState)) return false;
    const pending = this.pendingScroll;
    if (pending) {
      this.pendingScroll = null;
      this.lastInsets = this.readInsets();
      if (!sameView(pending.from, viewStamp(appState))) return false;
      return this.place(pending, appState);
    }
    const pendingVerdict = this.pendingVerdictScroll;
    if (pendingVerdict && pendingVerdict.size !== null) {
      this.pendingVerdictScroll = null;
      this.lastInsets = this.readInsets();
      if (!sameView(pendingVerdict.from, viewStamp(appState))) return false;
      return this.placeVerdict(pendingVerdict.frameId, pendingVerdict.size, appState);
    }
    return false;
  }

  /**
   * Report the rendered CSS size of a frame's verdict panel: the next step is placed below it, and
   * a pending one-shot verdict scroll can bring the panel (and its answer frame when both fit) into view. Repeated reports, stale
   * flips, pan/zoom, and StrictMode double effects do not scroll again.
   */
  verdictPanelRendered(frameId: string, size: VerdictPanelSize): boolean {
    if (this.disposed) return false;
    if (this.verdicts.has(frameId) && size.height > 0 && Number.isFinite(size.height)) {
      const zoom = this.host.getAppState().zoom?.value ?? 1;
      const space = verdictSpaceBelow(size.height, zoom);
      this.verdictNeeds.set(frameId, Math.min(space, MAX_SPACE_BELOW));
    }
    const pending = this.pendingVerdictScroll;
    if (!pending || pending.frameId !== frameId) return false;
    if (
      !Number.isFinite(size.width) ||
      !Number.isFinite(size.height) ||
      size.width <= 0 ||
      size.height <= 0
    ) {
      this.pendingVerdictScroll = null;
      return false;
    }
    this.pendingVerdictScroll = {
      ...pending,
      size: { width: size.width, height: size.height },
    };
    return this.flushPendingScroll();
  }

  /**
   * Excalidraw's panels come and go with the board width, so one can cover a frame after it was
   * placed. Place the latest frame again when a panel appears over it, but only while the view and
   * the student's work are still as the last automatic placement left them. A panel going away
   * moves nothing.
   */
  syncInsets(appState: Partial<AppState> = this.host.getAppState()): boolean {
    if (
      this.disposed ||
      this.pendingScroll ||
      this.pendingVerdictScroll ||
      this.isUserBusy(appState)
    ) {
      return false;
    }
    const insets = this.readInsets();
    const grown = SIDES.filter((side) => insets[side] > this.lastInsets[side]);
    this.lastInsets = insets;
    const placed = this.autoPlaced;
    if (grown.length === 0 || !this.latestFrame || !placed) return false;
    if (!sameView(placed.view, viewStamp(appState)) || placed.work !== this.studentWork()) {
      return false;
    }
    const target = this.scrollTarget(this.latestFrame);
    const viewport = this.readScrollViewport(appState);
    if (!target || !viewport) return false;
    const covered = [target.primary, target.context].some(
      (rect) => rect !== undefined && isUnderInset(viewport, rect, grown),
    );
    return covered && this.place(this.latestFrame, appState);
  }

  private place(frame: FrameTarget, appState: Partial<AppState>): boolean {
    const target = this.scrollTarget(frame);
    const viewport = this.readScrollViewport(appState);
    if (!target || !viewport) return false;
    const next = computeScrollToShow(viewport, target);
    // Stamped from the values written: `updateScene` may apply them later.
    this.autoPlaced = {
      view: { ...viewStamp(appState), ...next },
      work: this.studentWork(),
    };
    return this.scrollTo(next, appState);
  }

  private placeVerdict(
    frameId: string,
    panelSize: VerdictPanelSize,
    appState: Partial<AppState>,
  ): boolean {
    const frameRect = this.last?.frames[frameId];
    const viewport = this.readScrollViewport(appState);
    if (!frameRect || !viewport) return false;
    const panelRect = verdictPanelToSceneRect(frameRect, viewport.zoom, panelSize);
    const next = computeScrollToShow(viewport, {
      primary: panelRect,
      context: frameRect,
      answer: true,
    });
    const moved = this.scrollTo(next, appState);
    if (moved) this.autoPlaced = null;
    return moved;
  }

  /** Changes with every stroke, erasure, undo or edit of the student's own elements. */
  private studentWork(): number {
    let work = 0;
    for (const e of this.host.getSceneElementsIncludingDeleted()) {
      if (!isTutor(e)) work += 1 + e.version;
    }
    return work;
  }

  private scrollTarget(frame: FrameTarget): ScrollTarget | null {
    const primary = this.last?.frames[frame.primaryId];
    if (!primary) return null;
    const context = frame.contextId !== null ? this.last?.frames[frame.contextId] : undefined;
    return { primary, context, answer: frame.answer };
  }

  private scrollTo(
    next: { readonly scrollX: number; readonly scrollY: number } | null,
    appState: Partial<AppState> = this.host.getAppState(),
  ): boolean {
    if (!next) return false;
    const before = viewStamp(appState);
    // Use the written values because `updateScene` may apply them later.
    const after: ViewStamp = { ...before, scrollX: next.scrollX, scrollY: next.scrollY };
    this.host.updateScene({
      appState: { scrollX: next.scrollX, scrollY: next.scrollY },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.rebaseViewStamps(before, after);
    return true;
  }

  /** Keep stored stamps aligned when the controller itself scrolls the board. */
  private rebaseViewStamps(before: ViewStamp, after: ViewStamp): void {
    if (sameView(before, after)) return;
    for (const [id, record] of this.submittedChecks) {
      if (sameView(record.view, before)) {
        this.submittedChecks.set(id, { ...record, view: after });
      }
    }
    if (this.pendingVerdictScroll && sameView(this.pendingVerdictScroll.from, before)) {
      this.pendingVerdictScroll = { ...this.pendingVerdictScroll, from: after };
    }
    if (this.autoPlaced && sameView(this.autoPlaced.view, before)) {
      this.autoPlaced = { ...this.autoPlaced, view: after };
    }
  }

  private readInsets(): ViewInsets {
    const found = this.getInsets?.();
    const side = (value: number | undefined) =>
      value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
    return {
      left: side(found?.left),
      top: side(found?.top),
      right: side(found?.right),
      bottom: side(found?.bottom),
    };
  }

  private measureLayoutWidth(): number {
    const appState: Partial<AppState> = this.host.getAppState();
    const container = this.getContainerSize?.();
    const width = container && container.width > 0 ? container.width : appState.width;
    const zoom = appState.zoom?.value;
    const { left, right } = this.readInsets();
    return resolveLayoutWidth(width, zoom, ORIGIN.x, left + right);
  }

  private readScrollViewport(appState: Partial<AppState>): ScrollViewport | null {
    const container = this.getContainerSize?.();
    const width = container && container.width > 0 ? container.width : appState.width;
    const height = container && container.height > 0 ? container.height : appState.height;
    const zoom = appState.zoom?.value;
    const scrollX = appState.scrollX;
    const scrollY = appState.scrollY;
    if (
      width === undefined ||
      height === undefined ||
      zoom === undefined ||
      scrollX === undefined ||
      scrollY === undefined ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !Number.isFinite(zoom) ||
      !Number.isFinite(scrollX) ||
      !Number.isFinite(scrollY) ||
      width <= 0 ||
      height <= 0 ||
      zoom <= 0
    ) {
      return null;
    }
    return { scrollX, scrollY, zoom, width, height, insets: this.readInsets() };
  }

  private isUserBusy(appState: Partial<AppState>): boolean {
    return (
      this.pointerDown ||
      (!this.textEntryDone && Boolean(this.isTextEntryFocused?.())) ||
      Boolean(appState.newElement) ||
      Boolean(appState.editingTextElement) ||
      Boolean(appState.selectionElement) ||
      Boolean(appState.isResizing) ||
      Boolean(appState.isRotating) ||
      Boolean(appState.selectedElementsAreBeingDragged) ||
      Boolean(appState.multiElement)
    );
  }

  /** Stop all animations and release resources (including any postponed scroll). */
  dispose(): void {
    this.disposed = true;
    this.pendingScroll = null;
    this.pendingVerdictScroll = null;
    this.latestFrame = null;
    this.pointerDown = false;
    for (const timer of this.voidCheckTimers) clearTimeout(timer);
    this.voidCheckTimers.clear();
    this.submittedFingerprints.clear();
    this.submittedChecks.clear();
    this.answerStatusCache.clear();
    this.animator.dispose();
    this.rejectPendingRestore();
  }

  private rejectPendingRestore(): void {
    const restore = this.pendingRestore;
    this.pendingRestore = null;
    restore?.reject(new BoardSaveError('not_ready', 'the board was removed before the restore'));
  }

  /**
   * `<Board>` is about to be unmounted (called while Excalidraw still has its scene). From here on
   * Excalidraw reports an empty board, so saving is refused and nothing counts as unsaved.
   */
  detach(): void {
    if (this.detached) return;
    this.detached = true;
    // A scene that never came back since the last time stays the one to keep.
    if (!this.kept && !this.isHostLoading()) {
      const scene = this.host.getSceneElementsIncludingDeleted();
      this.kept = {
        scene,
        elements: [...scene],
        files: Object.values(this.host.getFiles()),
        view: savedViewOf(this.host.getAppState()),
      };
    }
    // StrictMode attaches the board again at once: only a board that stays away gives up.
    queueMicrotask(() => {
      if (this.detached) this.rejectPendingRestore();
    });
  }

  /** `<Board>` is mounted (again). A remounted Excalidraw starts empty: its scene is put back. */
  attach(): void {
    if (!this.detached) return;
    this.detached = false;
    const scene = this.host.getSceneElementsIncludingDeleted();
    if (this.kept?.scene === scene) {
      this.kept = null;
      this.trackAnswers();
      return;
    }
    this.blankScene = scene;
    this.arriving = null;
    if (this.pendingRestore) this.pendingRestore.applied = false;
  }

  /** Restore any tutor SVG files missing from Excalidraw (e.g. after async scene reset). */
  private ensureTutorFiles(): void {
    const expected = this.last?.files;
    if (!expected?.length) return;
    const present = this.host.getFiles();
    const missing = expected.filter((f) => !Object.hasOwn(present, f.id));
    if (missing.length > 0) {
      this.host.addFiles(missing);
    }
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
    this.ensureTutorFiles();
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
    this.trackAnswers();
    for (const listener of this.answerListeners) listener();
  }

  private notifyVerdicts(): void {
    this.trackAnswers();
    for (const listener of this.verdictListeners) listener();
  }

  private markVerdictStale(frameId: string): void {
    const entry = this.verdicts.get(frameId);
    if (!entry || entry.stale) return;
    this.verdicts.set(frameId, { ...entry, stale: true });
    this.notifyVerdicts();
  }

  /** Subscribe to verdict overlay updates (show, replace, clear, stale, frame delete/reset). */
  subscribeVerdicts(listener: () => void): () => void {
    this.verdictListeners.add(listener);
    return () => {
      this.verdictListeners.delete(listener);
    };
  }

  /** Active verdict entries keyed by answer frame id. */
  verdictEntries(): ReadonlyMap<string, VerdictEntry> {
    return this.verdicts;
  }

  /** Active verdict entry for an answer frame, or `null` if none is shown. */
  verdictEntry(frameId: string): VerdictEntry | null {
    return this.verdicts.get(frameId) ?? null;
  }

  /** Active contract `Verdict` for an answer frame, or `null` if none is shown. */
  verdict(frameId: string): Verdict | null {
    return this.verdicts.get(frameId)?.verdict ?? null;
  }

  private captureAnswerFingerprint(frameId: string): string | null {
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    if (!primitive) return null;
    const state = this.answerState(frameId);
    if (primitive.check !== 'freehand') {
      return computeAnswerFingerprint(primitive, state);
    }
    try {
      const { elements } = this.frameContent(frameId);
      return computeAnswerFingerprint(primitive, state, elements);
    } catch (error) {
      if (isBoardApiError(error) && error.code === 'not_found') return null;
      throw error;
    }
  }

  /**
   * Display a validated contract `Verdict` on an answer frame (HTML tutor overlay — never writes
   * to Excalidraw elements, undo history, or `snapshotFrame` PNGs). Replaces any previous verdict
   * for that frame. Rejects invalid inputs with `invalid_input`, unknown or non-answer frames with
   * `not_found`, and mismatched `taskId` with `conflict`.
   *
   * When a fingerprint was recorded at `submitCheck`, compares it with the current answer and
   * shows the verdict as `stale` immediately if the answer changed in the meantime. The
   * fingerprint is kept until the next submit, a failed submit with the same token, frame
   * removal, question reset, or `dispose()`, so showing the verdict again still reflects the
   * comparison against the submitted answer.
   */
  showVerdict(verdict: Verdict, frameId?: string): string {
    const parsed = parseVerdictInput(verdict, frameId);
    const primitive = asAnswerPrimitive(this.doc.get(parsed.frameId));
    if (!primitive) {
      throw new BoardApiError('not_found', `no answer frame "${parsed.frameId}"`, {
        frameId: parsed.frameId,
      });
    }
    if (primitive.answer !== parsed.verdict.taskId) {
      throw new BoardApiError(
        'conflict',
        `verdict taskId "${parsed.verdict.taskId}" does not match frame "${parsed.frameId}" task "${primitive.answer}"`,
        {
          frameId: parsed.frameId,
          expectedTaskId: primitive.answer,
          taskId: parsed.verdict.taskId,
        },
      );
    }
    const submitted = this.submittedFingerprints.get(parsed.frameId);
    let stale = false;
    if (submitted !== undefined) {
      const current = this.captureAnswerFingerprint(parsed.frameId);
      stale = current === null || current !== submitted.fingerprint;
    }
    this.verdicts.set(parsed.frameId, { verdict: parsed.verdict, stale });
    const submittedCheck = this.submittedChecks.get(parsed.frameId);
    const currentView = viewStamp(this.host.getAppState());
    // A tutor frame added after this frame's submitCheck wins even if its scroll was already
    // applied; if the student moved the view since submit, keep it where they left it. Without a
    // recorded submit, the arriving verdict wins and replaces any pending frame scroll.
    const frameAddedAfterSubmit =
      submittedCheck !== undefined && this.frameSeq > submittedCheck.seq;
    const movedSinceSubmit =
      submittedCheck !== undefined && !sameView(submittedCheck.view, currentView);
    if (frameAddedAfterSubmit || movedSinceSubmit) {
      this.pendingVerdictScroll = null;
    } else {
      this.pendingScroll = null;
      this.pendingVerdictScroll = {
        frameId: parsed.frameId,
        from: submittedCheck ? submittedCheck.view : currentView,
        size: null,
      };
    }
    this.notifyVerdicts();
    return parsed.frameId;
  }

  /**
   * Remove any verdict displayed on an answer frame. Rejects invalid frame ids with
   * `invalid_input` and unknown or non-answer frames with `not_found`. Returns `true` if a
   * verdict was removed.
   */
  clearVerdict(frameId: string): boolean {
    const idResult = BoardElementId.safeParse(frameId);
    if (!idResult.success) {
      throw new BoardApiError(
        'invalid_input',
        `clearVerdict: invalid frameId "${frameId}"`,
        idResult.error.issues,
      );
    }
    if (!asAnswerPrimitive(this.doc.get(idResult.data))) {
      throw new BoardApiError('not_found', `no answer frame "${idResult.data}"`, {
        frameId: idResult.data,
      });
    }
    if (this.pendingVerdictScroll?.frameId === idResult.data) {
      this.pendingVerdictScroll = null;
    }
    this.verdictNeeds.delete(idResult.data);
    const deleted = this.verdicts.delete(idResult.data);
    if (deleted) this.notifyVerdicts();
    return deleted;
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
    this.setActiveAnswerFrame(frameId);
    this.notifyAnswers();
  }

  /** Keep raw numeric text verbatim and convert only unambiguous input to `AnswerValue`. */
  setAnswerRawNumber(frameId: string, raw: string): void {
    this.textEntryDone = false;
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    const unit = primitive?.check === 'number' ? primitive.unit : undefined;
    const parsed = parseAnswerNumber(raw, unit);
    const value = buildNumberAnswerValue(parsed, raw);
    const numberError = parsed.status === 'invalid' ? parsed.reason : null;
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: raw,
      numberStatus: parsed.status,
      numberError,
      value,
    });
    if (prev.rawNumber !== raw) this.markVerdictStale(frameId);
    this.setActiveAnswerFrame(frameId);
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
    this.textEntryDone = false;
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    const prevDir = prev.value?.check === 'direction' ? prev.value.value : null;
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: '',
      numberStatus: 'empty',
      numberError: null,
      value: value === null ? null : { check: 'direction', value },
    });
    if (prevDir !== value || (prev.value !== null && prev.value.check !== 'direction')) {
      this.markVerdictStale(frameId);
    }
    this.setActiveAnswerFrame(frameId);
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
    this.textEntryDone = false;
    const prev = this.answerStates.get(frameId) ?? createEmptyAnswerState();
    const prevOpt = prev.value?.check === 'choice' ? prev.value.optionId : null;
    this.answerStates.set(frameId, {
      ...prev,
      rawNumber: '',
      numberStatus: 'empty',
      numberError: null,
      value: optionId === null ? null : { check: 'choice', optionId },
    });
    if (prevOpt !== optionId || (prev.value !== null && prev.value.check !== 'choice')) {
      this.markVerdictStale(frameId);
    }
    this.setActiveAnswerFrame(frameId);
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
      if (prev.value !== null || prev.rawNumber !== '') this.markVerdictStale(frameId);
    } else {
      const parsed = AnswerValue.parse(value);
      this.answerStates.set(
        frameId,
        parsed.check === 'number'
          ? {
              ...prev,
              rawNumber: parsed.raw ?? String(parsed.value),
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
      this.markVerdictStale(frameId);
      this.setActiveAnswerFrame(frameId);
    }
    this.notifyAnswers();
  }

  answerValue(frameId: string): AnswerValue | null {
    return this.answerStates.get(frameId)?.value ?? null;
  }

  /**
   * The student interacted with an answer frame (widget focus or input, ink in the frame): it
   * becomes the frame `submitCheck()` sends without an explicit id.
   */
  markInteraction(frameId: string): void {
    // Focus alone moves the target of `answerStatus()`, so host subscribers must hear about it.
    if (this.setActiveAnswerFrame(frameId)) this.notifyAnswers();
  }

  /** `markInteraction` without the notification; returns whether the active frame changed. */
  private setActiveAnswerFrame(frameId: string): boolean {
    if (!asAnswerPrimitive(this.doc.get(frameId))) return false;
    const changed = this.activeAnswerFrameId !== frameId;
    this.activeAnswerFrameId = frameId;
    this.sentAnswerFrames.delete(frameId);
    return changed;
  }

  /**
   * Bring the answer mark index up to date (cheap when nothing changed: only edited marks are
   * recomputed) and make the frame the student has just drawn or typed in the active one.
   */
  private refreshInk(): void {
    const prevActive = this.activeAnswerFrameId;
    const { touched, erased, changed } = this.ink.update(
      this.host.getSceneElements(),
      this.answerIds,
      this.excludedElementIds,
      this.excludedVersion,
    );
    const last = touched.at(-1);
    if (last !== undefined) {
      // A mark may cross several frames: keep the current one if it is among them.
      const active = this.activeAnswerFrameId;
      this.setActiveAnswerFrame(active !== null && touched.includes(active) ? active : last);
    }
    if (this.verdicts.size > 0) {
      for (const id of touched) this.markVerdictStale(id);
      for (const id of erased) this.markVerdictStale(id);
    }
    if (changed || this.activeAnswerFrameId !== prevActive) this.answerMarkCountsDirty = true;
  }

  private isEditingText(): boolean {
    return Boolean(this.host.getAppState().editingTextElement);
  }

  /** Number of counted student answer marks (strokes, text, lines, arrows, shapes) in a frame. */
  countStudentAnswerMarksInFrame(frameId: string): number {
    this.refreshInk();
    return this.ink.count(frameId);
  }

  /**
   * `onChange` hook: notify overlay subscribers when a frame's answer mark count or text-editing
   * state changed.
   */
  notifyIfAnswerMarksChanged(): void {
    this.refreshInk();
    const editingText = this.isEditingText();
    const editingChanged = editingText !== this.wasEditingText;
    this.wasEditingText = editingText;
    if (!this.answerMarkCountsDirty && !editingChanged) return;
    this.answerMarkCountsDirty = false;
    this.notifyAnswers();
  }

  private resolveTargetAnswerFrameId(
    explicitFrameId?: string,
    requireConfidence = true,
    allowSingleUnsent = false,
  ): string | null {
    if (explicitFrameId !== undefined) {
      return asAnswerPrimitive(this.doc.get(explicitFrameId)) ? explicitFrameId : null;
    }
    this.refreshInk();
    if (this.activeAnswerFrameId !== null) return this.activeAnswerFrameId;
    const unsent = [...this.answerIds].filter((id) => !this.sentAnswerFrames.has(id));
    const ready = unsent.filter((id) =>
      requireConfidence ? this.canSubmitAnswer(id) : this.canSubmitAnswerWithoutConfidence(id),
    );
    if (ready.length === 1) return ready[0] ?? null;
    if (allowSingleUnsent && ready.length === 0 && unsent.length === 1) {
      return unsent[0] ?? null;
    }
    return null;
  }

  private submitContext(frameId: string) {
    const primitive = asAnswerPrimitive(this.doc.get(frameId));
    if (!primitive) return null;
    return {
      primitive,
      state: this.answerState(frameId),
      answerMarkCount:
        primitive.check === 'freehand' ? this.countStudentAnswerMarksInFrame(frameId) : 0,
      isEditingText: primitive.check === 'freehand' ? this.isEditingText() : false,
      pending: this.checkPending,
      inFlight: this.inFlightChecks.has(frameId),
    };
  }

  /** Whether «Перевір» is enabled for `frameId` (requires confidence). */
  canSubmitAnswer(frameId: string): boolean {
    const ctx = this.submitContext(frameId);
    return ctx !== null && canSubmitAnswer(ctx);
  }

  /** Whether `frameId` has a submittable answer ignoring confidence (used by host UI). */
  canSubmitAnswerWithoutConfidence(frameId: string): boolean {
    const ctx = this.submitContext(frameId);
    return ctx !== null && canSubmitAnswerWithoutConfidence(ctx);
  }

  /**
   * Current answerable frame status without requiring confidence (for host-driven «Check» UI).
   * Returns a stable object reference when `{ frameId, ready, pending }` has not changed so it
   * works directly with React's `useSyncExternalStore`.
   */
  answerStatus(frameId?: string): AnswerStatus | null {
    const targetId = this.resolveTargetAnswerFrameId(frameId, false, true);
    const cacheKey = frameId === undefined ? '' : `id:${frameId}`;
    const next: AnswerStatus | null =
      targetId === null
        ? null
        : {
            frameId: targetId,
            ready: this.canSubmitAnswerWithoutConfidence(targetId),
            pending: this.checkPending || this.inFlightChecks.has(targetId),
          };
    const prev = this.answerStatusCache.get(cacheKey);
    if (prev === next) {
      if (prev === undefined) this.answerStatusCache.set(cacheKey, null);
      return null;
    }
    if (
      prev !== undefined &&
      prev !== null &&
      next !== null &&
      prev.frameId === next.frameId &&
      prev.ready === next.ready &&
      prev.pending === next.pending
    ) {
      return prev;
    }
    this.answerStatusCache.set(cacheKey, next);
    return next;
  }

  /** Payload that would be sent to `onCheck` for `frameId`, or `null` if disabled/pending. */
  buildCheckPayload(frameId: string, options?: SubmitCheckOptions): AnswerCheckPayload | null {
    const ctx = this.submitContext(frameId);
    return ctx === null ? null : buildCheckPayload(frameId, ctx, options);
  }

  /**
   * Submit an answer frame using the same enabled rule as the «Перевір» button.
   *
   * Without `frameId` (host hotkey or chat «Check») the target is, in this order:
   * 1. the frame the student interacted with last: focus or input in its widgets, or a stroke
   *    drawn or edited inside it. If it is not ready nothing is sent — never another frame;
   * 2. if there is no such frame (nothing touched yet, or it was removed, got a new question, or
   *    was already sent when a new answer frame appeared): the only ready frame that has not
   *    been sent since its last interaction;
   * 3. otherwise (none or several ready) nothing is sent.
   *
   * Confidence is mandatory: pass `options.confidence` or choose it in the frame; without either
   * this returns `false`.
   *
   * Double submission is blocked while the host's `pending` is set, while the promise returned by
   * `onCheck` is unsettled, or for `VOID_CHECK_GUARD_MS` when `onCheck` returns nothing.
   * Returns `true` if `onCheck` was invoked.
   */
  submitCheck(frameId?: string, onCheck?: OnCheckCallback, options?: SubmitCheckOptions): boolean {
    const requireConfidence = options?.confidence === undefined;
    const targetId = this.resolveTargetAnswerFrameId(frameId, requireConfidence);
    if (!targetId || !onCheck) return false;
    const payload = this.buildCheckPayload(targetId, options);
    if (!payload) return false;
    this.activeAnswerFrameId = targetId;
    this.sentAnswerFrames.add(targetId);
    // Guard before calling out, so a re-entrant submit from `onCheck` is refused too.
    const token = Symbol(targetId);
    this.inFlightChecks.set(targetId, token);
    this.submittedChecks.set(targetId, {
      token,
      seq: this.frameSeq,
      view: viewStamp(this.host.getAppState()),
    });
    const fingerprint = this.captureAnswerFingerprint(targetId);
    if (fingerprint !== null) {
      this.submittedFingerprints.set(targetId, { token, fingerprint });
    } else {
      this.submittedFingerprints.delete(targetId);
    }
    const release = () => {
      // The frame may have got a new question (and a new submit) in the meantime.
      if (this.inFlightChecks.get(targetId) !== token) return;
      this.inFlightChecks.delete(targetId);
      this.notifyAnswers();
    };
    const fail = () => {
      if (this.inFlightChecks.get(targetId) === token) this.sentAnswerFrames.delete(targetId);
      if (this.submittedFingerprints.get(targetId)?.token === token) {
        this.submittedFingerprints.delete(targetId);
      }
      if (this.submittedChecks.get(targetId)?.token === token) {
        this.submittedChecks.delete(targetId);
      }
      release();
    };
    let result: void | Promise<void>;
    try {
      result = onCheck(payload);
    } catch (error) {
      fail();
      throw error;
    }
    this.notifyAnswers();
    // Sent (Ctrl+Enter keeps the focus in the number field): the student is no longer typing.
    this.textEntryDone = true;
    this.flushPendingScroll();
    if (typeof result?.then !== 'function') {
      const timer = setTimeout(() => {
        this.voidCheckTimers.delete(timer);
        release();
      }, VOID_CHECK_GUARD_MS);
      this.voidCheckTimers.add(timer);
      return true;
    }
    void result.then(release, (error: unknown) => {
      fail();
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
    const excluded = this.excludedElementIds.get(frameId);
    const elements = all.filter(
      (e) =>
        !(excluded?.has(e.id) && !isTutor(e) && e.type !== 'frame') &&
        isElementInFrameSnapshot(e, frame),
    );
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

  /**
   * Clear all non-tutor elements from the board while keeping the tutor layer intact.
   * Recorded with `CaptureUpdateAction.IMMEDIATELY` so the student can undo it with Ctrl+Z;
   * `guard()` runs right after as the same second line of defence as Excalidraw's ClearCanvas.
   * Returns the number of student elements cleared.
   */
  clearStudentLayer(): number {
    const all = this.host.getSceneElementsIncludingDeleted();
    let cleared = 0;
    const next = all.map((el) => {
      if (el.isDeleted || isTutor(el)) return el;
      cleared++;
      return newElementWith(el, { isDeleted: true });
    });
    if (cleared === 0) return 0;
    this.host.updateScene({
      elements: next,
      appState: { selectedElementIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this.guard();
    this.refreshInk();
    this.answerMarkCountsDirty = false;
    this.notifyAnswers();
    return cleared;
  }

  /**
   * Set Excalidraw's canvas background colour (`null` or blank resets to `#ffffff`).
   * Recorded with `CaptureUpdateAction.NEVER` so it does not pollute the student's undo stack.
   */
  setCanvasBackground(color: string | null): void {
    const next = color === null || color.trim().length === 0 ? DEFAULT_CANVAS_BACKGROUND : color;
    this.host.updateScene({
      appState: { viewBackgroundColor: next },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  /** Board elements of the tutor document (for serialisation and tests). */
  documentElements(): readonly BoardElement[] {
    return this.doc.list();
  }

  // --- Saving and restoring (BOARD-12) ---------------------------------------------------------

  /**
   * The whole board as JSON text: the tutor document (its scene is rebuilt from it), the
   * student layer as it is, answers, verdicts and the view. Writing it somewhere is up to the
   * host. Throws `not_ready` whenever Excalidraw does not hold the board: before it has started,
   * while a restore is pending and after `<Board>` was unmounted. An empty scene must never
   * overwrite a good save.
   */
  serialize(): BoardSave {
    if (!this.isSettled()) {
      throw new BoardSaveError('not_ready', 'the board is not mounted or is still being restored');
    }
    this.trackChanges();
    const { studentJson, studentIds, order, skipped } = this.studentWriter.write(
      this.host.getSceneElementsIncludingDeleted(),
      this.host.getFiles(),
      new Set(this.canonical.keys()),
    );
    const pictures = this.doc.list().flatMap(({ id, primitive }): [string, Size][] => {
      const src = mermaidSource(primitive);
      if (src === null) return [];
      const drawn = this.mermaid.get(src);
      const size = drawn ? { w: drawn.width, h: drawn.height } : this.savedPictures.get(id);
      return size ? [[id, size]] : [];
    });
    const kept = [...this.spaceBelow].filter(([, space]) => space > 0);
    const rest: Omit<SavedBoard, 'student'> = {
      format: SAVED_BOARD_FORMAT,
      version: SAVED_BOARD_VERSION,
      tutor: {
        elements: [...this.doc.list()],
        language: this.lessonLanguage ?? this.language,
        seq: this.doc.lastSeq,
        layoutWidth: this.frozenLayoutWidth,
        ...(pictures.length > 0 ? { pictures: Object.fromEntries(pictures) } : {}),
        ...(kept.length > 0 ? { spaceBelow: Object.fromEntries(kept) } : {}),
      },
      order,
      answers: this.savedAnswers().flatMap(({ excluded, ...answer }) => {
        const left = excluded?.filter((id) => studentIds.has(id)) ?? [];
        const saved = { ...answer, ...(left.length > 0 ? { excluded: left } : {}) };
        return isDefaultAnswer(saved) ? [] : [saved];
      }),
      activeAnswer: this.activeAnswerFrameId,
      verdicts: [...this.verdicts].map(([frameId, { verdict, stale }]) => ({
        frameId,
        verdict,
        stale,
      })),
      view: savedViewOf(this.host.getAppState()),
    };
    const json = `${JSON.stringify(rest).slice(0, -1)},"student":${studentJson}}`;
    if (json.length > MAX_SAVE_LENGTH || studentIds.size > MAX_STUDENT_ELEMENTS) {
      throw new BoardSaveError('too_large', 'the board is too large to be read back from a save');
    }
    return {
      json,
      revision: this.changes.revision,
      skipped,
    };
  }

  /**
   * Replace everything on the board with a save (JSON text or parsed value). Rejects with a
   * `BoardSaveError` and leaves the board as it was if the save is damaged, newer than this
   * application or has content the board cannot render, or with `not_ready` if the board is
   * unmounted before the save is on it.
   *
   * Resolves once the board shows the save, view included. Right after mounting that is not
   * immediate: Excalidraw resets its scene when its asynchronous start finishes, so the restore
   * waits for it and tutor commands are refused with `not_ready` until then. Restored content is
   * not in the undo history, curves stand at their final position without playing, and the board
   * counts as saved.
   */
  restore(input: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.disposed || this.detached || this.pendingRestore) {
        throw new BoardSaveError('not_ready', 'the board is removed or already being restored');
      }
      const board = parseSavedBoard(input);
      // Excalidraw mutates its elements in place: never hand it the caller's own objects.
      const own = typeof input === 'string' ? board : structuredClone(board);
      const sources = own.tutor.elements.flatMap(({ primitive }) => {
        const src = mermaidSource(primitive);
        return src === null || this.mermaid.get(src) ? [] : [src];
      });
      if (sources.length === 0) {
        const prepared = this.prepareRestore(own);
        this.pendingRestore = { prepared, applied: false, resolve, reject };
        this.advanceRestore();
        return;
      }
      const pending: PendingRestore = {
        prepared: null,
        applied: false,
        resolve,
        reject,
      };
      this.pendingRestore = pending;
      void this.drawForRestore(sources, own, pending);
    });
  }

  private async drawForRestore(
    sources: readonly string[],
    board: SavedBoard,
    pending: PendingRestore,
  ): Promise<void> {
    try {
      for (const src of sources) {
        // One diagram that does not draw any more must not lock the student out of the lesson: its
        // text stays in the document, a note takes its place, the next restore tries again.
        await this.mermaid.prepare(src).catch((error: unknown) => {
          const why = isBoardApiError(error) ? error.message : 'an unexpected error';
          console.warn(`[board] a saved diagram is shown as a note: ${why}`);
        });
      }
      // Rejected meanwhile: the board was removed.
      if (this.pendingRestore !== pending) return;
      pending.prepared = this.prepareRestore(board);
    } catch (error) {
      if (this.pendingRestore !== pending) return;
      this.pendingRestore = null;
      pending.reject(
        isBoardApiError(error)
          ? new BoardSaveError('unsupported_content', error.message, error.details)
          : error,
      );
      return;
    }
    if (this.isHostLoading()) return;
    // A remounted board that was about to get its scene back gets the restored one instead.
    this.blankScene = null;
    this.kept = null;
    this.advanceRestore();
  }

  /**
   * `onChange` hook (Excalidraw does not call it before it has loaded): finish what waited for
   * Excalidraw. `true`: the scene is not the board's yet, or was replaced just now and the hook
   * runs again for the new one, so there is nothing else to do for this call.
   */
  flushPendingRestore(): boolean {
    if (this.detached || this.isHostLoading()) return this.detached || this.blankScene !== null;
    this.blankScene = null;
    if (this.pendingRestore?.prepared) {
      this.kept = null;
      return this.advanceRestore();
    }
    if (!this.kept) return false;
    const { elements, files, view } = this.kept;
    this.kept = null;
    if (files.length > 0) this.host.addFiles([...files]);
    this.putScene(elements, view);
    // Only if the tutor went on while the board was away: a sync gives all ink new versions.
    if (this.isDocChanged()) this.syncScene();
    this.trackAnswers();
    return true;
  }

  /** Take the pending restore as far as Excalidraw allows. Returns whether it wrote the scene. */
  private advanceRestore(): boolean {
    const pending = this.pendingRestore;
    if (!pending?.prepared || this.isHostLoading()) return false;
    const write = !pending.applied;
    if (write) {
      try {
        this.applyRestore(pending.prepared);
      } catch (error) {
        this.pendingRestore = null;
        pending.reject(error);
        return true;
      }
      pending.applied = true;
    }
    if (this.hasViewArrived()) {
      this.pendingRestore = null;
      pending.resolve();
    }
    return write;
  }

  private isHostLoading(): boolean {
    // Right after a remount `isLoading` is still that of the previous life.
    if (this.blankScene && this.blankScene === this.host.getSceneElementsIncludingDeleted()) {
      return true;
    }
    const appState: Partial<AppState> = this.host.getAppState();
    return appState.isLoading === true;
  }

  /** Whether Excalidraw holds the whole board right now. */
  private isSettled(): boolean {
    return (
      !this.disposed &&
      !this.detached &&
      !this.pendingRestore &&
      !this.kept &&
      !this.isHostLoading() &&
      this.hasViewArrived()
    );
  }

  /** Replace the scene and the view, outside the undo history. */
  private putScene(elements: readonly SceneElement[], view: SavedView): void {
    const arriving = {
      zoom: { value: view.zoom as AppState['zoom']['value'] },
      selectedElementIds: {},
      selectedGroupIds: {},
    };
    this.host.updateScene({
      elements,
      appState: {
        ...arriving,
        scrollX: view.scrollX,
        scrollY: view.scrollY,
        viewBackgroundColor: view.background,
        editingGroupId: null,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.arriving = arriving;
  }

  /**
   * React applies `appState` later than Excalidraw replaces its elements. The student may already
   * have zoomed or selected something in between, so one of the values is proof enough.
   */
  private hasViewArrived(): boolean {
    const { arriving } = this;
    if (!arriving) return true;
    const now = this.host.getAppState();
    const arrived =
      now.zoom === arriving.zoom ||
      now.selectedElementIds === arriving.selectedElementIds ||
      now.selectedGroupIds === arriving.selectedGroupIds;
    if (arrived) this.arriving = null;
    return arrived;
  }

  private prepareRestore(board: SavedBoard): PreparedRestore {
    const shifts = new Map<string, number>();
    try {
      for (const { id, primitive } of board.tutor.elements) {
        assertSupported(primitive);
        if ('curve' in primitive) shifts.set(id, primitive.shift?.to ?? 0);
      }
      const spec = buildTutorScene(board.tutor.elements, {
        catalog: this.catalog,
        mermaid: this.mermaid,
        savedPictures: savedPicturesOf(board),
        pictureFailure: this.pictureFailure?.(),
        shifts,
        answerTitle: this.answerTitle,
        language: board.tutor.language,
        spaceBelow: savedSpaceBelow(board),
        ...(board.tutor.layoutWidth !== null ? { viewportWidth: board.tutor.layoutWidth } : {}),
      });
      const tutor: SceneElement[] = tutorElementsOf(spec);
      const student = reviveStudent(board.student.elements) as unknown as SceneElement[];
      const elements = mergeLayers<SceneElement>(
        tutor.map((e) => ({ ...e, index: null })),
        student,
        board.order,
      );
      return { board, spec, shifts, elements };
    } catch (error) {
      if (!isBoardApiError(error)) throw error;
      throw new BoardSaveError('unsupported_content', error.message, error.details);
    }
  }

  /** Excalidraw goes first: if it fails, the scene is put back and nothing else has changed. */
  private applyRestore({ board, spec, shifts, elements }: PreparedRestore): void {
    const files = [...spec.files, ...(board.student.files as unknown as BinaryFileData[])];
    const previous = [...this.host.getSceneElementsIncludingDeleted()];
    const previousView = savedViewOf(this.host.getAppState());
    try {
      if (files.length > 0) this.host.addFiles(files);
      this.putScene(elements, board.view);
      this.host.history?.clear();
    } catch (error) {
      try {
        this.putScene(previous, previousView);
      } catch {
        // Excalidraw is broken altogether; the first error says why.
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new BoardSaveError('unsupported_content', `Excalidraw refused the save: ${reason}`);
    }

    for (const id of this.curveSpecs.keys()) this.animator.forget(id);
    this.curveSpecs.clear();
    this.shifts.clear();
    this.doc.load(board.tutor.elements, board.tutor.seq);
    for (const { id, primitive } of board.tutor.elements) {
      if (!('curve' in primitive)) continue;
      const shift = primitive.shift ?? null;
      this.curveSpecs.set(id, shift);
      this.shifts.set(id, shifts.get(id) ?? 0);
      if (shift) this.animator.register(id, shift.from, shift.to, this.animationDurationMs);
    }
    this.frozenLayoutWidth = board.tutor.elements.length > 0 ? board.tutor.layoutWidth : null;
    this.lessonLanguage = board.tutor.elements.length > 0 ? board.tutor.language : null;
    this.savedPictures = savedPicturesOf(board);
    this.last = spec;

    this.pendingScroll = null;
    this.pendingVerdictScroll = null;
    this.latestFrame = null;
    this.autoPlaced = null;
    this.textEntryDone = false;
    for (const timer of this.voidCheckTimers) clearTimeout(timer);
    this.voidCheckTimers.clear();
    this.inFlightChecks.clear();
    this.submittedFingerprints.clear();
    this.submittedChecks.clear();
    this.answerStatusCache.clear();

    this.answerStates.clear();
    this.answerKeys.clear();
    this.sentAnswerFrames.clear();
    this.excludedElementIds.clear();
    this.excludedVersion++;
    for (const answer of board.answers) {
      this.answerStates.set(answer.frameId, this.answerStateOf(answer));
      if (answer.sent) this.sentAnswerFrames.add(answer.frameId);
      if (answer.excluded) this.excludedElementIds.set(answer.frameId, new Set(answer.excluded));
    }
    reconcileAnswerStates(this.answerStates, this.answerKeys, board.tutor.elements);
    this.answerIds = new Set(this.answerKeys.keys());
    this.activeAnswerFrameId = board.activeAnswer;
    this.verdictNeeds.clear();
    this.spaceBelow = savedSpaceBelow(board);
    this.verdicts.clear();
    for (const { frameId, verdict, stale } of board.verdicts) {
      this.verdicts.set(frameId, { verdict, stale });
    }

    this.refreshCanonical();
    // Restored ink is not new ink: it must neither pick the active frame nor age a verdict.
    this.ink.update(
      this.host.getSceneElements(),
      this.answerIds,
      this.excludedElementIds,
      this.excludedVersion,
    );
    this.answerMarkCountsDirty = false;

    this.seen = {
      scene: sceneStamp(this.host.getSceneElementsIncludingDeleted()),
      view: { scrollX: board.view.scrollX, scrollY: board.view.scrollY, zoom: board.view.zoom },
      background: board.view.background,
    };
    this.seenDoc = [...this.doc.list()];
    this.seenAnswers = this.answersKey();
    notifySafely(() => this.changes.reset());
    notifySafely(() => this.notifyAnswers());
    notifySafely(() => this.notifyVerdicts());
  }

  private answerStateOf(answer: SavedAnswer): AnswerFrameState {
    const { confidence, value } = answer;
    const ownRaw = value?.check === 'number' ? (value.raw ?? '') : '';
    const rawNumber = answer.rawNumber ?? ownRaw;
    if (value !== null) {
      const numberStatus = value.check === 'number' ? 'valid' : 'empty';
      return { confidence, rawNumber, numberStatus, numberError: null, value };
    }
    const primitive = asAnswerPrimitive(this.doc.get(answer.frameId));
    const unit = primitive?.check === 'number' ? primitive.unit : undefined;
    const parsed = parseAnswerNumber(rawNumber, unit);
    return {
      confidence,
      rawNumber,
      numberStatus: parsed.status,
      numberError: parsed.status === 'invalid' ? parsed.reason : null,
      value: null,
    };
  }

  private savedAnswers(): SavedAnswer[] {
    return [...this.answerIds].map((frameId) => {
      const { confidence, value, rawNumber } = this.answerState(frameId);
      const ownRaw = value?.check === 'number' ? (value.raw ?? '') : '';
      const excluded = this.excludedElementIds.get(frameId);
      return {
        frameId,
        confidence,
        value,
        ...(rawNumber !== ownRaw ? { rawNumber } : {}),
        // The answer to a check that is still running would be lost: let the student send again.
        sent: this.sentAnswerFrames.has(frameId) && !this.inFlightChecks.has(frameId),
        ...(excluded && excluded.size > 0 ? { excluded: [...excluded] } : {}),
      };
    });
  }

  private answersKey(): string {
    const answers = this.savedAnswers().filter((a) => !isDefaultAnswer(a));
    return JSON.stringify([answers, this.activeAnswerFrameId, [...this.verdicts]]);
  }

  private trackAnswers(): void {
    // Seen again by `attach`: an unmounted board must not ask the host for a save.
    if (this.detached) return;
    const next = this.answersKey();
    if (next === this.seenAnswers) return;
    this.seenAnswers = next;
    this.changes.touch();
  }

  private isDocChanged(): boolean {
    const doc = this.doc.list();
    return doc.length !== this.seenDoc.length || doc.some((e, i) => e !== this.seenDoc[i]);
  }

  /** `onChange` hook: notice edits of either layer, the order, the view and the background. */
  trackChanges(): void {
    if (!this.isSettled()) return;
    if (this.isDocChanged()) {
      this.seenDoc = [...this.doc.list()];
      this.changes.touch();
    }
    const elements = this.host.getSceneElementsIncludingDeleted();
    const appState: Partial<AppState> = this.host.getAppState();
    const prev = this.seen;
    const next = {
      scene: sceneStamp(elements),
      view: viewStamp(appState),
      background: appState.viewBackgroundColor || DEFAULT_CANVAS_BACKGROUND,
    };
    if (
      prev &&
      prev.scene === next.scene &&
      prev.background === next.background &&
      sameView(prev.view, next.view)
    ) {
      return;
    }
    this.seen = next;
    // The first look at an untouched board is the starting point, not a change.
    if (prev || elements.some((e) => !e.isDeleted)) this.changes.touch();
  }

  /**
   * Whether the board differs from what was last restored or marked as saved. Always `false`
   * after `<Board>` was unmounted: there is nothing left to save then.
   */
  hasUnsavedChanges(): boolean {
    if (this.detached || this.disposed) return false;
    this.trackChanges();
    return this.changes.dirty;
  }

  /** The save with this `revision` is written. Changes made since stay unsaved. */
  markSaved(revision: number): void {
    this.changes.markSaved(revision);
  }

  /**
   * Called on every change worth saving, up to once per frame while the student draws: only
   * (re)start a pause timer here and call `serialize()` when it fires.
   */
  subscribeChanges(listener: () => void): () => void {
    return this.changes.subscribe(listener);
  }
}
