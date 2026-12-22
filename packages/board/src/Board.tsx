// <Board/>: Excalidraw 0.18.1 + tutor layer + pen add-on. Fully offline (QUESTIONS п.19): no
// library, no external links in the menu/help, no AI, no embeds, no export to excalidraw.com.
import './asset-path';
import '@excalidraw/excalidraw/index.css';
import './board.css';
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createBoardApi, type ExtendedBoardApi } from './api';
import { BoardController } from './controller';
import { installPenAddon, type PenAddon } from './pen/addon';

export type BoardTheme = 'light' | 'dark';

/** Everything a host needs once the board is mounted. */
export interface BoardHandle {
  /** Validated facade over the tutor layer (contract `BoardApi` + curve `replay`). */
  api: ExtendedBoardApi;
  controller: BoardController;
  excalidraw: ExcalidrawImperativeAPI;
  pen: PenAddon;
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
}: BoardProps) {
  const systemThemeValue = useSystemTheme();
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null);
  const controller = useRef<BoardController | null>(null);
  const handle = useRef<BoardHandle | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    if (!excalidraw) return;
    const pen = installPenAddon(excalidraw);
    // One controller and one onReady per Excalidraw instance: StrictMode re-runs effects, and
    // the tutor document must survive that. Only the window listeners of the pen are per-run.
    if (handle.current?.excalidraw !== excalidraw) {
      const c = new BoardController(excalidraw);
      controller.current = c;
      c.sync();
      excalidraw.setActiveTool({ type: 'freedraw' });
      handle.current = { api: createBoardApi(c), controller: c, excalidraw, pen };
      onReadyRef.current?.(handle.current);
    } else {
      handle.current.pen = pen;
    }
    const onVisibilityChange = () => {
      controller.current?.pauseAnimationsIfHidden();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.current?.cancelAllAnimations();
      pen.dispose();
    };
  }, [excalidraw]);

  const onChange = (_: unknown, appState: AppState) => {
    controller.current?.guard();
    controller.current?.deselectTutor(appState);
    // The library tab of the default sidebar offers libraries.excalidraw.com: keep it closed.
    if (appState.openSidebar?.tab === LIBRARY_TAB) {
      excalidraw?.updateScene({
        appState: { openSidebar: null },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  };

  return (
    <div className={['tutor-board', className].filter(Boolean).join(' ')}>
      <Excalidraw
        excalidrawAPI={setExcalidraw}
        theme={theme ?? systemThemeValue}
        langCode={langCode}
        aiEnabled={false}
        validateEmbeddable={false}
        handleKeyboardGlobally
        UIOptions={UI_OPTIONS}
        onChange={onChange}
        renderTopRightUI={renderTopRightUI ? () => <>{renderTopRightUI()}</> : undefined}
      >
        <BoardMainMenu />
      </Excalidraw>
    </div>
  );
}
