// Pixel art stays crisp only when one art pixel covers a whole number of physical pixels. The
// wanted size is given in CSS pixels, so on a fractional display scale it is rounded down:
// 2 CSS px are 2 physical ones at 100%, still 2 at 125% (1.6 CSS px) and 3 at 150%.
import { useSyncExternalStore } from 'react';

/** The same condition as the compact block of tokens.css. */
export const COMPACT_QUERY = '(width < 1280px) or (height < 780px)';

/** Wanted size of one art pixel in CSS px: in a normal and in a compact window. */
const SIZES = {
  scene: { normal: 2, compact: 1 },
  /** The folded column: the same pet, half the size. */
  strip: { normal: 1, compact: 1 },
  soil: { normal: 2, compact: 2 },
  plant: { normal: 3, compact: 2 },
} as const;
export type ArtSize = keyof typeof SIZES;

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

function subscribeCompact(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  const query = matchMedia(COMPACT_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

const isCompact = () => typeof matchMedia === 'function' && matchMedia(COMPACT_QUERY).matches;

export function useCompact(): boolean {
  return useSyncExternalStore(subscribeCompact, isCompact);
}

/** CSS size of one art pixel for this kind of art, in the current window and display. */
export function useArtPixel(size: ArtSize): number {
  const ratio = useSyncExternalStore(subscribeRatio, currentRatio);
  const compact = useCompact();
  return artPixel(SIZES[size][compact ? 'compact' : 'normal'], ratio);
}
