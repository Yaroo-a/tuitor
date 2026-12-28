// WCAG contrast of the text that stands on the landscape: every place, mood and colour.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLACES, placeOf, scenePalette, type Mood } from './palettes';
import { mixRgb, rgb, type Rgb } from './raster';

const css = readFileSync(new URL('../themes.css', import.meta.url), 'utf8');

/** A token of a theme: its colour and how much of it covers what is behind. */
function token(theme: 'light' | 'dark', name: string): { color: Rgb; cover: number } {
  const start = css.indexOf(theme === 'light' ? ':root {' : ":root[data-theme='dark'] {");
  const value = new RegExp(`--tt-${name}:\\s*([^;]+);`).exec(css.slice(start))![1]!;
  if (value.startsWith('#')) return { color: rgb(value), cover: 1 };
  const [r, g, b, alpha] = value.match(/[\d.]+/g)!.map(Number);
  return { color: [r!, g!, b!], cover: alpha! };
}

function luminance(color: Rgb): number {
  const [r, g, b] = color
    .map((part) => part / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

const MOODS: Mood[] = ['day', 'evening', 'night'];
const CASES = PLACES.flatMap((place) => MOODS.map((mood) => [place, mood] as const));

describe.each(CASES)('text on %s, %s', (place, mood) => {
  const theme = mood === 'night' ? 'dark' : 'light';
  const { sky, far, middle, near, ground, field, snow, sea, seaHigh, cloud, cloudLow, halo } =
    scenePalette(place, mood);
  // Trees, stars and the disc of the sun stay out of the columns with text (`clear`).
  const behind = [...sky, far, middle, near, ground, field, cloud, cloudLow, halo].concat(
    [snow, sea, seaHigh].filter((color) => color !== undefined),
  );
  const glass = token(theme, 'glass');

  it.each(['on-scene', 'on-scene-muted'])('%s straight on the picture: 4.5:1', (name) => {
    const { color } = token(theme, name);
    for (const back of behind) {
      expect(contrast(color, back), back.join()).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['fg', 'fg-muted', 'on-scene', 'on-scene-muted'])('%s on glass: 4.5:1', (name) => {
    const { color } = token(theme, name);
    for (const back of behind) {
      const seen = mixRgb(back, glass.color, glass.cover);
      expect(contrast(color, seen), back.join()).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('the ground melts into the page background without a line', () => {
    expect(field).toEqual(token(theme, 'bg').color);
  });
});

it('what is not drawn yet is shown as the meadow of the elephant', () => {
  expect(['pet', 'autumn', 'snow', 'meadow'].map((b) => placeOf(b as 'pet'))).toEqual(
    Array(4).fill('meadow'),
  );
  expect(placeOf('coast')).toBe('coast');
});
