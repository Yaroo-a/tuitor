// The one place that hears the hotkeys of the config (ADR 0023): `matchHotkey` of the contracts
// decides what a key press means, here is only the window.
import {
  matchHotkey,
  parseHotkey,
  type HotkeyAction,
  type HotkeysConfig,
  type TypingIn,
} from '@tutor/contracts';
import { useEffect, useRef } from 'react';

/** What can be done now. A key whose action is not here is left alone. */
export type HotkeyActions = Partial<Record<HotkeyAction, () => void>>;

/** Inputs without text of their own: a key pressed there is not typing. */
const NOT_TEXT = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'radio',
  'range',
  'reset',
  'submit',
]);

export function typingIn(target: EventTarget | null): TypingIn {
  if (!(target instanceof Element)) return 'nothing';
  if (target.closest('textarea, [contenteditable]:not([contenteditable="false"])')) return 'text';
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type) ? 'line' : 'nothing';
}

/**
 * Listens in the capture phase, before the board (Excalidraw on `document`): a key that is ours
 * does not reach it, also when the action refuses or the key repeats.
 */
export function useHotkeys(hotkeys: HotkeysConfig, getActions: () => HotkeyActions): void {
  const latest = useRef({ hotkeys, getActions });
  latest.current = { hotkeys, getActions };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const match = matchHotkey(latest.current.hotkeys, event, typingIn(event.target));
      const act = match && latest.current.getActions()[match.action];
      // A question over the app waits for its answer.
      if (!act || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (match.fire) act();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

/** A binding as the student reads it on the keys: `Ctrl+\`, on a Mac `Cmd+\`. */
export function hotkeyLabel(binding: string, mac = /mac/i.test(navigator.platform)): string {
  const hotkey = parseHotkey(binding);
  if (!hotkey) return binding;
  const { commandOrControl, ctrl, meta, alt, shift } = hotkey;
  const key = binding.slice(binding.lastIndexOf('+') + 1).trim();
  return [
    (ctrl || (commandOrControl && !mac)) && 'Ctrl',
    alt && (mac ? 'Option' : 'Alt'),
    shift && 'Shift',
    (meta || (commandOrControl && mac)) && (mac ? 'Cmd' : 'Super'),
    key.length === 1 ? key.toUpperCase() : key,
  ]
    .filter(Boolean)
    .join('+');
}
