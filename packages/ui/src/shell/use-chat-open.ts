import { useCallback, useEffect, useState } from 'react';

/** QUESTIONS п.15: collapse chat = Ctrl/Cmd+\. */
export function isChatHotkey(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '\\';
}

/**
 * Whether the conversation is open: the column of a wide window, at first open, or the layer over
 * the board of a narrow one, at first closed. Each keeps its own state when the window changes.
 */
export function useChatOpen(
  narrow: boolean,
  hotkeyEnabled: boolean,
  /** Called before a change, while the focus is still where it was. */
  beforeChange: () => void,
): { open: boolean; setOpen: (open: boolean) => void } {
  const [state, setState] = useState({ column: true, over: false });
  const part = narrow ? 'over' : 'column';
  const open = state[part];
  const setOpen = useCallback(
    (next: boolean) => {
      beforeChange();
      setState((old) => ({ ...old, [part]: next }));
    },
    [beforeChange, part],
  );

  // Escape closes the layer, unless a menu or an input method has used the key.
  useEffect(() => {
    if (!hotkeyEnabled || !narrow || !open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) setOpen(false);
    };
    // On `body`: outside of the lesson the keys go no further (use-board-keys.ts).
    document.body.addEventListener('keydown', onKey);
    return () => document.body.removeEventListener('keydown', onKey);
  }, [hotkeyEnabled, narrow, open, setOpen]);

  useEffect(() => {
    if (!hotkeyEnabled) return;
    // Capture phase: the board (Excalidraw) must not swallow the shortcut.
    const onKey = (e: KeyboardEvent) => {
      if (!isChatHotkey(e)) return;
      e.preventDefault();
      setOpen(!open);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hotkeyEnabled, open, setOpen]);

  return { open, setOpen };
}
