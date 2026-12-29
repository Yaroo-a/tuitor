// <Board/>: Excalidraw 0.18.1 + tutor layer + pen add-on + neutral answer-frame overlay.
// Fully offline (QUESTIONS п.19): no library, no external links in the menu/help, no AI, no
// embeds, no export to excalidraw.com.
import './asset-path';
import '@excalidraw/excalidraw/index.css';
import './board.css';
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { systemLanguage, type Language, type PenColor, type Verdict } from '@tutor/contracts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AnswerFramesOverlay,
  type AnswerStatus,
  type CheckControlsMode,
  type OnCheckCallback,
  type PartialAnswerFrameLabels,
  type SubmitCheckOptions,
  type ViewportTransform,
} from './answer';
import { createBoardApi, type ExtendedBoardApi } from './api';
import { BoardController, type BoardSave } from './controller';
import { initialBoardData } from './initial-data';
import { panelKind, type PanelKind } from './panel-kind';
import { DEFAULT_PEN_COLOR, PEN_PALETTE, publishColorNames } from './pen-colors';
import { measureInsets } from './panel-inset';
import { installPenAddon, type PenAddon } from './pen/addon';
import { installArrowDrag } from './arrow-drag';
import { createPointerTracker } from './pointer-tracker';
import { ShapeBackground } from './shape-background';
import { publishStrokeWidths, StrokeWidths } from './stroke-width';
import { installToolWatch, type ToolWatch } from './tool-keys';
import { PICTURE_FAILURE, PICTURE_FAILURE_EN } from './tutor/scene';
import { verdictFoldLabels, VerdictOverlay, type PartialVerdictLabels } from './verdict';
import { installWheelForwarder } from './wheel-forward';

export { INITIAL_BOARD_DATA, STUDENT_DEFAULT_STROKE_COLOR } from './initial-data';

export type BoardTheme = 'light' | 'dark';

/** Everything a host needs once the board is mounted. */
export interface BoardHandle {
  /** Validated facade over the tutor layer (contract `BoardApi` + curve `replay`). */
  api: ExtendedBoardApi;
  controller: BoardController;
  excalidraw: ExcalidrawImperativeAPI;
  pen: PenAddon;
  /**
   * Submit an answer frame using the same enabled rule and `onCheck` callback as «Перевір»
   * (for host-bound hotkeys such as Ctrl/Cmd+Enter or the host's chat «Check» button).
   *
   * Confidence is mandatory: pass `options.confidence` or choose it in the frame. In
   * `checkControls="host"` mode, calling `submitCheck()` without `options.confidence` (including
   * the legacy keyboard hotkey path) always returns `false` instead of submitting silently.
   */
  submitCheck: (frameId?: string, options?: SubmitCheckOptions) => boolean;
  /**
   * Current answerable frame status without requiring confidence. Returns a stable object
   * reference when unchanged so it works directly with `useSyncExternalStore`.
   */
  answerStatus: (frameId?: string) => AnswerStatus | null;
  /** Subscribe to answer-frame state, mark, editing, pending, or scene-frame updates. */
  subscribeAnswers: (listener: () => void) => () => void;
  /** Clear the student's layer (undoable; tutor layer stays intact via guard). */
  clearStudentLayer: () => number;
  /** Set the canvas background colour (`null` or empty resets to white). */
  setCanvasBackground: (color: string | null) => void;
  /** Display a validated contract `Verdict` over an answer frame (HTML tutor layer). */
  showVerdict: (verdict: Verdict, frameId?: string) => string;
  /** Remove any verdict overlay displayed for an answer frame. */
  clearVerdict: (frameId: string) => boolean;
  /**
   * The whole board as versioned JSON text. The package writes no files and has no save timer:
   * write `json`, then call `markSaved(revision)`. Throws `BoardSaveError('not_ready')` until
   * Excalidraw has started, while a restore is pending and after `<Board>` was unmounted: make
   * the last save before that, or in the `useLayoutEffect` cleanup of a parent.
   */
  serialize: () => BoardSave;
  /**
   * Replace the board with a save (JSON text or parsed value); may be called right from
   * `onReady`. Await it before sending tutor commands. Rejects with a typed `BoardSaveError`
   * and an unchanged board if the save cannot be used: keep that file, do not save over it.
   */
  restore: (saved: unknown) => Promise<void>;
  /** Whether anything differs from the last restored or saved state; `false` once unmounted. */
  hasUnsavedChanges: () => boolean;
  /** Tell the board that the save with this revision is written. */
  markSaved: (revision: number) => void;
  /** Called on every change worth saving, also while a stroke is drawn: debounce in the host. */
  subscribeChanges: (listener: () => void) => () => void;
}

export interface BoardProps {
  onReady?: (handle: BoardHandle) => void;
  /** Fixed theme; by default the board follows `prefers-color-scheme`. */
  theme?: BoardTheme;
  /** Interface language: Excalidraw and the board's own words. The board has no default. */
  langCode: string;
  /**
   * Language of the lesson, for the names the board itself writes, e.g. of curves; the interface
   * language if not given. A lesson keeps the one it was started in, also when it is reopened.
   */
  lessonLanguage?: Language | undefined;
  className?: string;
  /** Extra UI rendered top-right (lesson controls). */
  renderTopRightUI?: () => ReactNode;
  /**
   * Optional compact control rendered top-left in the toolbar row (e.g. «Кейс 3/6 ▾», ~44 px high).
   * The wrapper keeps `pointer-events: none` so pen strokes reach the canvas around the control;
   * expanded menus/popovers should be positioned absolutely by the host.
   */
  renderTopLeft?: (() => ReactNode) | undefined;
  /**
   * Where confidence radios and the «Перевір» button live (default `'frame'`). With `'host'`,
   * the answer frame omits them and frees the footer space; number, direction, and choice inputs
   * stay in the frame.
   */
  checkControls?: CheckControlsMode | undefined;
  /**
   * Text scale of the operating system (1 = normal) if it enlarges the page, as on Wayland: new
   * strokes are thinner by as much, so they look the same. The page cannot find it out itself.
   */
  textScale?: number | undefined;
  /**
   * Pen colour from the settings (`penColor` of the config, blue by default). A change applies to
   * new strokes at once; what is drawn keeps its colour. The student may still pick another one.
   */
  penColor?: PenColor | undefined;
  /** Called when the student submits an answer frame (button or `handle.submitCheck`). */
  onCheck?: OnCheckCallback | undefined;
  /** Host-controlled pending state while a check request is in flight (prevents double submit). */
  pending?: boolean | undefined;
  /** Replaceable labels for answer-frame widgets (Ukrainian defaults). */
  labels?: PartialAnswerFrameLabels | undefined;
  /** Replaceable labels and symbols for verdict overlays (neutral Ukrainian defaults). */
  verdictLabels?: PartialVerdictLabels | undefined;
}

/** Excalidraw UI that would reach the network or a web page is switched off here. */
export const UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveAsImage: false,
    saveToActiveFile: false,
    toggleTheme: null,
  },
} as const;

/** Sidebar tab of Excalidraw's library (libraries.excalidraw.com): never opened. */
export const LIBRARY_TAB = 'library';

const INITIAL_VIEWPORT: ViewportTransform = { scrollX: 0, scrollY: 0, zoom: 1 };
const ZERO_OFFSET = { x: 0, y: 0 } as const;

const systemTheme = (): BoardTheme =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';

function useSystemTheme(): BoardTheme {
  const [theme, setTheme] = useState<BoardTheme>(systemTheme);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setTheme(systemTheme());
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return theme;
}

/**
 * The menu is empty and its button is hidden (`board.css`). It has to be mounted all the same:
 * without a `<MainMenu>` Excalidraw shows its own, with links to excalidraw.com and GitHub.
 */
export function BoardMainMenu() {
  return <MainMenu>{null}</MainMenu>;
}

export function Board({
  onReady,
  theme,
  langCode,
  lessonLanguage = systemLanguage(langCode),
  className,
  renderTopRightUI,
  renderTopLeft,
  checkControls = 'frame',
  textScale = 1,
  penColor = DEFAULT_PEN_COLOR,
  onCheck,
  pending = false,
  labels,
  verdictLabels,
}: BoardProps) {
  const systemThemeValue = useSystemTheme();
  const effectiveTheme = theme ?? systemThemeValue;
  const hasTopLeft = Boolean(renderTopLeft);
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null);
  const [activeController, setActiveController] = useState<BoardController | null>(null);
  const [viewport, setViewport] = useState<ViewportTransform>(INITIAL_VIEWPORT);
  const [offset, setOffset] = useState<{ readonly x: number; readonly y: number }>(ZERO_OFFSET);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controller = useRef<BoardController | null>(null);
  const handle = useRef<BoardHandle | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onCheckRef = useRef(onCheck);
  onCheckRef.current = onCheck;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const checkControlsRef = useRef<CheckControlsMode>(checkControls);
  checkControlsRef.current = checkControls;

  const langCodeRef = useRef(langCode);
  langCodeRef.current = langCode;
  const answerTitle = labels?.answerFrameAria;
  const answerTitleRef = useRef(answerTitle);
  answerTitleRef.current = answerTitle;
  useEffect(() => controller.current?.setAnswerTitle(answerTitle), [answerTitle]);
  const lessonLanguageRef = useRef(lessonLanguage);
  lessonLanguageRef.current = lessonLanguage;
  useEffect(() => controller.current?.setLanguage(lessonLanguage), [lessonLanguage]);
  const allVerdictLabels = useMemo(
    () => ({ ...verdictFoldLabels(langCode), ...verdictLabels }),
    [langCode, verdictLabels],
  );

  const toolWatch = useRef<ToolWatch | null>(null);
  const [strokeWidths] = useState(() => new StrokeWidths());
  strokeWidths.textScale = textScale;

  publishColorNames(langCode);
  const [shapeBackground] = useState(() => new ShapeBackground());
  const [panel, setPanel] = useState<PanelKind>('pen');
  const [initialData] = useState(() => initialBoardData(penColor));
  const penColorRef = useRef(penColor);
  penColorRef.current = penColor;
  const appliedPenColor = useRef(penColor);
  const syncPenColor = (api: ExcalidrawImperativeAPI) => {
    const color = penColorRef.current;
    // Until it has started, Excalidraw would put the colour of `initialData` back.
    if (appliedPenColor.current === color || api.getAppState().isLoading) return;
    appliedPenColor.current = color;
    api.updateScene({
      appState: { currentItemStrokeColor: PEN_PALETTE[color] },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  useEffect(() => {
    if (excalidraw) syncPenColor(excalidraw);
  }, [excalidraw, penColor]);

  const syncStrokeWidth = (api: ExcalidrawImperativeAPI) => {
    const st = api.getAppState();
    const selected = Object.keys(st.selectedElementIds);
    const types =
      selected.length === 0
        ? []
        : api
            .getSceneElements()
            .filter((e) => st.selectedElementIds[e.id])
            .map((e) => e.type);
    const width = strokeWidths.update(st, types);
    if (width === null) return;
    api.updateScene({
      appState: { currentItemStrokeWidth: width },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  useEffect(() => {
    if (excalidraw && !excalidraw.getAppState().isLoading) syncStrokeWidth(excalidraw);
  }, [excalidraw, textScale]);

  // Measured from the DOM: Excalidraw's own `offsetLeft` lags behind a layout change.
  const measureOffset = () => {
    const box = containerRef.current?.getBoundingClientRect();
    const canvas = containerRef.current?.querySelector('.excalidraw')?.getBoundingClientRect();
    const x = box && canvas ? canvas.left - box.left : 0;
    const y = box && canvas ? canvas.top - box.top : 0;
    setOffset((prev) => (prev.x === x && prev.y === y ? prev : { x, y }));
  };

  useEffect(() => {
    controller.current?.setCheckPending(pending);
  }, [pending]);

  useEffect(() => {
    controller.current?.syncInsets();
  }, [hasTopLeft]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    return installWheelForwarder(container);
  }, []);

  // A layout effect: its cleanup runs before Excalidraw drops its scene and before any `useEffect`
  // cleanup of the host, which would otherwise save an empty board.
  useLayoutEffect(() => {
    controller.current?.attach();
    return () => controller.current?.detach();
  }, []);

  useEffect(() => {
    if (!excalidraw) return;
    const pen = installPenAddon(excalidraw);
    const removeArrowDrag = installArrowDrag(excalidraw);
    const watch = installToolWatch();
    toolWatch.current = watch;
    const unpublishWidths = publishStrokeWidths(strokeWidths);
    // One controller and one onReady per Excalidraw instance: StrictMode re-runs effects, and
    // the tutor document must survive that. Only the window listeners of the pen are per-run.
    if (handle.current?.excalidraw !== excalidraw) {
      const readContainerSize = () => {
        const box = containerRef.current?.getBoundingClientRect();
        return box && box.width > 0 && box.height > 0
          ? { width: box.width, height: box.height }
          : undefined;
      };
      const c = new BoardController(excalidraw, {
        pictureFailure: () =>
          langCodeRef.current.toLowerCase().startsWith('uk') ? PICTURE_FAILURE : PICTURE_FAILURE_EN,
        answerTitle: answerTitleRef.current,
        language: lessonLanguageRef.current,
        getContainerSize: readContainerSize,
        getInsets: () => measureInsets(containerRef.current),
        isTextEntryFocused: () => {
          const active = document.activeElement;
          return (
            active !== null &&
            active.matches('.tutor-answer-input') &&
            containerRef.current?.contains(active) === true
          );
        },
      });
      controller.current = c;
      c.setCheckPending(pendingRef.current);
      c.sync();
      const submitCheck = (frameId?: string, options?: SubmitCheckOptions) => {
        if (checkControlsRef.current === 'host' && options?.confidence === undefined) {
          return false;
        }
        return c.submitCheck(frameId, onCheckRef.current, options);
      };
      const answerStatus = (frameId?: string) => c.answerStatus(frameId);
      const subscribeAnswers = (listener: () => void) => c.subscribeAnswers(listener);
      const clearStudentLayer = () => c.clearStudentLayer();
      const setCanvasBackground = (color: string | null) => c.setCanvasBackground(color);
      const showVerdict = (verdict: Verdict, frameId?: string) => c.showVerdict(verdict, frameId);
      const clearVerdict = (frameId: string) => c.clearVerdict(frameId);
      handle.current = {
        api: createBoardApi(c),
        controller: c,
        excalidraw,
        pen,
        submitCheck,
        answerStatus,
        subscribeAnswers,
        clearStudentLayer,
        setCanvasBackground,
        showVerdict,
        clearVerdict,
        serialize: () => c.serialize(),
        restore: (saved) => c.restore(saved),
        hasUnsavedChanges: () => c.hasUnsavedChanges(),
        markSaved: (revision) => c.markSaved(revision),
        subscribeChanges: (listener) => c.subscribeChanges(listener),
      };
      setActiveController(c);
      const st = excalidraw.getAppState();
      setViewport({ scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value });
      measureOffset();
      onReadyRef.current?.(handle.current);
    } else {
      handle.current.pen = pen;
      controller.current?.setCheckPending(pendingRef.current);
      setActiveController(controller.current);
    }

    const onVisibilityChange = () => {
      controller.current?.pauseAnimationsIfHidden();
    };
    const pointers = createPointerTracker((down) => controller.current?.setPointerDown(down));
    const onPointerDown = (e: PointerEvent) => pointers.down(e);
    const onPointerEnd = (e: PointerEvent) => pointers.end(e);
    const onPointerIdle = (e: PointerEvent) => pointers.move(e);
    const onCaptureLost = (e: PointerEvent) => pointers.lost(e);
    const onWindowBlur = () => pointers.reset();
    // `activeElement` is updated only after `focusout`.
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    const onFocusOut = () => {
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => controller.current?.textEntryBlurred(), 0);
    };
    // Panels come and go with the board width (mobile layout): look after the re-render.
    let insetFrame = 0;
    const onResize = () => {
      measureOffset();
      cancelAnimationFrame(insetFrame);
      insetFrame = requestAnimationFrame(() => controller.current?.syncInsets());
    };
    const resizeObserver =
      typeof ResizeObserver === 'function' && containerRef.current
        ? new ResizeObserver(onResize)
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }
    const captureOpts = { capture: true } as const;
    window.addEventListener('pointerdown', onPointerDown, captureOpts);
    window.addEventListener('pointerup', onPointerEnd, captureOpts);
    window.addEventListener('pointercancel', onPointerEnd, captureOpts);
    window.addEventListener('pointermove', onPointerIdle, captureOpts);
    window.addEventListener('lostpointercapture', onCaptureLost, captureOpts);
    window.addEventListener('focusout', onFocusOut, captureOpts);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointerdown', onPointerDown, captureOpts);
      window.removeEventListener('pointerup', onPointerEnd, captureOpts);
      window.removeEventListener('pointercancel', onPointerEnd, captureOpts);
      window.removeEventListener('pointermove', onPointerIdle, captureOpts);
      window.removeEventListener('lostpointercapture', onCaptureLost, captureOpts);
      window.removeEventListener('focusout', onFocusOut, captureOpts);
      window.removeEventListener('blur', onWindowBlur);
      clearTimeout(focusTimer);
      cancelAnimationFrame(insetFrame);
      pointers.dispose();
      controller.current?.setPointerDown(false);
      resizeObserver?.disconnect();
      controller.current?.cancelAllAnimations();
      pen.dispose();
      removeArrowDrag();
      watch.dispose();
      unpublishWidths();
    };
  }, [excalidraw, strokeWidths]);

  const onChange = (_: unknown, appState: AppState) => {
    // A restored scene is written here, and this hook runs again for it.
    if (controller.current?.flushPendingRestore()) return;
    toolWatch.current?.toolIs(appState.activeTool.type);
    if (excalidraw) {
      syncStrokeWidth(excalidraw);
      syncPenColor(excalidraw);
      const background = shapeBackground.update(excalidraw.getAppState());
      if (background !== null) {
        excalidraw.updateScene({
          appState: { currentItemBackgroundColor: background },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
    }
    setPanel(panelKind(appState));
    controller.current?.guard();
    controller.current?.deselectTutor(appState);
    controller.current?.notifyIfAnswerMarksChanged();
    controller.current?.flushPendingScroll(appState);
    controller.current?.syncInsets(appState);
    controller.current?.trackChanges();
    setViewport((prev) =>
      prev.scrollX === appState.scrollX &&
      prev.scrollY === appState.scrollY &&
      prev.zoom === appState.zoom.value
        ? prev
        : { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom.value },
    );
    // The library tab of the default sidebar offers libraries.excalidraw.com: keep it closed.
    if (appState.openSidebar?.tab === LIBRARY_TAB) {
      excalidraw?.updateScene({
        appState: { openSidebar: null },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  };

  return (
    <div
      ref={containerRef}
      className={['tutor-board', className].filter(Boolean).join(' ')}
      data-theme={effectiveTheme}
      data-has-top-left={hasTopLeft ? 'true' : 'false'}
      data-check-controls={checkControls}
      data-panel={panel}
    >
      <Excalidraw
        excalidrawAPI={setExcalidraw}
        initialData={initialData}
        theme={effectiveTheme}
        langCode={langCode}
        aiEnabled={false}
        validateEmbeddable={false}
        handleKeyboardGlobally
        UIOptions={UI_OPTIONS}
        onChange={onChange}
        onScrollChange={(scrollX, scrollY, zoom) => {
          setViewport((prev) =>
            prev.scrollX === scrollX && prev.scrollY === scrollY && prev.zoom === zoom.value
              ? prev
              : { scrollX, scrollY, zoom: zoom.value },
          );
          measureOffset();
        }}
        renderTopRightUI={renderTopRightUI ? () => <>{renderTopRightUI()}</> : undefined}
      >
        <BoardMainMenu />
      </Excalidraw>
      {renderTopLeft && (
        <div className="tutor-board-top-left">
          <div className="tutor-board-top-left-inner" data-tutor-interactive="true">
            {renderTopLeft()}
          </div>
        </div>
      )}
      {activeController && (
        <AnswerFramesOverlay
          controller={activeController}
          viewport={viewport}
          offset={offset}
          onCheck={onCheck}
          labels={labels}
          checkControls={checkControls}
        />
      )}
      {activeController && (
        <VerdictOverlay
          controller={activeController}
          viewport={viewport}
          offset={offset}
          labels={allVerdictLabels}
        />
      )}
    </div>
  );
}
