import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS } from './config.js';
import {
  hotkeyMatches,
  hotkeysOverlap,
  matchHotkey,
  parseHotkey,
  type KeyStroke,
} from './hotkey.js';

const stroke = (key: string, extra: Partial<KeyStroke> = {}): KeyStroke => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const ctrl = (key: string, code?: string, extra: Partial<KeyStroke> = {}): KeyStroke =>
  stroke(key, { ctrlKey: true, ...(code === undefined ? {} : { code }), ...extra });

describe('parseHotkey', () => {
  it('reads Electron names and their short forms', () => {
    expect(parseHotkey('CommandOrControl+Shift+Return')).toEqual({
      key: 'enter',
      commandOrControl: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: true,
    });
    expect(parseHotkey('alt + H')).toMatchObject({ key: 'h', alt: true });
    expect(parseHotkey('F9')).toMatchObject({ key: 'f9' });
  });

  it.each([
    ...['', '+', 'Ctrl', 'Ctrl+', 'Ctrl+A+B', 'Ctrl+Ctrl+A', 'CommandOrControl+Ctrl+A'],
    ...['Ctrl+Plus', 'Ctrl++', 'AltGr+A'],
    ...['Ctrl+Nope', 'Ctrl+Я', 'Ctrl+constructor', '7', 'Enter', 'Shift+A', 'Space', 'F25'],
  ])('refuses %j', (binding) => {
    expect(parseHotkey(binding)).toBeNull();
    expect(hotkeyMatches(binding, ctrl('a', 'KeyA'))).toBe(false);
  });
});

describe('hotkeysOverlap', () => {
  it('sees the same key press behind two spellings', () => {
    expect(hotkeysOverlap('Ctrl+Return', 'CommandOrControl+Enter')).toBe(true);
    expect(hotkeysOverlap('Cmd+Enter', 'CmdOrCtrl+Enter')).toBe(true);
    expect(hotkeysOverlap('Cmd+Enter', 'Ctrl+Enter')).toBe(false);
    expect(hotkeysOverlap('Ctrl+Shift+Enter', 'Ctrl+Enter')).toBe(false);
  });
});

describe('matchHotkey', () => {
  const match = (s: KeyStroke, typing?: 'nothing' | 'line' | 'text') =>
    matchHotkey(DEFAULT_HOTKEYS, s, typing);

  it('finds every default action, with Ctrl and with Cmd', () => {
    expect(match(ctrl('Enter', 'Enter'))).toEqual({ action: 'check', fire: true });
    expect(match(ctrl('Enter', 'NumpadEnter'))).toEqual({ action: 'check', fire: true });
    expect(match(ctrl('h', 'KeyH'))).toEqual({ action: 'hint', fire: true });
    expect(match(ctrl('\\', 'Backslash'))).toEqual({ action: 'toggleChat', fire: true });
    expect(match(ctrl('z', 'KeyZ'))).toEqual({ action: 'undo', fire: true });
    expect(match(stroke('z', { metaKey: true }))).toEqual({ action: 'undo', fire: true });
  });

  it('fires once for a held key but keeps the key', () => {
    expect(match(ctrl('Enter', 'Enter', { repeat: true }))).toEqual({
      action: 'check',
      fire: false,
    });
  });

  it('works in the Ukrainian layout by the physical key', () => {
    expect(match(ctrl('р', 'KeyH'))?.action).toBe('hint');
    expect(match(ctrl('я', 'KeyZ'))?.action).toBe('undo');
    expect(match(ctrl('Я', 'KeyZ'))?.action).toBe('undo'); // Caps Lock
    expect(match(ctrl('ґ', 'Backslash'))?.action).toBe('toggleChat');
    expect(match(ctrl('н', 'KeyY'))).toBeNull();
  });

  it('follows the typed letter in another Latin layout', () => {
    // German: Z and Y change places.
    expect(match(ctrl('z', 'KeyY'))?.action).toBe('undo');
    expect(match(ctrl('y', 'KeyZ'))).toBeNull();
  });

  it('leaves plain keys and other combinations alone', () => {
    for (const key of ['7', 'z', 'h', '\\', 'Enter', 'я', 'Escape']) {
      expect(match(stroke(key))).toBeNull();
      expect(match(stroke(key, { repeat: true }))).toBeNull();
    }
    expect(match(ctrl('Z', 'KeyZ', { shiftKey: true }))).toBeNull(); // redo
    expect(match(ctrl('z', 'KeyZ', { altKey: true }))).toBeNull();
    expect(match(ctrl('z', 'KeyZ', { isComposing: true }))).toBeNull();
    expect(match(ctrl('7', 'Digit7'))).toBeNull();
  });

  it('does not take characters typed with AltGr', () => {
    const typed = ctrl('ґ', 'KeyH', {
      altKey: true,
      getModifierState: (name: string) => name === 'AltGraph',
    });
    expect(hotkeyMatches('Ctrl+Alt+H', typed)).toBe(false);
    expect(hotkeyMatches('Ctrl+Alt+H', ctrl('h', 'KeyH', { altKey: true }))).toBe(true);
  });

  it('matches signs and digits together with Shift', () => {
    expect(hotkeyMatches('Ctrl+Shift+/', ctrl('?', 'Slash', { shiftKey: true }))).toBe(true);
    expect(hotkeyMatches('Ctrl+Shift+1', ctrl('!', 'Digit1', { shiftKey: true }))).toBe(true);
    expect(hotkeyMatches('Ctrl+Shift+1', ctrl('@', 'Digit2', { shiftKey: true }))).toBe(false);
  });

  it('takes a sign from its place on the keyboard, in every layout', () => {
    // Ukrainian: `.` is typed on the `/` key, and `ю` on the `.` key.
    expect(hotkeyMatches('Ctrl+/', ctrl('.', 'Slash'))).toBe(true);
    expect(hotkeyMatches('Ctrl+.', ctrl('.', 'Slash'))).toBe(false);
    expect(hotkeyMatches('Ctrl+.', ctrl('ю', 'Period'))).toBe(true);
    expect(hotkeyMatches('Ctrl+`', ctrl("'", 'Backquote'))).toBe(true);
    expect(hotkeyMatches('Ctrl+/', ctrl('/', 'Slash'))).toBe(true);
    // Dead keys and the German `#` on the `\\` key.
    expect(hotkeyMatches('Ctrl+`', ctrl('Dead', 'Backquote'))).toBe(true);
    expect(hotkeyMatches('Ctrl+\\', ctrl('#', 'Backslash'))).toBe(true);
    // Dvorak types a letter there: the letter wins.
    expect(match(ctrl('z', 'Slash'))?.action).toBe('undo');
    expect(hotkeyMatches('Ctrl+/', ctrl('z', 'Slash'))).toBe(false);
  });

  it('reads a dead key on a letter by its place', () => {
    expect(hotkeyMatches('Alt+E', stroke('Dead', { altKey: true, code: 'KeyE' }))).toBe(true);
  });

  it('takes the numeric pad as typed, so one press is never two hotkeys', () => {
    expect(hotkeyMatches('Ctrl+1', ctrl('1', 'Numpad1'))).toBe(true);
    expect(hotkeyMatches('Ctrl+/', ctrl('/', 'NumpadDivide'))).toBe(true);
    // Without Num Lock.
    expect(hotkeyMatches('Ctrl+1', ctrl('End', 'Numpad1'))).toBe(false);
    expect(hotkeyMatches('Ctrl+End', ctrl('End', 'Numpad1'))).toBe(true);
  });

  it('keeps out of the way while the student is typing', () => {
    const check = ctrl('Enter', 'Enter');
    const undo = ctrl('я', 'KeyZ');
    expect(match(check, 'line')?.action).toBe('check');
    expect(match(check, 'text')).toBeNull();
    expect(match(ctrl('р', 'KeyH'), 'text')?.action).toBe('hint');
    expect(match(undo, 'line')).toBeNull();
    expect(match(undo, 'text')).toBeNull();
    expect(match(ctrl('\\', 'Backslash'), 'text')?.action).toBe('toggleChat');
  });

  it('takes the bindings from the config', () => {
    const hotkeys = { ...DEFAULT_HOTKEYS, check: 'F9' };
    expect(matchHotkey(hotkeys, stroke('F9'))?.action).toBe('check');
    expect(matchHotkey(hotkeys, ctrl('Enter', 'Enter'))).toBeNull();
  });
});
