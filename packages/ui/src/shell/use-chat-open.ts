import { useCallback, useEffect, useRef, useState } from 'react';

/** The smallest window the app is designed for is 1100 wide (QUESTIONS п.33). */
export const NARROW_QUERY = '(max-width: 1099.98px)';

/** QUESTIONS п.15: collapse chat = Ctrl/Cmd+\. */
export function isChatHotkey(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '\\';
}

/**
 * Whether the right column is open. It folds to a strip when the window becomes narrower than
 * the smallest supported one and comes back when the window is wide again.
 */
export function useChatOpen(
  hotkeyEnabled: boolean,
  /** Called before the column folds or unfolds, while the focus is still where it was. */
  beforeChange: () => void,
): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState(true);
  const beforeNarrow = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const toggle = useCallback(() => {
    beforeChange();
    setOpen((value) => !value);
  }, [beforeChange]);

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia(NARROW_QUERY);
    const onChange = (event: { matches: boolean }) => {
      beforeChange();
      if (event.matches) {
        beforeNarrow.current = openRef.current;
        setOpen(false);
      } else {
        setOpen((value) => value || beforeNarrow.current);
      }
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [beforeChange]);

  useEffect(() => {
    if (!hotkeyEnabled) return;
    // Capture phase: the board (Excalidraw) must not swallow the shortcut.
    const onKey = (e: KeyboardEvent) => {
      if (!isChatHotkey(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hotkeyEnabled, toggle]);

  return { open, toggle };
}
