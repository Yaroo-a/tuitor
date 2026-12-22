import { DEFAULT_BOARD_CONFIG } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import { chromiumSwitches } from './platform-switches.js';

describe('chromiumSwitches (ADR 0001)', () => {
  it('Linux defaults: auto ozone, Wayland window decorations', () => {
    expect(chromiumSwitches(DEFAULT_BOARD_CONFIG, 'linux', false)).toEqual([
      ['enable-features', 'WaylandWindowDecorations'],
    ]);
  });

  it('x11Compat from config forces XWayland', () => {
    const board = { x11Compat: true, waylandWindowDecorations: false };
    expect(chromiumSwitches(board, 'linux', false)).toEqual([['ozone-platform', 'x11']]);
  });

  it('an --ozone-platform on the command line wins over x11Compat', () => {
    const board = { x11Compat: true, waylandWindowDecorations: false };
    expect(chromiumSwitches(board, 'linux', true)).toEqual([]);
  });

  it('no switches on Windows and macOS', () => {
    const board = { x11Compat: true, waylandWindowDecorations: true };
    expect(chromiumSwitches(board, 'win32', false)).toEqual([]);
    expect(chromiumSwitches(board, 'darwin', false)).toEqual([]);
  });
});
