import { useEffect, useRef } from 'react';

/** Marks the parts of the shell around the board: header and right column. */
export const CHROME_ATTRIBUTE = 'data-shell-chrome';

const ACTIVATION_KEYS = new Set([' ', 'Enter']);

/**
 * The board (Excalidraw with `handleKeyboardGlobally`) takes keys and the clipboard on
 * `document`, wherever the focus is. This stops them at `<body>`, after React's handlers:
 * - on other screens: everything, so the hidden board is not changed behind the student's back;
 * - on the lesson screen: Space and Enter on a control around the board, which Excalidraw would
 *   otherwise take from the focused button.
 */
export function useBoardKeys(boardActive: boolean): void {
  const active = useRef(boardActive);
  active.current = boardActive;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const onControl =
        ACTIVATION_KEYS.has(event.key) &&
        Boolean(target?.closest('button, select, summary')?.closest(`[${CHROME_ATTRIBUTE}]`));
      if (!active.current || onControl) event.stopPropagation();
    };
    const onClipboard = (event: Event) => {
      if (!active.current) event.stopPropagation();
    };
    const body = document.body;
    const clipboard = ['copy', 'cut', 'paste'] as const;
    body.addEventListener('keydown', onKey);
    body.addEventListener('keyup', onKey);
    for (const type of clipboard) body.addEventListener(type, onClipboard);
    return () => {
      body.removeEventListener('keydown', onKey);
      body.removeEventListener('keyup', onKey);
      for (const type of clipboard) body.removeEventListener(type, onClipboard);
    };
  }, []);
}
