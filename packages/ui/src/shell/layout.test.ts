import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lightRadius, sceneHeight } from '../pixel/scene';
import { isCompact, NARROW_WIDTH, seedlingPlace, shellLayout, type SceneKind } from './layout';

// Physical screens and scales, divided by the text sizes of the system.
const WINDOWS = [
  [900, 560, 1],
  [1100, 700, 1],
  [1280, 800, 1],
  [1920, 1040, 1.25],
  [2560, 1440, 1],
  [2560, 1440, 1.5],
] as const;
const TEXT = [1, 1.25, 1.36, 1.5, 2];
const CASES = WINDOWS.flatMap(([width, height, scale]) =>
  TEXT.map((text) => ({
    width: Math.floor(width / text),
    height: Math.floor(height / text),
    ratio: scale * text,
  })),
);
const KINDS: SceneKind[] = ['home', 'course', 'lesson', 'settings', 'first'];

describe.each(CASES)('$width x $height at $ratio', (size) => {
  const whole = (px: number) => expect(px * size.ratio).toBeCloseTo(Math.round(px * size.ratio), 6);

  it.each(KINDS)('%s: whole physical pixels, the picture covers the width', (kind) => {
    for (const folded of [null, 112]) {
      const { scene, petPixel, horizon } = shellLayout({ ...size, kind, folded });
      whole(scene.px);
      whole(petPixel);
      expect(petPixel).toBeGreaterThan(0);
      expect(scene.width * scene.px).toBeGreaterThanOrEqual(size.width);
      expect(horizon).toBeCloseTo(scene.horizon * scene.px, 6);
      expect(horizon).toBeLessThanOrEqual(size.height);
      expect(sceneHeight(scene)).toBeGreaterThan(scene.horizon);
    }
  });

  it.each(KINDS)('%s: the sun and the moon are not under the buttons of the header', (kind) => {
    for (const folded of [null, 112]) {
      const { scene, head } = shellLayout({ ...size, kind, folded });
      const radius = lightRadius(scene.horizon) * scene.px;
      const [x, y] = [scene.light[0] * size.width, scene.light[1] * scene.horizon * scene.px];
      const beside = x + radius <= size.width - 112;
      const below = y - radius >= head;
      // A lesson has its buttons anywhere in the header.
      expect(below || (beside && kind !== 'lesson'), `${x} ${y} ${radius}`).toBe(true);
    }
  });

  it.each(['home', 'course', 'lesson'] as const)('%s: the order of the column', (kind) => {
    const layout = shellLayout({ ...size, kind, folded: null });
    expect(layout.narrow).toBe(size.width < NARROW_WIDTH);
    if (layout.pet === 'strip') {
      // The header, the composer with the pet beside it, and room for the conversation over the
      // board. Its real edges are measured in the browser: jsdom has no layout.
      expect(layout.side === 0).toBe(layout.narrow);
      expect(size.height - layout.head - 68).toBeGreaterThanOrEqual(120);
      expect(layout.petPixel * 78).toBeLessThanOrEqual(78);
      return;
    }
    expect(layout.horizon).toBeLessThanOrEqual(size.height / 3 + 1);
    // What is left under the scene, without the composer and the buttons of a lesson.
    const rest = size.height - layout.horizon - 68 - (kind === 'lesson' ? 44 : 0);
    expect(rest).toBeGreaterThanOrEqual(120);
    expect(layout.petPixel).toBeLessThanOrEqual(3);
  });
});

it('1113x564 at 1.7: a visible pet, the conversation and the composer', () => {
  const layout = shellLayout({
    width: 1113,
    height: 564,
    ratio: 1.7,
    kind: 'lesson',
    folded: null,
  });
  expect(layout.pet).toBe('scene');
  expect(layout.petPixel * 1.7).toBeCloseTo(3);
  expect(layout.horizon).toBeGreaterThan(160);
  expect(564 - layout.horizon - 112).toBeGreaterThan(270);
});

it('a low window puts the pet beside the composer instead of taking the conversation', () => {
  const layout = shellLayout({ width: 900, height: 280, ratio: 1, kind: 'lesson', folded: null });
  expect(layout).toMatchObject({ narrow: false, pet: 'strip', petPixel: 1 });
});

it('the first pet leaves the middle of a low window to the text', () => {
  const place = (width: number, height: number, ratio: number) =>
    seedlingPlace(
      { width, height, ratio },
      shellLayout({ width, height, ratio, kind: 'first', folded: null }),
    );
  const low = place(450, 280, 2);
  expect(low.left).toBeGreaterThan(450 * 0.75);
  expect(low.left + 81 * low.px).toBeLessThanOrEqual(450);
  const usual = place(1280, 800, 1);
  expect(usual.left + 40.5 * usual.px).toBeCloseTo(640, -1);
});

it('the narrow width is the breakpoint of styles.css', () => {
  const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  expect(styles).toContain(`--breakpoint-wide: ${NARROW_WIDTH}px;`);
});

it('the compact condition is the one of tokens.css', () => {
  const tokens = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');
  expect(tokens).toContain('@media (width < 1280px) or (height < 780px) {');
  expect([isCompact(1279, 900), isCompact(1280, 779), isCompact(1280, 780)]).toEqual([
    true,
    true,
    false,
  ]);
});
