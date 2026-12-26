// Pixel art stays crisp only when one art pixel covers a whole number of physical pixels. The
// wanted size is given in CSS pixels, so on a fractional display scale it is rounded down:
// 2 CSS px are 2 physical ones at 100%, still 2 at 125% (1.6 CSS px) and 3 at 150%.
import { useSyncExternalStore } from 'react';

/** CSS size of one art pixel, a whole number of physical ones (at least one). */
export function artPixel(wanted: number, devicePixelRatio: number): number {
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(1, Math.floor(wanted * ratio + 1e-3)) / ratio;
}

const currentRatio = () => (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);

/** The window can move to a display with another scale: the query matches one ratio only. */
function subscribeRatio(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  let query: MediaQueryList | undefined;
  const changed = () => {
    watch();
    onChange();
  };
  const watch = () => {
    query?.removeEventListener('change', changed);
    query = matchMedia(`(resolution: ${currentRatio()}dppx)`);
    query.addEventListener('change', changed);
  };
  watch();
  return () => query?.removeEventListener('change', changed);
}

/** Physical pixels in one CSS pixel: the scale of the display times the text size of the system. */
export function usePixelRatio(): number {
  return useSyncExternalStore(subscribeRatio, currentRatio);
}

/** CSS size of one art pixel on the current display. */
export function useArtPixel(wanted: number): number {
  return artPixel(wanted, usePixelRatio());
}
