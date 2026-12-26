// Pixel art stays crisp only when one art pixel covers a whole number of physical pixels. The
// wanted size is given in CSS pixels, so on a fractional display scale it is rounded down:
// 2 CSS px are 2 physical ones at 100%, still 2 at 125% (1.6 CSS px) and 3 at 150%.
import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';

/** CSS size of one art pixel, a whole number of physical ones (at least one). */
export function artPixel(wanted: number, devicePixelRatio: number): number {
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(1, Math.floor(wanted * ratio + 1e-3)) / ratio;
}

/**
 * CSS size of `count` art pixels. Layout counts in 1/64 of a pixel and rounds down, which could
 * leave a picture one physical pixel short: then its last art pixels are uneven.
 */
export const artSize = (count: number, px: number): number =>
  Math.ceil(count * px * 64 - 1e-3) / 64;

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

/**
 * Puts a picture on the grid of physical pixels. A box between two of them is rounded by each of
 * its sides on its own, which can make one art pixel wider than another. Margins, because a
 * transform would be drawn between the pixels again.
 */
export function useOnPixelGrid(ref: RefObject<HTMLElement | null>): void {
  const ratio = usePixelRatio();
  // After every render: what stands above the picture may have changed.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { style } = element;
    style.margin = '';
    const { left, top } = element.getBoundingClientRect();
    const offset = (at: number) => (Math.round(at * ratio) - at * ratio) / ratio;
    const [x, y] = [offset(left), offset(top)];
    if (x !== 0 || y !== 0) style.margin = `${y}px ${-x}px ${-y}px ${x}px`;
  });
}
