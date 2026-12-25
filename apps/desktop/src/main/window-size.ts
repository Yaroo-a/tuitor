// Sizes of the main window (QUESTIONS п.33). Pure: no `electron` import.

export const DEFAULT_WINDOW = { width: 1280, height: 800 };
export const SMALLEST_WINDOW = { width: 1100, height: 700 };

/** The window never gets larger than the work area, its smallest size included. */
export function windowSize(workArea: { readonly width: number; readonly height: number }): {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
} {
  const fit = (wanted: number, available: number): number =>
    available > 0 ? Math.min(wanted, available) : wanted;
  return {
    width: fit(DEFAULT_WINDOW.width, workArea.width),
    height: fit(DEFAULT_WINDOW.height, workArea.height),
    minWidth: fit(SMALLEST_WINDOW.width, workArea.width),
    minHeight: fit(SMALLEST_WINDOW.height, workArea.height),
  };
}
