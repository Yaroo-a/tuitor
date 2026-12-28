// Course plants: own drawings, 32x32, shaded shapes with an ink outline, the same hand as the pet.
import { Raster, rgb, type Picture, type Rgb } from './raster';

export const PLANT_SIZE = 32;

/** Four tones of a colour, from light to shade. */
const RAMPS = {
  leaf: ['#c6e07a', '#9cc857', '#6fa24e', '#4c7f47'],
  deep: ['#8fbf7a', '#5f9a63', '#3f7a57', '#2d5f4c'],
  gold: ['#ffe48a', '#f2c84b', '#d99e2f', '#b0761f'],
  wood: ['#c39a72', '#a07c63', '#7f604c', '#604838'],
  rose: ['#ffc4c0', '#f09093', '#d3626f', '#a9455a'],
  red: ['#f4917c', '#db5f4c', '#b8433b', '#8e3134'],
  white: ['#ffffff', '#fdf9e8', '#e3e4d6', '#bfc9c0'],
  violet: ['#d3c2f2', '#ae97de', '#8670bf', '#655199'],
  blue: ['#b4cbf5', '#7f9fe0', '#5a78c0', '#435a98'],
  pot: ['#edb491', '#d38b66', '#b06a4c', '#8a4f3b'],
} as const;
type Ramp = keyof typeof RAMPS;
const INK = 'ink';

interface BlobStyle {
  /** An ink outline around it; without one it is a part of what is under it. */
  outline?: boolean;
  /** How uneven the shading is. */
  rough?: number;
  turn?: number;
}

class Sprite {
  readonly cells: (string | null)[] = new Array<string | null>(PLANT_SIZE ** 2).fill(null);

  part(cells: readonly (readonly [number, number, string])[], outline = true): void {
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < PLANT_SIZE && y < PLANT_SIZE;
    const own = new Map<number, string>();
    for (const [x, y, color] of cells) if (inside(x, y)) own.set(y * PLANT_SIZE + x, color);
    if (outline) {
      for (const at of own.keys()) {
        const x = at % PLANT_SIZE;
        const y = Math.floor(at / PLANT_SIZE);
        for (const [nx, ny] of [
          [x + 1, y],
          [x - 1, y],
          [x, y + 1],
          [x, y - 1],
        ] as const) {
          const beside = ny * PLANT_SIZE + nx;
          if (inside(nx, ny) && !own.has(beside)) this.cells[beside] = INK;
        }
      }
    }
    for (const [at, color] of own) this.cells[at] = color;
  }

  blob(cx: number, cy: number, rx: number, ry: number, ramp: Ramp, style: BlobStyle = {}): void {
    const { outline = true, rough = 0.3, turn = 0 } = style;
    const sin = Math.sin(turn);
    const cos = Math.cos(turn);
    const long = Math.max(rx, ry);
    const cells: [number, number, string][] = [];
    for (let y = 0; y < PLANT_SIZE; y++) {
      for (let x = 0; x < PLANT_SIZE; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const u = (dx * cos + dy * sin) / rx;
        const v = (-dx * sin + dy * cos) / ry;
        if (u * u + v * v > 1) continue;
        const grain = (((x * 7 + y * 13) ^ (x * y)) % 5) / 5 - 0.4;
        const shade = (dx / long) * 0.5 + (dy / long) * 0.85 + grain * rough;
        const tone = shade < -0.5 ? 0 : shade < 0.1 ? 1 : shade < 0.58 ? 2 : 3;
        cells.push([x, y, RAMPS[ramp][tone]]);
      }
    }
    this.part(cells, outline);
  }

  line(
    from: readonly [number, number],
    to: readonly [number, number],
    thickness: number,
    ramp: Ramp,
    tone = 1,
  ): void {
    const [x0, y0] = from;
    const [x1, y1] = to;
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    const cells: [number, number, string][] = [];
    for (let k = 0; k <= steps; k++) {
      const x = Math.round(x0 + ((x1 - x0) * k) / steps);
      const y = Math.round(y0 + ((y1 - y0) * k) / steps);
      for (let j = 0; j < thickness; j++) {
        cells.push([x + j, y, RAMPS[ramp][Math.min(3, tone + j) as 0 | 1 | 2 | 3]]);
      }
    }
    this.part(cells);
  }

  dots(at: readonly (readonly [number, number])[], ramp: Ramp, tone: 0 | 1 | 2 | 3 = 1): void {
    this.part(
      at.map(([x, y]) => [x, y, RAMPS[ramp][tone]]),
      false,
    );
  }
}

const FLAT: BlobStyle = { rough: 0 };
const INNER: BlobStyle = { outline: false };
const FLAT_INNER: BlobStyle = { outline: false, rough: 0 };
const turned = (turn: number, rough = 0.2): BlobStyle => ({ rough, turn });

const DRAWINGS = {
  apple(s: Sprite) {
    s.line([15, 20], [15, 29], 3, 'wood');
    s.blob(9, 14, 6, 5.5, 'leaf');
    s.blob(23, 14, 6, 5.5, 'leaf');
    s.blob(16, 10, 9, 8, 'leaf');
    s.blob(16, 16, 7, 4.5, 'leaf', INNER);
    for (const [x, y] of [
      [11, 8],
      [20, 7],
      [16, 14],
      [8, 15],
      [24, 14],
    ] as const) {
      s.blob(x, y, 1.6, 1.6, 'red', FLAT_INNER);
    }
  },
  pine(s: Sprite) {
    s.line([15, 24], [15, 29], 3, 'wood');
    for (const [bottom, width] of [
      [25, 10],
      [18, 8],
      [11, 6],
    ] as const) {
      const cells: [number, number, string][] = [];
      for (let j = 0; j < 9; j++) {
        const half = Math.round((width * (j + 1)) / 9);
        const low = j > 6;
        for (let i = -half; i <= half; i++) {
          const tone = i < -half * 0.3 ? (low ? 1 : 0) : i < half * 0.45 ? (low ? 2 : 1) : 3;
          cells.push([16 + i, bottom - 8 + j, RAMPS.deep[tone]]);
        }
      }
      s.part(cells);
    }
  },
  sunflower(s: Sprite) {
    s.line([15, 17], [15, 29], 2, 'leaf', 2);
    s.blob(9, 24, 5, 2.5, 'leaf', turned(0.5));
    s.blob(22, 22, 5, 2.5, 'leaf', turned(-0.5));
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2;
      s.blob(16 + Math.cos(angle) * 7, 10 + Math.sin(angle) * 7, 2.8, 2.8, 'gold');
    }
    s.blob(16, 10, 6.5, 6.5, 'gold', { outline: false, rough: 0.2 });
    s.blob(16, 10, 4, 4, 'wood', { rough: 0.8 });
  },
  daisy(s: Sprite) {
    const flower = (x: number, y: number, size: number) => {
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2 + 0.2;
        const reach = 4 * size;
        s.blob(
          x + Math.cos(angle) * reach,
          y + Math.sin(angle) * reach,
          2 * size,
          2 * size,
          'white',
        );
      }
      s.blob(x, y, 3.6 * size, 3.6 * size, 'white', FLAT_INNER);
      s.blob(x, y, 2 * size, 2 * size, 'gold', FLAT_INNER);
    };
    s.line([12, 14], [14, 29], 1, 'leaf', 2);
    s.line([23, 19], [17, 29], 1, 'leaf', 2);
    s.blob(9, 26, 5, 2.2, 'leaf', turned(0.4));
    s.blob(22, 27, 4, 2, 'leaf', turned(-0.4));
    flower(12, 9, 1.15);
    flower(24, 17, 0.8);
  },
  tulip(s: Sprite) {
    const flower = (x: number, y: number) => {
      s.blob(x - 2, y, 2.3, 4, 'rose');
      s.blob(x + 2, y, 2.3, 4, 'rose');
      s.blob(x, y + 0.5, 2.2, 4.5, 'rose');
    };
    s.line([16, 12], [16, 29], 1, 'leaf', 2);
    s.line([8, 18], [13, 29], 1, 'leaf', 2);
    s.line([24, 17], [19, 29], 1, 'leaf', 2);
    s.blob(11, 25, 2, 5, 'leaf', turned(-0.4));
    s.blob(21, 25, 2, 5, 'leaf', turned(0.4));
    flower(8, 14);
    flower(24, 13);
    flower(16, 8);
  },
  lavender(s: Sprite) {
    for (const [x, y, foot] of [
      [7, 11, 13],
      [25, 10, 19],
      [12, 6, 15],
      [20, 5, 17],
    ] as const) {
      s.line([x, y + 8], [foot, 29], 1, 'leaf', 2);
      for (let i = 0; i < 5; i++) {
        const width = i === 0 ? 1.5 : 2.3;
        s.blob(x + (i % 2 ? 0.8 : -0.6), y + i * 2.2, width, 1.7, 'violet', { rough: 0.2 });
      }
    }
    s.blob(11, 27, 4, 1.8, 'leaf', turned(0.5));
    s.blob(21, 27, 4, 1.8, 'leaf', turned(-0.5));
  },
  cactus(s: Sprite) {
    s.blob(8, 14, 2.6, 4, 'deep', FLAT);
    s.line([7, 18], [13, 19], 3, 'deep');
    s.blob(25, 11, 2.4, 3.6, 'deep', FLAT);
    s.line([19, 16], [24, 14], 3, 'deep');
    s.blob(16, 14, 5, 10, 'deep', FLAT);
    const spines = [
      [14, 8],
      [18, 10],
      [15, 13],
      [18, 16],
      [13, 17],
      [16, 19],
      [8, 13],
      [25, 10],
    ];
    s.dots(spines as [number, number][], 'white', 0);
    s.blob(16, 3.5, 2.4, 1.8, 'rose');
    const pot: [number, number, string][] = [];
    for (let y = 22; y < 30; y++) {
      const inset = (y - 22) >> 2;
      for (let x = 9 + inset; x < 24 - inset; x++) {
        const tone = y < 24 ? 0 : x < 15 ? 1 : x < 19 ? 2 : 3;
        pot.push([x, y, RAMPS.pot[tone]]);
      }
    }
    s.part(pot);
  },
  fern(s: Sprite) {
    const tips = [
      [5, 21],
      [27, 21],
      [7, 13],
      [25, 13],
      [11, 8],
      [21, 8],
      [16, 7],
    ] as const;
    for (const [x, y] of tips) {
      const turn = Math.atan2(24 - y, 16 - x);
      const length = Math.hypot(x - 16, y - 24) / 2;
      s.blob((x + 16) / 2, (y + 24) / 2, length, 2.2, 'leaf', turned(turn, 0.7));
    }
    s.blob(16, 26, 4, 2.6, 'deep');
  },
  wheat(s: Sprite) {
    for (const [x, y, foot] of [
      [7, 9, 13],
      [25, 9, 19],
      [16, 4, 16],
    ] as const) {
      s.line([x, y + 8], [foot, 29], 1, 'gold', 2);
      for (let i = 0; i < 4; i++) {
        s.blob(x - 1.5, y + 2 + i * 2.6, 1.7, 1.9, 'gold', FLAT);
        s.blob(x + 2, y + 2 + i * 2.6, 1.7, 1.9, 'gold', FLAT);
      }
      s.blob(x, y, 1.3, 2, 'gold', FLAT);
    }
    s.blob(11, 27, 4, 1.6, 'leaf', turned(0.5));
    s.blob(21, 27, 4, 1.6, 'leaf', turned(-0.5));
  },
  berry(s: Sprite) {
    s.line([15, 24], [15, 29], 3, 'wood');
    s.blob(8, 19, 6, 6, 'deep');
    s.blob(24, 19, 6, 6, 'deep');
    s.blob(16, 14, 9, 8.5, 'deep');
    s.blob(16, 20, 8, 5, 'deep', INNER);
    const berries = [
      [12, 11],
      [19, 9],
      [16, 16],
      [22, 16],
      [8, 18],
      [25, 21],
      [12, 21],
    ] as const;
    for (const [x, y] of berries) s.blob(x, y, 1.9, 1.9, 'blue', FLAT);
  },
  mushroom(s: Sprite) {
    s.blob(24, 25, 2, 4, 'white', FLAT);
    s.blob(24, 20, 4.5, 3, 'red');
    s.dots(
      [
        [23, 19],
        [26, 20],
      ],
      'white',
      0,
    );
    s.blob(14, 22, 3.6, 7, 'white', FLAT);
    const cap: [number, number, string][] = [];
    for (let y = 4; y < 17; y++) {
      for (let x = 0; x < 28; x++) {
        const u = (x - 14) / 11;
        const v = (y - 16) / 12;
        if (u * u + v * v > 1) continue;
        const shade = u * 0.6 + v;
        cap.push([x, y, RAMPS.red[shade < -0.75 ? 0 : shade < -0.1 ? 1 : shade < 0.3 ? 2 : 3]]);
      }
    }
    s.part(cap);
    const spots = [
      [10, 9, 1.9, 1.6],
      [17, 7, 1.4, 1.2],
      [19, 13, 2, 1.6],
      [7, 14, 1.4, 1.2],
      [13, 14, 1.2, 1],
    ] as const;
    for (const [x, y, rx, ry] of spots) s.blob(x, y, rx, ry, 'white', FLAT_INNER);
  },
  ginkgo(s: Sprite) {
    s.line([15, 16], [14, 29], 3, 'wood');
    s.line([17, 20], [22, 14], 2, 'wood');
    s.blob(8, 14, 5.5, 4.5, 'gold');
    s.blob(24, 13, 5.5, 4.5, 'gold');
    s.blob(16, 8, 8, 6, 'gold');
    s.blob(15, 13, 6, 3, 'gold', INNER);
    s.dots(
      [
        [5, 27],
        [6, 27],
        [24, 28],
        [25, 28],
        [21, 26],
      ],
      'gold',
    );
  },
};

export type PlantName = keyof typeof DRAWINGS;
export const PLANT_NAMES = Object.keys(DRAWINGS) as PlantName[];

/** The sky of a course card by day; the night has the same tint pulled towards dark blue. */
const SKIES: Record<PlantName, readonly [day: string, night: string]> = {
  apple: ['#f6ddd3', '#383842'],
  pine: ['#d3e6ec', '#253f4f'],
  sunflower: ['#fbeab4', '#39403c'],
  daisy: ['#dce9f4', '#283e53'],
  tulip: ['#f7dbe2', '#393748'],
  lavender: ['#e6dff4', '#303953'],
  cactus: ['#f8e2c3', '#393c3d'],
  fern: ['#d9eccb', '#294343'],
  wheat: ['#f6e7bf', '#383e3b'],
  berry: ['#dbe1f5', '#2a3b54'],
  mushroom: ['#f5ddd0', '#38373f'],
  ginkgo: ['#f9efbe', '#373f3a'],
};
const CARD = {
  day: { ground: rgb('#8cc078'), edge: rgb('#5c9455'), ink: rgb('#24413f') },
  night: { ground: rgb('#2c5f45'), edge: rgb('#4b8561'), ink: rgb('#0f1c1a') },
};

const drawn = new Map<PlantName, readonly (string | null)[]>();
function cellsOf(name: PlantName): readonly (string | null)[] {
  const known = drawn.get(name);
  if (known) return known;
  const sprite = new Sprite();
  DRAWINGS[name](sprite);
  drawn.set(name, sprite.cells);
  return sprite.cells;
}

function drawOn(art: Raster, name: PlantName, left: number, top: number, ink: Rgb) {
  cellsOf(name).forEach((color, i) => {
    if (color === null) return;
    const y = top + Math.floor(i / PLANT_SIZE);
    art.put(left + (i % PLANT_SIZE), y, color === INK ? ink : rgb(color));
  });
}

/** The plant alone. The outline follows the theme: the light one would glow at night. */
export function drawPlant(name: PlantName, dark: boolean): Picture {
  const art = new Raster(PLANT_SIZE, PLANT_SIZE);
  drawOn(art, name, 0, 0, CARD[dark ? 'night' : 'day'].ink);
  return art;
}

/** A small window into the garden: the plant on its own hill under its own sky. */
export function drawCard(name: PlantName, width: number, height: number, dark: boolean): Picture {
  const art = new Raster(width, height);
  const { ground, edge, ink } = CARD[dark ? 'night' : 'day'];
  const sky = rgb(SKIES[name][dark ? 1 : 0]);
  const middle = width / 2;
  const base = height < 40 ? 4 : 8;
  const hill = (x: number) =>
    Math.round(height - base - 3 * Math.cos((x - middle) / (width * 0.3)));
  for (let x = 0; x < width; x++) {
    art.column(x, 0, hill(x), sky);
    art.put(x, hill(x), edge);
    art.column(x, hill(x) + 1, height, ground);
    // Grass, but not in front of the trunk.
    if (Math.abs(x - middle) <= 9 || x < 3 || x > width - 4) continue;
    if ((x * 7 + PLANT_NAMES.indexOf(name) * 5) % 11 === 0) {
      art.put(x, hill(x) - 1, edge);
      art.put(x + 2, hill(x + 2) - 1, edge);
      art.put(x + 2, hill(x + 2) - 2, edge);
    }
  }
  drawOn(art, name, Math.round(middle - PLANT_SIZE / 2), hill(middle) - 28, ink);
  return art;
}

/** The first choice for a course: the same id always gives the same plant (FNV-1a). */
export function plantForCourse(courseId: string): PlantName {
  let hash = 0x811c9dc5;
  for (const char of courseId) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  }
  return PLANT_NAMES[((hash ^ (hash >>> 16)) >>> 0) % PLANT_NAMES.length]!;
}

/**
 * Plants of a list of courses. A course whose plant is taken by an earlier one gets the next free
 * plant, so the first twelve are all different and a new course changes nobody else's.
 */
export function plantsForCourses(courseIds: readonly string[]): ReadonlyMap<string, PlantName> {
  const plants = new Map<string, PlantName>();
  const used = new Set<PlantName>();
  for (const id of courseIds) {
    if (used.size === PLANT_NAMES.length) used.clear();
    let at = PLANT_NAMES.indexOf(plantForCourse(id));
    while (used.has(PLANT_NAMES[at]!)) at = (at + 1) % PLANT_NAMES.length;
    used.add(PLANT_NAMES[at]!);
    plants.set(id, PLANT_NAMES[at]!);
  }
  return plants;
}
