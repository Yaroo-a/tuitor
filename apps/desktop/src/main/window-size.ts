// Sizes of the main window (QUESTIONS п.33, ADR 0022). Pure: no `electron` import.

export type Size = { readonly width: number; readonly height: number };

export const DEFAULT_WINDOW: Size = { width: 1280, height: 800 };
export const SMALLEST_WINDOW: Size = { width: 1100, height: 700 };

/** A work area below this is not a screen: Chromium's headless mode reports 1x1. */
const SMALLEST_PLAUSIBLE_AREA: Size = { width: 320, height: 240 };

export type WindowSize = Size & { readonly minWidth?: number; readonly minHeight?: number };

/**
 * The window never gets larger than the work area, its smallest size included.
 *
 * On Wayland there is no smallest size. A tiling compositor ignores it and gives the window its
 * tile, but Chromium still lays the page out at the smallest size, so the bottom of the page ends
 * up outside the window. Enlarged system text makes it worse: Chromium multiplies the smallest
 * size by the text scale.
 */
export function windowSize(workArea: Size, wayland: boolean): WindowSize {
  const size = fitted(DEFAULT_WINDOW, workArea);
  if (wayland) return size;
  const min = fitted(SMALLEST_WINDOW, workArea);
  return { ...size, minWidth: min.width, minHeight: min.height };
}

/**
 * The size to open with on Wayland once the text scale is known: the work area reported by
 * Electron does not include the text scale, while window sizes are multiplied by it.
 */
export function openingSizeForTextScale(workArea: Size, textScale: number): Size {
  const scale = Number.isFinite(textScale) && textScale > 1 ? textScale : 1;
  if (!isPlausible(workArea)) return DEFAULT_WINDOW;
  return {
    width: Math.min(DEFAULT_WINDOW.width, Math.floor(workArea.width / scale)),
    height: Math.min(DEFAULT_WINDOW.height, Math.floor(workArea.height / scale)),
  };
}

/**
 * Whether Chromium draws through Wayland. Without an explicit platform it chooses Wayland in a
 * Wayland session (Electron 38+).
 */
export function isWaylandWindow(
  platform: NodeJS.Platform,
  ozonePlatform: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (platform !== 'linux') return false;
  if (ozonePlatform !== '' && ozonePlatform !== 'auto') return ozonePlatform === 'wayland';
  return env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(env['WAYLAND_DISPLAY']);
}

function isPlausible(area: Size): boolean {
  return (
    area.width >= SMALLEST_PLAUSIBLE_AREA.width && area.height >= SMALLEST_PLAUSIBLE_AREA.height
  );
}

function fitted(wanted: Size, area: Size): Size {
  if (!isPlausible(area)) return wanted;
  return {
    width: Math.min(wanted.width, area.width),
    height: Math.min(wanted.height, area.height),
  };
}
