// <Board/>: Excalidraw 0.18.1 + tutor layer + pen add-on + neutral answer-frame overlay.
// Fully offline (QUESTIONS п.19): no library, no external links in the menu/help, no AI, no
// embeds, no export to excalidraw.com.
import './asset-path';
import '@excalidraw/excalidraw/index.css';
import './board.css';
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Verdict } from '@tutor/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AnswerFramesOverlay,
  type OnCheckCallback,
  type PartialAnswerFrameLabels,
  type ViewportTransform,
} from './answer';
import { createBoardApi, type ExtendedBoardApi } from './api';
import { BoardController } from './controller';
import { INITIAL_BOARD_DATA } from './initial-data';
import { measureInsets } from './panel-inset';
import { installPenAddon, type PenAddon } from './pen/addon';
import { createPointerTracker } from './pointer-tracker';
import { VerdictOverlay, type PartialVerdictLabels } from './verdict';
import { installWheelForwarder } from './wheel-forward';

export { INITIAL_BOARD_DATA } from './initial-data';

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
   * (for host-bound hotkeys such as Ctrl/Cmd+Enter). Returns `true` if submitted.
   */
  submitCheck: (frameId?: string) => boolean;
  /** Display a validated contract `Verdict` over an answer frame (HTML tutor layer). */
  showVerdict: (verdict: Verdict, frameId?: string) => string;
  /** Remove any verdict overlay displayed for an answer frame. */
  clearVerdict: (frameId: string) => boolean;
}

export interface BoardProps {
  onReady?: (handle: BoardHandle) => void;
  /** Fixed theme; by default the board follows `prefers-color-scheme`. */
  theme?: BoardTheme;
  /** Excalidraw UI language; Ukrainian by default. */
  langCode?: string;
  className?: string;
  /** Extra UI rendered top-right (lesson controls). */
  renderTopRightUI?: () => ReactNode;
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
    changeViewBackgroundColor: true,
    clearCanvas: true,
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
 * Main menu without links to excalidraw.com/GitHub/Discord, without help (its header links to
 * docs/blog/YouTube), library, export or collaboration: only canvas background and "clear"
 * (the guard puts the tutor layer back after a clear).
 */
export function BoardMainMenu() {
  return (
    <MainMenu>
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
}

export function Board({
  onReady,
  theme,
  langCode = 'uk-UA',
  className,
  renderTopRightUI,
  onCheck,
  pending = false,
  labels,
  verdictLabels,
}: BoardProps) {
  const systemThemeValue = useSystemTheme();
  const effectiveTheme = theme ?? systemThemeValue;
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
    const container = containerRef.current;
    if (!container) return;
    return installWheelForwarder(container);
  }, []);

  useEffect(() => {
    if (!excalidraw) return;
    const pen = installPenAddon(excalidraw);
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
      const submitCheck = (frameId?: string) => c.submitCheck(frameId, onCheckRef.current);
      const showVerdict = (verdict: Verdict, frameId?: string) => c.showVerdict(verdict, frameId);
      const clearVerdict = (frameId: string) => c.clearVerdict(frameId);
      handle.current = {
        api: createBoardApi(c),
        controller: c,
        excalidraw,
        pen,
        submitCheck,
        showVerdict,
        clearVerdict,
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
    };
  }, [excalidraw]);

  const onChange = (_: unknown, appState: AppState) => {
    controller.current?.guard();
    controller.current?.deselectTutor(appState);
    controller.current?.notifyIfAnswerMarksChanged();
    controller.current?.flushPendingScroll(appState);
    controller.current?.syncInsets(appState);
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
    >
      <Excalidraw
        excalidrawAPI={setExcalidraw}
        initialData={INITIAL_BOARD_DATA}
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
      {activeController && (
        <AnswerFramesOverlay
          controller={activeController}
          viewport={viewport}
          offset={offset}
          onCheck={onCheck}
          labels={labels}
        />
      )}
      {activeController && (
        <VerdictOverlay
          controller={activeController}
          viewport={viewport}
          offset={offset}
          labels={verdictLabels}
        />
      )}
    </div>
  );
}
