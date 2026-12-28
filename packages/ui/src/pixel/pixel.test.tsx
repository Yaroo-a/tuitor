// @vitest-environment jsdom
import { petManifest } from '@tutor/pet';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../theme/use-theme';
import { CLOUD_STEP_MS, Landscape, PetStill, Plant, PlantCard } from './art';
import { PLACES, type Mood } from './palettes';
import { artPixel, useArtPixel } from './pixel-scale';
import { drawCard, drawPlant, PLANT_NAMES, plantForCourse, plantsForCourses } from './plants';
import { Raster } from './raster';
import { drawClouds, drawScene, type SceneOptions } from './scene';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A display whose scale can change, as when the window moves to another one. */
function stubDisplay(initial: { ratio: number }) {
  const display = { ...initial };
  const queries = new Set<{ query: string; listener: () => void }>();
  const matches = (query: string) => query.includes(`${display.ratio}dppx`);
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
    set(next: { ratio: number }) {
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
});

describe('PetStill', () => {
  const { frameWidth, frameHeight, durationsMs } = petManifest.stages.calf.idle;
  function Pet() {
    return <PetStill stage="calf" px={useArtPixel(2)} />;
  }

  it('shows the first idle frame and follows the display scale', () => {
    const display = stubDisplay({ ratio: 1 });
    const { unmount } = render(<Pet />);
    const pet = screen.getByRole('img', { name: 'Слоненя' });
    expect(pet.style.width).toBe(`${frameWidth * 2}px`);
    expect(pet.style.backgroundSize).toBe(
      `${frameWidth * durationsMs.length * 2}px ${frameHeight * 2}px`,
    );
    expect(pet.style.backgroundImage).toContain('idle');

    display.set({ ratio: 1.25 });
    expect(parseFloat(pet.style.width)).toBeCloseTo(frameWidth * 1.6, 1);
    // The query of the old ratio is gone, so the next change is seen too.
    display.set({ ratio: 1.7 });
    expect(parseFloat(pet.style.width)).toBeCloseTo((frameWidth * 3) / 1.7, 1);

    unmount();
    expect(display.queries.size).toBe(0);
  });
});

const MOODS: Mood[] = ['day', 'evening', 'night'];
const OPTIONS: SceneOptions = {
  ...{ width: 320, horizon: 90, fade: 60, seed: 7, place: 'meadow', mood: 'day' },
  light: [0.7, 0.3],
  clear: [0, 0.5],
};

describe('landscape', () => {
  it('is the same every time and has no holes, in every place and mood', () => {
    const seen = new Set<string>();
    for (const place of PLACES) {
      for (const mood of MOODS) {
        const picture = drawScene({ ...OPTIONS, place, mood });
        expect(picture.data).toEqual(drawScene({ ...OPTIONS, place, mood }).data);
        expect(picture.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
        seen.add(picture.data.join());
      }
    }
    expect(seen.size).toBe(PLACES.length * MOODS.length);
  });

  it('the halves of the cloud strip are the same, so it moves without a seam', () => {
    const { data, width, height } = drawClouds({ ...OPTIONS, width: 600 });
    const half = width / 2;
    for (let y = 0; y < height; y++) {
      const row = data.subarray(y * width * 4, (y + 1) * width * 4);
      expect(row.subarray(0, half * 4)).toEqual(row.subarray(half * 4));
    }
    expect(data.some((value) => value > 0)).toBe(true);
  });

  it('clouds move by whole art pixels and stand still with reduced motion', () => {
    vi.useFakeTimers();
    try {
      const { width, horizon, fade, seed, light, clear } = OPTIONS;
      const scene = { width, horizon, fade, seed, light, clear: clear!, px: 1.6 };
      const show = (moving: boolean) => (
        <Landscape scene={scene} place="meadow" mood="day" moving={moving} />
      );
      const { container, rerender } = render(show(true));
      const clouds = container.querySelectorAll('canvas')[1]!;
      const at = () => parseFloat(clouds.style.translate);
      expect(at()).toBeCloseTo(-width * 1.6);
      act(() => {
        vi.advanceTimersByTime(CLOUD_STEP_MS * 2);
      });
      expect(at()).toBeCloseTo((2 - width) * 1.6);
      rerender(show(false));
      act(() => {
        vi.advanceTimersByTime(CLOUD_STEP_MS * 5);
      });
      expect(at()).toBeCloseTo((2 - width) * 1.6);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('when the landscape is drawn', () => {
  const scene = {
    ...{ width: 320, horizon: 90, fade: 60, seed: 7, px: 2 },
    light: [0.7, 0.3] as const,
    clear: [0, 0.5] as const,
  };
  /** Every picture that is made asks for its own memory. */
  const drawn = (run: () => void) => {
    const pictures = vi.spyOn(Raster.prototype, 'column');
    run();
    const { length } = pictures.mock.calls;
    pictures.mockRestore();
    return length;
  };

  it('again only when something it depends on has changed', () => {
    const { rerender } = render(
      <Landscape scene={scene} place="meadow" mood="day" moving={false} />,
    );
    const again = (next: Partial<ComponentProps<typeof Landscape>>) =>
      drawn(() => {
        rerender(
          <Landscape
            {...{ scene: { ...scene, light: [0.7, 0.3], clear: [0, 0.5] } }}
            {...{ place: 'meadow', mood: 'day', moving: false, ...next }}
          />,
        );
      });
    expect(again({})).toBe(0);
    expect(again({ moving: true })).toBe(0);
    expect(again({ mood: 'evening' })).toBeGreaterThan(0);
    expect(again({ mood: 'evening', place: 'coast' })).toBeGreaterThan(0);
  });

  it('the clouds wait while the window is hidden', () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const { container } = render(
        <Landscape scene={scene} place="meadow" mood="day" moving={true} />,
      );
      const clouds = container.querySelectorAll('canvas')[1]!;
      const start = clouds.style.translate;
      act(() => {
        vi.advanceTimersByTime(CLOUD_STEP_MS * 3);
      });
      expect(clouds.style.translate).toBe(start);
      hidden.mockReturnValue(false);
      act(() => {
        vi.advanceTimersByTime(CLOUD_STEP_MS);
      });
      expect(clouds.style.translate).not.toBe(start);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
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
        "apple",
        "pine",
        "lavender",
      ]
    `);
  });

  it('courses have different plants while there are enough of them', () => {
    const ids = Array.from({ length: PLANT_NAMES.length + 3 }, (_, i) => `course-${i}`);
    const plants = plantsForCourses(ids);
    expect(new Set(ids.slice(0, PLANT_NAMES.length).map((id) => plants.get(id))).size).toBe(
      PLANT_NAMES.length,
    );
    expect(ids.every((id) => PLANT_NAMES.includes(plants.get(id)!))).toBe(true);
    // A course added at the end changes no plant that is already there.
    expect([...plantsForCourses(ids.slice(0, 5))]).toEqual([...plants].slice(0, 5));
  });

  it('each is another drawing; a card has no holes', () => {
    const drawings = PLANT_NAMES.map((name) => drawPlant(name, false).data.join());
    expect(new Set(drawings).size).toBe(PLANT_NAMES.length);
    const { data } = drawCard('fern', 90, 42, true);
    expect(data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
  });

  it('the pictures are hidden from screen readers', () => {
    stubDisplay({ ratio: 1 });
    const { container, rerender } = render(<PlantCard name="fern" />, {
      wrapper: ({ children }) => <ThemeProvider>{children}</ThemeProvider>,
    });
    expect(container.querySelector('[data-plant="fern"]')!.getAttribute('aria-hidden')).toBe(
      'true',
    );
    rerender(<Plant name="apple" scale={3} />);
    const canvas = container.querySelector('canvas')!;
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
    expect(canvas.style.width).toBe('96px');
  });
});
