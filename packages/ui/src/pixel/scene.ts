// The landscape under the whole window: own drawing, built from a seed. One unit is one art
// pixel. The ground melts into the page background, so the picture has no lower edge.
import { scenePalette, type Mood, type Place, type ScenePalette } from './palettes';
import { mixRgb, random, Raster, rgb, type Picture, type Rgb } from './raster';

export interface SceneOptions {
  width: number;
  /** Rows of sky and hills: the grass starts at this row. */
  horizon: number;
  /** Rows the ground needs to melt into the page. */
  fade: number;
  place: Place;
  mood: Mood;
  seed: number;
  /** Centre of the sun or the moon, as parts of the width and of the horizon. */
  light: readonly [number, number];
  /** Columns under text: no stars, trees or flowers there. */
  clear?: readonly [number, number];
}

/** Rows of a scene: grass is scattered lower than the ground has melted. */
export const sceneHeight = ({ horizon, fade }: Pick<SceneOptions, 'horizon' | 'fade'>) =>
  horizon + Math.ceil(fade * 1.5) + 8;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/** The colour of a gradient at `t`, of its two nearest stops by an ordered pattern. */
function dither(stops: readonly Rgb[], t: number, x: number, y: number): Rgb {
  const at = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
  const index = Math.floor(at);
  return stops[index + (at - index > BAYER[(y & 3) * 4 + (x & 3)]! ? 1 : 0)]!;
}

/** The stops with the middle of every two between them. */
const between = (stops: readonly Rgb[]): Rgb[] =>
  stops.flatMap((stop, i) => (i > 0 ? [mixRgb(stops[i - 1]!, stop, 0.5), stop] : [stop]));

/** Of the sun and the moon, in art pixels. */
export const lightRadius = (horizon: number) => Math.max(8, Math.min(17, Math.round(horizon / 9)));

function drawSky(art: Raster, palette: ScenePalette, horizon: number) {
  const sky = between(between(palette.sky));
  for (let y = 0; y < horizon; y++) {
    for (let x = 0; x < art.width; x++) art.put(x, y, dither(sky, y / horizon, x, y));
  }
}

const STARS = { bright: rgb('#f4efcf'), plain: rgb('#8fa6bc'), dim: rgb('#566e8c') };
const STAR_RAY = rgb('#7c93ac');

type Zone = (x: number) => boolean;

function drawStars(art: Raster, horizon: number, next: () => number, taken: Zone) {
  for (let i = 0; i < (art.width * horizon) / 420; i++) {
    const x = next() * art.width;
    const y = next() * next() * horizon * 0.85;
    const size = next();
    if (taken(x)) continue;
    art.put(x, y, size > 0.7 ? STARS.bright : size > 0.35 ? STARS.plain : STARS.dim);
    if (size <= 0.95) continue;
    art.put(x + 1, y, STAR_RAY);
    art.put(x - 1, y, STAR_RAY);
    art.put(x, y + 1, STAR_RAY);
    art.put(x, y - 1, STAR_RAY);
  }
}

/** Craters of the moon: place and size as parts of its radius. */
const CRATERS = [
  [-0.35, -0.2, 0.22],
  [0.3, 0.3, 0.28],
  [0.35, -0.4, 0.14],
  [-0.25, 0.5, 0.15],
] as const;

function drawLight(art: Raster, palette: ScenePalette, options: SceneOptions) {
  const { horizon, mood, light } = options;
  const cx = Math.round(art.width * light[0]);
  const cy = Math.round(horizon * light[1]);
  const radius = lightRadius(horizon);
  const inSky = (dx: number, dy: number) => cy + dy < horizon && art.has(cx + dx, cy + dy);
  art.disc(cx, cy, radius * 2.8, (dx, dy) => {
    const far = Math.hypot(dx, dy) / radius;
    if (far <= 1 || !inSky(dx, dy)) return null;
    const strength = far < 1.45 ? 0.62 : far < 2.05 ? 0.34 : 0.14;
    return mixRgb(art.get(cx + dx, cy + dy), palette.halo, strength);
  });
  art.disc(cx, cy, radius + 0.2, (dx, dy) => {
    if (!inSky(dx, dy)) return null;
    if (Math.hypot(dx + radius * 0.28, dy + radius * 0.28) < radius * 0.62) {
      return palette.lightHigh;
    }
    return Math.hypot(dx + radius * 0.2, dy + radius * 0.2) > radius * 1.02
      ? palette.lightLow
      : palette.light;
  });
  if (mood !== 'night') return;
  for (const [x, y, size] of CRATERS) {
    art.disc(cx, cy, radius, (dx, dy) =>
      inSky(dx, dy) && Math.hypot(dx - x * radius, dy - y * radius) < size * radius
        ? palette.lightLow
        : null,
    );
  }
}

type Top = (x: number) => number;

/** Fills everything from the line down to the horizon. */
function fill(art: Raster, horizon: number, color: Rgb, top: Top): Top {
  for (let x = 0; x < art.width; x++) art.column(x, top(x), horizon, color);
  return top;
}

/** Hills, woods and water of the place. Returns the line the trees stand on. */
function drawHills(art: Raster, palette: ScenePalette, options: SceneOptions, next: () => number) {
  const { horizon, place, seed } = options;
  /** Low scenes have lower hills. */
  const scale = Math.min(1, horizon / 130);
  const ridge =
    (base: number, a1: number, l1: number, a2: number, l2: number, phase: number): Top =>
    (x) =>
      Math.round(
        horizon -
          base * scale -
          a1 * scale * Math.sin(x / l1 + phase) -
          a2 * scale * Math.sin(x / l2 + phase * 2),
      );
  /** Tops of a wood. */
  const comb =
    (base: number, wave: number, length: number, tip: number, step: number): Top =>
    (x) => {
      const at = x + seed * 3;
      const slope = Math.abs((at % step) - step / 2) / (step / 2);
      const size = 0.6 + 0.4 * Math.sin(Math.floor(at / step) * 2.4);
      const ground = base + wave * Math.sin(x / length + seed);
      return Math.round(horizon - ground * scale - tip * scale * (1 - slope) * size);
    };

  switch (place) {
    case 'mountains': {
      const peaks: [number, number, number][] = [];
      for (let i = 0; i < art.width / 95 + 1; i++) {
        peaks.push([(i + next() * 0.5) * 95, 58 + next() * 30, 0.75 + next() * 0.35]);
      }
      for (let x = 0; x < art.width; x++) {
        const rough = (((x * 7) % 5) - 2) * 0.5;
        const height = Math.max(34, ...peaks.map(([c, h, s]) => h - Math.abs(x - c) * s + rough));
        const snowline = horizon - scale * 62 + (((x * 5) % 7) - 3);
        const top = Math.round(horizon - scale * height);
        art.column(x, top, horizon, palette.far);
        art.column(x, top, Math.min(horizon, Math.ceil(snowline)), palette.snow ?? palette.far);
      }
      return fill(art, horizon, palette.middle, ridge(27, 9, 61, 4, 23, seed + 2));
    }
    case 'forest':
      fill(art, horizon, palette.far, ridge(50, 10, 78, 4, 29, seed));
      fill(art, horizon, palette.far, comb(50, 9, 70, 13, 9));
      return fill(art, horizon, palette.middle, comb(29, 7, 55, 17, 13));
    case 'coast': {
      fill(art, horizon, palette.far, ridge(26, 16, 90, 5, 33, seed));
      const sea = Math.round(horizon - 25 * scale);
      fill(art, horizon, palette.sea ?? palette.far, () => sea);
      for (let i = 0; i < art.width / 5; i++) {
        const x = Math.floor(next() * art.width);
        const y = horizon - 24 * scale + next() * next() * 18 * scale;
        const length = 3 + next() * 9;
        for (let k = 0; k < length; k++) art.put(x + k, y, palette.seaHigh ?? palette.far);
      }
      return null;
    }
    case 'meadow':
      fill(art, horizon, palette.far, ridge(46, 15, 78, 6, 29, seed));
      return fill(art, horizon, palette.middle, ridge(27, 11, 61, 4, 23, seed + 2));
  }
}

function drawRoundTree(art: Raster, palette: ScenePalette, x: number, y: number, size: number) {
  art.disc(x, y - size - 1, size + 0.45, (dx, dy) =>
    dx + dy > size * 0.3 ? palette.treeShade : palette.tree,
  );
  art.put(x, y, palette.trunk);
  art.put(x, y - 1, palette.trunk);
}

function drawPine(art: Raster, palette: ScenePalette, x: number, y: number, size: number) {
  for (let row = 0; row < size * 3; row++) {
    const half = Math.floor(((row % size) + Math.floor(row / size) * 1.2) * 0.62);
    for (let dx = -half; dx <= half; dx++) {
      art.put(x + dx, y - size * 3 + row, dx > 0 ? palette.treeShade : palette.tree);
    }
  }
  art.put(x, y, palette.trunk);
}

/** Columns per group of trees. */
const WOODS: Record<Exclude<Place, 'coast'>, number> = { meadow: 60, mountains: 60, forest: 26 };

function drawTrees(
  art: Raster,
  palette: ScenePalette,
  { horizon, place }: SceneOptions,
  line: Top,
  next: () => number,
  taken: Zone,
) {
  if (place === 'coast') return;
  const scale = Math.min(1, horizon / 130);
  for (let i = 0; i < art.width / WOODS[place]; i++) {
    const start = next() * art.width;
    for (let k = 0; k < 1 + next() * 4; k++) {
      const x = Math.floor(start + k * (5 + next() * 4));
      const round = place === 'meadow' && i % 3 !== 0;
      const size = Math.max(2, Math.round((i % 3 ? 3 : 3.5) * scale + next()));
      if (taken(x)) continue;
      (round ? drawRoundTree : drawPine)(art, palette, x, line(x) + 1, size);
    }
  }
}

type Dots = readonly (readonly [number, number])[];
const TUFTS: Record<'low' | 'high' | 'flat', Dots> = {
  low: [
    [0, 0],
    [0, -1],
    [2, 0],
    [1, 1],
  ],
  high: [
    [0, -1],
    [1, -2],
    [1, -1],
    [1, 0],
    [2, -1],
    [0, 0],
    [2, 0],
  ],
  flat: [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
};

function drawTuft(art: Raster, x: number, y: number, kind: number, color: Rgb) {
  const dots = kind < 0.4 ? TUFTS.low : kind < 0.8 ? TUFTS.high : TUFTS.flat;
  for (const [dx, dy] of dots) art.put(x + dx, y + dy, color);
}

const FLOWERS = {
  day: ['#fffdf0', '#f2c84b', '#e58e8a', '#a493d6'].map(rgb),
  night: ['#8fa6bc', '#c9c48f', '#9c86b0'].map(rgb),
  coastDay: ['#fffdf0', '#e9a08c'].map(rgb),
  coastNight: ['#8e8c78'].map(rgb),
};
const YELLOW = FLOWERS.day[1]!;
const HEART = rgb('#e0b24a');
const DARK_HEART = rgb('#a8741b');

function drawGround(
  art: Raster,
  palette: ScenePalette,
  { horizon, fade, place, mood }: SceneOptions,
  next: () => number,
  taken: Zone,
) {
  const { ground, edge, field } = palette;
  const melt = [
    ground,
    ...[0, 0.14, 0.28, 0.42, 0.55, 0.66, 0.76, 0.85, 0.93, 1].map((t) => mixRgb(ground, field, t)),
  ];
  for (let y = horizon; y < art.height; y++) {
    for (let x = 0; x < art.width; x++) art.put(x, y, dither(melt, (y - horizon) / fade, x, y));
  }
  for (let x = 0; x < art.width; x++) art.put(x, horizon, edge);
  /** Grass melts away with the ground. */
  const grass = (y: number) =>
    mixRgb(edge, field, Math.min(0.86, Math.min(1, (y - horizon) / fade) * 0.95));
  for (let x = 2; x < art.width; x += 4 + Math.floor(next() * 12)) {
    drawTuft(art, x, horizon, next(), edge);
  }
  for (let i = 0; i < (art.width * fade) / 480; i++) {
    const x = Math.floor(next() * art.width);
    const y = Math.floor(horizon + 4 + next() * next() * fade * 1.5);
    drawTuft(art, x, y, next(), grass(y));
  }
  const flowers =
    place === 'coast'
      ? FLOWERS[mood === 'night' ? 'coastNight' : 'coastDay']
      : FLOWERS[mood === 'night' ? 'night' : 'day'];
  for (let i = 0; i < art.width / 17; i++) {
    const x = Math.floor(next() * art.width);
    const y = Math.floor(horizon + 4 + next() * fade * 0.5);
    const color = flowers[Math.floor(next() * flowers.length)] ?? flowers[0]!;
    if (taken(x)) continue;
    for (const [dx, dy] of [
      [0, -1],
      [-1, 0],
      [1, 0],
      [0, 1],
    ] as const) {
      art.put(x + dx, y + dy, color);
    }
    art.put(x, y, color === YELLOW ? DARK_HEART : HEART);
    art.put(x, y + 2, edge);
  }
}

/** Everything that stands still. The clouds are a layer of their own. */
export function drawScene(options: SceneOptions): Picture {
  const { width, horizon, place, mood, seed, clear = [0, 0] } = options;
  const art = new Raster(width, sceneHeight(options));
  const palette = scenePalette(place, mood);
  const next = random(seed);
  const taken: Zone = (x) => x > clear[0] * width && x < clear[1] * width;
  drawSky(art, palette, horizon);
  if (mood === 'night') drawStars(art, horizon, next, taken);
  drawLight(art, palette, options);
  const line = drawHills(art, palette, options, next);
  if (line) drawTrees(art, palette, options, line, next, taken);
  const scale = Math.min(1, horizon / 130);
  const [base, wave] = place === 'coast' ? [6, 4] : [10, 6];
  fill(art, horizon, palette.near, (x) =>
    Math.round(
      horizon -
        base * scale -
        wave * scale * Math.sin(x / 47 + seed + 4) -
        2 * scale * Math.sin(x / 17 + (seed + 4) * 2),
    ),
  );
  drawGround(art, palette, options, next, taken);
  return art;
}

/** Balls a cloud is made of: place and radius. */
const PUFFS = [
  [0, 0, 5],
  [7, -3, 6],
  [14, -1, 5],
  [20, 1, 3.5],
] as const;

export const cloudRows = (horizon: number) => Math.ceil(horizon * 0.43) + 4;

/**
 * The clouds, on a transparent strip twice as wide as the window: its halves are the same, so it
 * can be moved by one width without a seam.
 */
export function drawClouds(
  options: Pick<SceneOptions, 'width' | 'horizon' | 'place' | 'mood' | 'seed' | 'light' | 'clear'>,
): Picture {
  const { width, horizon, place, mood, seed, light, clear = [0, 0] } = options;
  const art = new Raster(width * 2, cloudRows(horizon));
  const palette = scenePalette(place, mood);
  const next = random(seed + 100);
  const count = Math.max(2, Math.round(width / 190));
  const sun = Math.round(width * light[0]);
  for (let i = 0; i < count; i++) {
    const x = Math.floor(((i + 0.15 + next() * 0.5) * width) / count);
    const y = Math.floor(horizon * (0.13 + next() * 0.3));
    const size = 0.8 + next() * 0.5;
    const nearSun = Math.abs(x + 10 - sun) <= lightRadius(horizon) + 26;
    if (nearSun || (x + 26 > clear[0] * width && x - 6 < clear[1] * width)) continue;
    for (const [px, py, radius] of PUFFS) {
      art.disc(0, 0, radius * size, (dx, dy) => {
        const row = Math.trunc(y + py * size + dy);
        if (row > y + 3) return null;
        const color = row > y + 1 ? palette.cloudLow : palette.cloud;
        const column = (((Math.trunc(x + px * size + dx) % width) + width) % width) | 0;
        art.put(column, row, color);
        art.put(column + width, row, color);
        return null;
      });
    }
  }
  return art;
}
