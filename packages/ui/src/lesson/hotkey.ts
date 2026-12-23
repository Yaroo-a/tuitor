// TEMPORARY (UI-14): Electron accelerator matcher and capture-phase hook for the check hotkey
// from `config.hotkeys.check` (e.g. `CommandOrControl+Enter`).
import type { BoardHandle } from '@tutor/board';
import { useEffect } from 'react';

export interface ParsedHotkey {
  readonly key: string;
  readonly commandOrControl: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export type HotkeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
> & {
  readonly code?: string;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  return: 'enter',
  enter: 'enter',
  space: ' ',
  spacebar: ' ',
  esc: 'escape',
  escape: 'escape',
  plus: '+',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
};

function tokenizeAccelerator(accelerator: string): string[] | null {
  const trimmed = accelerator.trim();
  if (!trimmed) return null;
  if (trimmed === '+') return ['+'];

  let body = trimmed;
  let trailingPlus = false;
  if (trimmed.endsWith('++')) {
    body = trimmed.slice(0, -2);
    trailingPlus = true;
    if (!body) return null;
  }

  const rawParts = body.split('+');
  const tokens: string[] = [];
  for (const raw of rawParts) {
    const part = raw.trim();
    if (part.length === 0) return null;
    tokens.push(part);
  }
  if (trailingPlus) tokens.push('+');
  return tokens;
}

function normalizeKeyToken(token: string): string {
  const lower = token.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, lower)) {
    return KEY_ALIASES[lower] ?? lower;
  }
  return lower;
}

/**
 * Parses an Electron-style accelerator string (e.g. `CommandOrControl+Enter`).
 * Returns `null` when the binding is empty or malformed.
 */
export function parseHotkey(accelerator: string): ParsedHotkey | null {
  const tokens = tokenizeAccelerator(accelerator);
  if (!tokens || tokens.length === 0) return null;

  let commandOrControl = false;
  let ctrl = false;
  let meta = false;
  let alt = false;
  let shift = false;
  let key: string | null = null;

  for (const raw of tokens) {
    const lower = raw.toLowerCase();
    switch (lower) {
      case 'commandorcontrol':
      case 'cmdorctrl':
        if (commandOrControl) return null;
        commandOrControl = true;
        break;
      case 'control':
      case 'ctrl':
        if (ctrl) return null;
        ctrl = true;
        break;
      case 'command':
      case 'cmd':
      case 'super':
      case 'meta':
        if (meta) return null;
        meta = true;
        break;
      case 'alt':
      case 'option':
      case 'altgr':
        if (alt) return null;
        alt = true;
        break;
      case 'shift':
        if (shift) return null;
        shift = true;
        break;
      default:
        if (key !== null) return null;
        key = normalizeKeyToken(raw);
        break;
    }
  }

  if (key === null) return null;
  return { key, commandOrControl, ctrl, meta, alt, shift };
}

/**
 * A letter binding follows the typed Latin letter; in a non-Latin layout (Ukrainian) `key` is
 * a Cyrillic letter, so the physical key (`code`) decides.
 */
function matchesKey(key: string, event: HotkeyEventLike): boolean {
  const eventKey = event.key.toLowerCase();
  if (eventKey === key) return true;
  if (!/^[a-z]$/.test(key) || /^[a-z]$/.test(eventKey)) return false;
  return event.code === `Key${key.toUpperCase()}`;
}

/**
 * Checks whether a DOM key event matches an Electron accelerator string.
 * Ignores key repeat and IME composition. `CommandOrControl` accepts either Ctrl or Cmd/Meta
 * (matching `isChatHotkey`) while rejecting unexpected Alt/Shift modifiers.
 */
export function matchesHotkey(accelerator: string, event: HotkeyEventLike): boolean {
  if (event.repeat || event.isComposing) return false;
  const parsed = parseHotkey(accelerator);
  if (!parsed) return false;

  if (!matchesKey(parsed.key, event)) return false;

  if (parsed.alt !== event.altKey) return false;
  if (parsed.shift !== event.shiftKey) return false;

  if (parsed.commandOrControl) {
    if (!event.ctrlKey && !event.metaKey) return false;
    return true;
  }

  return parsed.ctrl === event.ctrlKey && parsed.meta === event.metaKey;
}

/** True when focus is inside a `<textarea>` (chat draft or Excalidraw text editing). */
export function isTextareaTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('textarea') !== null;
}

/**
 * Listens for the configured check hotkey in the capture phase so it works while the board
 * (Excalidraw) has focus, while preserving normal Ctrl/Cmd+Enter behaviour in textareas.
 */
export function useCheckHotkey(
  accelerator: string,
  getBoardHandle: () => BoardHandle | null,
): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTextareaTarget(event.target)) return;
      const { key, code, ctrlKey, metaKey, altKey, shiftKey, repeat, isComposing } = event;
      const stroke = { key, code, ctrlKey, metaKey, altKey, shiftKey, isComposing };
      if (!matchesHotkey(accelerator, stroke)) return;
      const handle = getBoardHandle();
      if (!handle) return;
      // The key is ours even if nothing is submitted: Excalidraw (on `document`) would otherwise
      // start point editing on Ctrl+Enter, also from auto-repeat.
      event.preventDefault();
      event.stopPropagation();
      if (!repeat) handle.submitCheck();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [accelerator, getBoardHandle]);
}
