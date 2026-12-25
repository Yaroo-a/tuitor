// The colours as they are in the real CSS files: WCAG contrast of every text pair of the app.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLANT_COLORS, PLANT_NAMES, plantRuns } from './pixel/plants';

const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('./themes.css');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--tt-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]),
  );
}
const THEMES = { light: block(':root'), dark: block(":root[data-theme='dark']") };

function luminance(hex: string): number {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

/** Text colour, then every surface it stands on. */
const TEXT: [string, string[]][] = [
  [
    'fg',
    [
      'bg',
      'surface',
      'sunken',
      'leaf',
      'student-soft',
      'ok-soft',
      'no-soft',
      'warn-soft',
      'board',
      'island',
      'island-hover',
      'sky',
    ],
  ],
  ['fg-muted', ['bg', 'surface', 'sunken', 'board', 'island', 'island-hover', 'sky']],
  ['accent', ['bg', 'surface']],
  ['accent-fg', ['accent', 'accent-hover']],
  ['leaf-fg', ['leaf']],
  ['student', ['bg', 'surface', 'student-soft', 'board']],
  ['ok', ['bg', 'surface', 'ok-soft']],
  ['no', ['bg', 'surface', 'no-soft']],
  ['warn', ['bg', 'surface', 'sunken', 'warn-soft']],
  ['danger', ['bg', 'surface', 'sunken', 'island']],
  ['hero-fg', ['hero']],
  ['hero-muted', ['hero']],
  ['hero-btn-fg', ['hero-btn']],
];

describe.each(Object.entries(THEMES))('%s theme', (_, theme) => {
  it.each(TEXT.flatMap(([text, surfaces]) => surfaces.map((surface) => [text, surface] as const)))(
    '%s on %s is at least 4.5:1',
    (text, surface) => {
      expect(contrast(theme[text]!, theme[surface]!)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['bg', 'surface', 'sunken', 'board', 'island', 'island-hover', 'leaf'])(
    'the focus ring on %s: 3:1',
    (surface) => {
      expect(contrast(theme['ring']!, theme[surface]!)).toBeGreaterThanOrEqual(3);
    },
  );

  it('the focus ring on hero: 3:1', () => {
    expect(contrast(theme['ring-on-hero']!, theme['hero']!)).toBeGreaterThanOrEqual(3);
  });

  it.each(['surface', 'bg', 'sunken'])('the field border on %s: 3:1', (surface) => {
    expect(contrast(theme['line-field']!, theme[surface]!)).toBeGreaterThanOrEqual(3);
  });
});

it('both themes define the same tokens', () => {
  expect(Object.keys(THEMES.dark).sort()).toEqual(Object.keys(THEMES.light).sort());
});

it('every --tt- variable in use is defined', () => {
  const tokens = read('./tokens.css') + css;
  const used = ['./styles.css', './board-theme.css', './pixel/pixel.css'].flatMap((file) =>
    [...read(file).matchAll(/var\((--tt-[\w-]+)/g)].map((m) => m[1]!),
  );
  expect(used.length).toBeGreaterThan(50);
  for (const name of used) expect(tokens, name).toContain(`${name}:`);
});

it('hero scope swaps the focus ring token and field shadows use the field border token', () => {
  const styles = read('./styles.css');
  expect(styles).toMatch(/\.bg-hero\s*\{[^}]*--tt-ring:\s*var\(--tt-ring-on-hero\)/);
  expect(styles).toMatch(/--shadow-field:\s*inset 0 0 0 1px var\(--tt-line-field\)/);
});

it('the font is bundled with its licence and has a name no system font has', () => {
  const styles = read('./styles.css');
  const url = /@font-face \{[^}]*url\('(\.\/[^']+)'\)/.exec(styles)?.[1];
  expect(styles).not.toMatch(/local\(|https?:/);
  const font = readFileSync(new URL(url!, import.meta.url));
  expect(font.subarray(0, 4).toString('hex')).toBe('00010000');
  expect(read('./tokens.css')).toContain("--tt-font-sans: 'Tutor Manrope'");
  expect(read('./assets/fonts/OFL.txt')).toMatch(/Manrope Project Authors[\s\S]*Version 1\.1/);
});

it('plants use only known colours and stay inside their map', () => {
  for (const name of PLANT_NAMES) {
    const runs = plantRuns(name);
    expect(runs.length).toBeGreaterThan(20);
    for (const run of runs) {
      expect(PLANT_COLORS[run.color], `${name} ${run.color}`).toBeDefined();
      expect(run.x + run.width).toBeLessThanOrEqual(16);
      expect(run.y).toBeLessThan(16);
    }
  }
});
