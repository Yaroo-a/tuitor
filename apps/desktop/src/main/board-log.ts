// Tool changes of the board in `main.log` (SHELL-22, QUESTIONS п.42): in a live lesson the tool
// jumped back to the pen, and DevTools were closed. The board writes such a change to the console
// (`packages/board/src/tool-keys.ts`); only lines of exactly that form are copied, so nothing else
// of the page, and nothing the student wrote, can get into the log.
import type { Logger } from './logger.js';

/** Two tools and what caused the change: at most the name of one key. */
const TOOL_CHANGE_RE =
  /^\[board\] (tool [a-z]{1,20} -> [a-z]{1,20} \((?:toolbar|pen-button|canvas|unknown|key "(?:Ctrl\+)?(?:[^\p{C}\p{Z}]| |[A-Z][A-Za-z0-9]{1,20})")\))$/u;

export const MAX_BOARD_LINES = 30;
export const BOARD_LINES_WINDOW_MS = 60_000;

export type BoardLogOptions = {
  readonly logger: Pick<Logger, 'info'>;
  readonly now?: () => number;
};

/** Returns the listener for console messages; `trusted` says that the app's own page wrote it. */
export function createBoardLog(
  options: BoardLogOptions,
): (message: string, trusted: boolean) => void {
  const now = options.now ?? Date.now;
  let windowStart = -Infinity;
  let count = 0;
  return (message, trusted) => {
    const line = trusted ? TOOL_CHANGE_RE.exec(message)?.[1] : undefined;
    if (line === undefined) return;
    if (now() - windowStart >= BOARD_LINES_WINDOW_MS) {
      windowStart = now();
      count = 0;
    }
    count += 1;
    if (count <= MAX_BOARD_LINES) options.logger.info('board', line);
    else if (count === MAX_BOARD_LINES + 1) {
      options.logger.info('board', 'too many tool changes, the rest of this minute is left out');
    }
  };
}
