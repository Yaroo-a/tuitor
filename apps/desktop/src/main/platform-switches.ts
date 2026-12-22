// Chromium switches per ADR 0001 ("Прапорці Electron"). Pure: no `electron` import.
//
// - Linux default: nothing. Since Electron 38 `--ozone-platform` is `auto` (native Wayland in a
//   Wayland session, X11 otherwise).
// - `board.waylandWindowDecorations` (default on): `WaylandWindowDecorations`, otherwise there
//   is no frame on GNOME; harmless on Hyprland.
// - `board.x11Compat` (config, never hardcoded): force XWayland via `--ozone-platform=x11`.
// - An `--ozone-platform` given on the command line wins (smoke tests, manual runs).
// - Windows/macOS: none.
import type { BoardConfig } from '@tutor/contracts';

export type ChromiumSwitch = readonly [name: string, value?: string];

export function chromiumSwitches(
  board: BoardConfig,
  platform: NodeJS.Platform,
  hasCliOzonePlatform: boolean,
): ChromiumSwitch[] {
  if (platform !== 'linux') return [];
  const switches: ChromiumSwitch[] = [];
  if (board.x11Compat && !hasCliOzonePlatform) switches.push(['ozone-platform', 'x11']);
  if (board.waylandWindowDecorations) {
    switches.push(['enable-features', 'WaylandWindowDecorations']);
  }
  return switches;
}
