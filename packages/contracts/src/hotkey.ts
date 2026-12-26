// Hotkeys of the app window (SHELL-04, ADR 0023; QUESTIONS п.15): what a binding may be and whether
// a key press is one of them. Pure, no DOM types: `KeyStroke` is the part of `KeyboardEvent` used.
//
// - A binding needs Ctrl, Cmd or Alt (or is a function key), so it never takes a plain key.
// - Letters and signs work in any layout: when the typed character is not ASCII (Ukrainian), the
//   physical key decides.
// - Auto-repeat never fires an action a second time.

export const HOTKEY_ACTIONS = ['check', 'hint', 'toggleChat', 'undo'] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];

export type ParsedHotkey = {
  /** `KeyboardEvent.key` in lower case, for example `enter`, `h` or `\`. */
  readonly key: string;
  readonly commandOrControl: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
};

export type KeyStroke = {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  getModifierState?(key: string): boolean;
};

/** Where the focus is: a one-line field (a number), a text area (chat, text on the board), or not in text. */
export type TypingIn = 'nothing' | 'line' | 'text';

export type HotkeyMatch = {
  readonly action: HotkeyAction;
  /** `false` for auto-repeat: the key is still ours (`preventDefault`), but nothing is done. */
  readonly fire: boolean;
};

const MODIFIERS: ReadonlyMap<string, 'commandOrControl' | 'ctrl' | 'meta' | 'alt' | 'shift'> =
  new Map([
    ['commandorcontrol', 'commandOrControl'],
    ['cmdorctrl', 'commandOrControl'],
    ['control', 'ctrl'],
    ['ctrl', 'ctrl'],
    ['command', 'meta'],
    ['cmd', 'meta'],
    ['super', 'meta'],
    ['meta', 'meta'],
    ['alt', 'alt'],
    ['option', 'alt'],
    ['shift', 'shift'],
  ]);

const NAMED_KEYS: ReadonlyMap<string, string> = new Map([
  ['enter', 'enter'],
  ['return', 'enter'],
  ['space', ' '],
  ['tab', 'tab'],
  ['backspace', 'backspace'],
  ['delete', 'delete'],
  ['insert', 'insert'],
  ['escape', 'escape'],
  ['esc', 'escape'],
  ['up', 'arrowup'],
  ['down', 'arrowdown'],
  ['left', 'arrowleft'],
  ['right', 'arrowright'],
  ['home', 'home'],
  ['end', 'end'],
  ['pageup', 'pageup'],
  ['pagedown', 'pagedown'],
]);

const SIGN_CODES: ReadonlyMap<string, string> = new Map([
  ['\\', 'Backslash'],
  ['/', 'Slash'],
  ['.', 'Period'],
  [',', 'Comma'],
  [';', 'Semicolon'],
  ["'", 'Quote'],
  ['[', 'BracketLeft'],
  [']', 'BracketRight'],
  ['-', 'Minus'],
  ['=', 'Equal'],
  ['`', 'Backquote'],
]);

const FUNCTION_KEY_RE = /^f([1-9]|1\d|2[0-4])$/;

function parseKey(token: string): string | null {
  const known = NAMED_KEYS.get(token);
  if (known !== undefined) return known;
  return /^[a-z0-9]$/.test(token) || SIGN_CODES.has(token) || FUNCTION_KEY_RE.test(token)
    ? token
    : null;
}

/** Parses a binding in Electron syntax; `null` when it cannot be a hotkey of the app. */
export function parseHotkey(binding: string): ParsedHotkey | null {
  const modifiers = { commandOrControl: false, ctrl: false, meta: false, alt: false, shift: false };
  let key: string | null = null;
  for (const raw of binding.split('+')) {
    const token = raw.trim().toLowerCase();
    const modifier = MODIFIERS.get(token);
    if (modifier !== undefined) {
      if (modifiers[modifier]) return null;
      modifiers[modifier] = true;
      continue;
    }
    if (key !== null) return null;
    key = parseKey(token);
    if (key === null) return null;
  }
  if (key === null) return null;
  const { commandOrControl, ctrl, meta, alt } = modifiers;
  if (commandOrControl && (ctrl || meta)) return null;
  if (!commandOrControl && !ctrl && !meta && !alt && !FUNCTION_KEY_RE.test(key)) return null;
  return { key, ...modifiers };
}

/** `CommandOrControl` accepts Ctrl as well as Cmd on every system. */
function modifiersMatch(hotkey: ParsedHotkey, ctrl: boolean, meta: boolean): boolean {
  if (hotkey.commandOrControl) return ctrl || meta;
  return hotkey.ctrl === ctrl && hotkey.meta === meta;
}

/** Whether one key press could mean both bindings; `Ctrl+Return` and `CommandOrControl+Enter` do. */
export function hotkeysOverlap(a: string, b: string): boolean {
  const [x, y] = [parseHotkey(a), parseHotkey(b)];
  if (!x || !y || x.key !== y.key || x.alt !== y.alt || x.shift !== y.shift) return false;
  return [false, true].some((ctrl) =>
    [false, true].some((meta) => modifiersMatch(x, ctrl, meta) && modifiersMatch(y, ctrl, meta)),
  );
}

/** The typed character says nothing about a Latin key: another alphabet or a dead key. */
function isForeign(key: string): boolean {
  return key === 'Dead' || (key.length <= 2 && key.charCodeAt(0) > 0x7f);
}

function keyMatches(key: string, stroke: KeyStroke): boolean {
  if (stroke.key.toLowerCase() === key) return true;
  const { code } = stroke;
  if (/^[0-9]$/.test(key)) return code === `Digit${key}` || code === `Numpad${key}`;
  if (/^[a-z]$/.test(key)) return isForeign(stroke.key) && code === `Key${key.toUpperCase()}`;
  const signCode = SIGN_CODES.get(key);
  // Shift turns a sign into another one, so there the physical key decides too.
  return signCode !== undefined && (isForeign(stroke.key) || stroke.shiftKey) && code === signCode;
}

export function hotkeyMatches(binding: string, stroke: KeyStroke): boolean {
  // AltGr types characters, and Windows reports it as Ctrl+Alt.
  if (stroke.isComposing || stroke.getModifierState?.('AltGraph')) return false;
  const hotkey = parseHotkey(binding);
  return (
    hotkey !== null &&
    hotkey.alt === stroke.altKey &&
    hotkey.shift === stroke.shiftKey &&
    modifiersMatch(hotkey, stroke.ctrlKey, stroke.metaKey) &&
    keyMatches(hotkey.key, stroke)
  );
}

/** Fields keep their own undo, a text area its own Ctrl+Enter; the check works in a number field. */
const BLOCKED_IN: Readonly<Record<HotkeyAction, readonly TypingIn[]>> = {
  check: ['text'],
  hint: [],
  toggleChat: [],
  undo: ['line', 'text'],
};

/** The action of a key press; `null` means that the key is not ours and must be left alone. */
export function matchHotkey(
  hotkeys: Readonly<Record<HotkeyAction, string>>,
  stroke: KeyStroke,
  typingIn: TypingIn = 'nothing',
): HotkeyMatch | null {
  const action = HOTKEY_ACTIONS.find((name) => hotkeyMatches(hotkeys[name], stroke));
  if (action === undefined || BLOCKED_IN[action].includes(typingIn)) return null;
  return { action, fire: stroke.repeat !== true };
}
