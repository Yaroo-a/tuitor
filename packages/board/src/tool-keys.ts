// Keyboard and tool changes (BOARD-20, QUESTIONS п.42). In the first live lesson every tool jumped
// back to the pen. The one way found to reproduce that is a stuck "7", the pen's shortcut:
// Excalidraw switches the tool on every auto-repeat, wherever the focus is. So:
// - auto-repeat of a character key no longer reaches Excalidraw (a held key picks a tool once);
// - the shortcut that wipes the board does not reach it either (BOARD-29);
// - tool changes that did not come from the toolbar are written to the console, without anything
//   from the board, so that the next occurrence names its source.
import type { AppState } from '@excalidraw/excalidraw/types';

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'
>;

/** A plain character key held down. Space (panning), arrows and Ctrl+Z may repeat. */
export function isRepeatedShortcut(e: KeyLike): boolean {
  if (!e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  return e.key.length === 1 && e.key !== ' ';
}

/** Ctrl+Delete and Ctrl+Backspace: Excalidraw offers to wipe the board, without a way to turn it off. */
export const isClearCanvas = (e: Pick<KeyLike, 'key' | 'ctrlKey' | 'metaKey'>): boolean =>
  (e.ctrlKey || e.metaKey) && (e.key === 'Delete' || e.key === 'Backspace');

const isWritable = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest(
    'input:not([type="radio"], [type="checkbox"]), textarea, select, [contenteditable]',
  ) !== null;

/** Where a tool can be chosen: the bar (desktop and mobile) and its menu of extra tools. */
const TOOL_BARS =
  '.App-toolbar, .App-toolbar-container, .App-toolbar__extra-tools-dropdown, .App-bottom-bar';

/**
 * The tool the board had last on this page. A board opened again starts with the pen, and that is
 * a change to write down as well (BOARD-27).
 */
let lastTool: string | null = null;

/** How long after its cause a tool change may show up in `onChange`. */
const CAUSE_WINDOW_MS = 400;

export type ToolChangeSource = 'toolbar' | 'key' | 'pen-button' | 'canvas' | 'unknown';

export interface ToolWatch {
  /** `onChange` hook. */
  toolIs(tool: AppState['activeTool']['type']): void;
  dispose(): void;
}

export interface ToolWatchOptions {
  readonly target?: Window;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

export function installToolWatch(options: ToolWatchOptions = {}): ToolWatch {
  const target = options.target ?? window;
  const log = options.log ?? ((line: string) => console.warn(line));
  const now = options.now ?? (() => performance.now());
  let cause: { source: ToolChangeSource; detail: string; at: number } | null = null;
  let current = lastTool;
  let heldKey: string | null = null;

  const onKeyDown = (e: KeyboardEvent) => {
    // Typing is neither a shortcut nor anybody's business.
    if (isWritable(e.target)) return;
    if (isClearCanvas(e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (isRepeatedShortcut(e)) {
      e.stopImmediatePropagation();
      if (heldKey !== e.key) {
        heldKey = e.key;
        log(`[board] key "${e.key}" is held down: its repeats do not change the tool (${current})`);
      }
      return;
    }
    heldKey = null;
    const modifier = e.ctrlKey || e.metaKey ? 'Ctrl+' : '';
    cause = { source: 'key', detail: ` "${modifier}${e.key}"`, at: now() };
  };
  const onKeyUp = () => {
    heldKey = null;
  };
  const onPointer = (e: PointerEvent) => {
    const el = e.target instanceof Element ? e.target : null;
    const onCanvas = el?.tagName === 'CANVAS';
    // A press in the chat or in a widget changes no tool: a change right after it has some other
    // cause, and that has to show in the log.
    if (!onCanvas && !el?.closest(TOOL_BARS)) return;
    const source = !onCanvas ? 'toolbar' : e.button === 5 ? 'pen-button' : 'canvas';
    cause = { source, detail: '', at: now() };
  };

  const opts = { capture: true } as const;
  target.addEventListener('keydown', onKeyDown, opts);
  target.addEventListener('keyup', onKeyUp, opts);
  target.addEventListener('pointerdown', onPointer, opts);
  target.addEventListener('pointerup', onPointer, opts);

  return {
    toolIs(tool) {
      const before = current;
      if (tool === before) return;
      current = tool;
      lastTool = tool;
      if (before === null) return;
      const recent = cause && now() - cause.at <= CAUSE_WINDOW_MS ? cause : null;
      if (recent?.source === 'toolbar') return;
      log(
        `[board] tool ${before} -> ${tool} (${recent?.source ?? 'unknown'}${recent?.detail ?? ''})`,
      );
    },
    dispose() {
      target.removeEventListener('keydown', onKeyDown, opts);
      target.removeEventListener('keyup', onKeyUp, opts);
      target.removeEventListener('pointerdown', onPointer, opts);
      target.removeEventListener('pointerup', onPointer, opts);
    },
  };
}
