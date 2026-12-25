// @vitest-environment jsdom
import { petManifest } from '@tutor/pet';
import { act, cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Meadow, Plant, PlantStrip } from './art';
import { meadow, soilStrip } from './landscape';
import { COMPACT_QUERY, artPixel } from './pixel-scale';
import { PLANT_NAMES, plantForCourse } from './plants';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A display whose scale and window size can change, as when the window moves to another one. */
function stubDisplay(initial: { ratio: number; compact?: boolean }) {
  const display = { compact: false, ...initial };
  const queries = new Set<{ query: string; listener: () => void }>();
  const matches = (query: string) =>
    query === COMPACT_QUERY ? display.compact : query.includes(`${display.ratio}dppx`);
  vi.stubGlobal('devicePixelRatio', display.ratio);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches(query);
    },
    addEventListener: (_: string, listener: () => void) => queries.add({ query, listener }),
    removeEventListener: (_: string, listener: () => void) => {
      for (const entry of queries) {
        if (entry.query === query && entry.listener === listener) queries.delete(entry);
      }
    },
  }));
  return {
    queries,
    set(next: { ratio?: number; compact?: boolean }) {
      const before = [...queries].map((entry) => ({ entry, was: matches(entry.query) }));
      Object.assign(display, next);
      vi.stubGlobal('devicePixelRatio', display.ratio);
      act(() => {
        for (const { entry, was } of before) {
          if (matches(entry.query) !== was) entry.listener();
        }
      });
    },
  };
}

describe('artPixel', () => {
  it.each([
    [2, 1, 2],
    [2, 1.25, 1.6],
    [1, 1.25, 0.8],
    [3, 1.25, 2.4],
    [2, 1.5, 2],
    [2, 2, 2],
    [1, 0.5, 2],
  ])('%s px at scale %s is %s CSS px', (wanted, ratio, css) => {
    expect(artPixel(wanted, ratio)).toBeCloseTo(css, 10);
  });

  it('is always a whole number of physical pixels and never larger than asked', () => {
    for (const ratio of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.25, 3]) {
      for (const wanted of [1, 2, 3, 4]) {
        const physical = artPixel(wanted, ratio) * ratio;
        expect(physical).toBeCloseTo(Math.round(physical), 6);
        expect(physical).toBeGreaterThanOrEqual(1);
        expect(artPixel(wanted, ratio)).toBeLessThanOrEqual(wanted + 0.01);
      }
    }
  });

  it('the compact condition is the one of tokens.css', () => {
    const tokens = readFileSync(`${process.cwd()}/src/tokens.css`, 'utf8');
    expect(tokens).toContain(`@media ${COMPACT_QUERY} {`);
  });
});

describe('Meadow', () => {
  const pet = () => screen.getByRole('img', { name: 'Слоненя' });
  const { frameWidth, frameHeight, durationsMs } = petManifest.stages.calf.idle;

  it('shows the first idle frame and follows the display scale and the window size', () => {
    const display = stubDisplay({ ratio: 1 });
    const { unmount } = render(<Meadow pet="calf" />);
    expect(pet().style.width).toBe(`${frameWidth * 2}px`);
    expect(pet().style.backgroundSize).toBe(
      `${frameWidth * durationsMs.length * 2}px ${frameHeight * 2}px`,
    );
    expect(pet().style.backgroundImage).toContain('idle');

    display.set({ ratio: 1.25 });
    expect(parseFloat(pet().style.width)).toBeCloseTo(frameWidth * 1.6);
    // The query of the old ratio is gone, so the next change is seen too.
    display.set({ ratio: 1 });
    expect(pet().style.width).toBe(`${frameWidth * 2}px`);
    display.set({ compact: true });
    expect(pet().style.width).toBe(`${frameWidth}px`);

    unmount();
    expect(display.queries.size).toBe(0);
  });

  it('works without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    render(<Meadow pet="seedling" size="strip" />);
    expect(pet().style.width).toBe(`${petManifest.stages.seedling.idle.frameWidth}px`);
  });
});

describe('landscape', () => {
  it('is drawn on whole art pixels and is the same every time', () => {
    const options = { width: 200, height: 92, seed: 7 };
    for (const art of [meadow(options), soilStrip(200, 5)]) {
      for (const { kind, d } of art.layers) expect(d, kind).not.toMatch(/\.|NaN|undefined/);
    }
    expect(meadow(options)).toEqual(meadow(options));
    expect(soilStrip(200, 5)).not.toEqual(soilStrip(200, 6));
  });
});

describe('course plants', () => {
  it('the same course always has the same plant; many courses use all of them', () => {
    expect(plantForCourse('course-a')).toBe(plantForCourse('course-a'));
    const used = new Set(Array.from({ length: 200 }, (_, i) => plantForCourse(`course-${i}`)));
    expect([...used].sort()).toEqual([...PLANT_NAMES].sort());
    expect(PLANT_NAMES).toContain(plantForCourse(''));
    // Pinned: changing the hash would silently replant every course.
    expect(['c1', 'c2', 'мікро'].map(plantForCourse)).toMatchInlineSnapshot(`
      [
        "tree",
        "daisy",
        "berry",
      ]
    `);
  });

  it('a strip can be an empty bed; the art is hidden from screen readers', () => {
    stubDisplay({ ratio: 1 });
    const { container, rerender } = render(<PlantStrip plant="fern" seed={1} />);
    expect(container.querySelector('[data-plant="fern"]')).toBeTruthy();
    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    rerender(<PlantStrip seed={1} />);
    expect(container.querySelector('[data-plant]')).toBeNull();
    rerender(<Plant name="tree" />);
    expect(container.querySelector('svg')!.style.width).toBe('48px');
  });
});
