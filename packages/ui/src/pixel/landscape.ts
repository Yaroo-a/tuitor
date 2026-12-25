// The meadow and the strip of ground: own drawings, built once from a seed. One unit is one art
// pixel; every coordinate is an integer.

/** Small LCG: the same seed always draws the same meadow. */
function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

export interface Landscape {
  width: number;
  height: number;
  /** Bottom layer first. */
  layers: readonly { kind: string; d: string }[];
}

function ridge(width: number, bottom: number, step: number, top: (x: number) => number): string {
  let d = `M0 ${bottom}`;
  for (let x = 0; x < width; x += step) d += `V${Math.round(top(x))}H${x + step}`;
  return `${d}V${bottom}Z`;
}

/** Ragged lower edge of the soil between `top` and the rows below it. */
function soilEdge(width: number, top: number, next: () => number): string {
  let d = '';
  for (let x = 0; x < width;) {
    const step = 3 + Math.floor(next() * 9);
    d += `V${top + Math.floor(next() * 4)}H${(x += step)}`;
  }
  return d;
}

const TUFTS = [
  (x: number, y: number) => `M${x} ${y - 2}h1v2h-1zM${x + 2} ${y - 1}h1v1h-1z`,
  (x: number, y: number) =>
    `M${x} ${y - 1}h1v1h-1zM${x + 1} ${y - 3}h1v3h-1zM${x + 2} ${y - 2}h1v2h-1z`,
  (x: number, y: number) => `M${x} ${y + 2}h3v1h-3z`,
];

export interface MeadowOptions {
  width: number;
  height: number;
  seed: number;
  /** Height of the hills, 1 for the pet's column. */
  relief?: number;
}

/** Sky details, two rows of hills, bushes, grass and soil. */
export function meadow({ width, height, seed, relief = 1 }: MeadowOptions): Landscape {
  const next = random(seed);
  const grass = height - 14;
  const far = ridge(
    width,
    grass + 2,
    3,
    (x) => grass - relief * (24 + 9 * Math.sin(x / 41 + seed) + 5 * Math.sin(x / 17)),
  );
  const near = ridge(
    width,
    grass + 2,
    2,
    (x) => grass - relief * (8 + 7 * Math.sin(x / 53 + 2 + seed) + 3 * Math.sin(x / 13 + 1)),
  );
  let tufts = '';
  for (let x = 3; x < width; x += 5 + Math.floor(next() * 13)) {
    tufts += TUFTS[Math.floor(next() * TUFTS.length)]!(x, grass);
  }
  const soil = `M0 ${height - 5}${soilEdge(width, height - 5, next)}V${height - 6}H0Z`;
  let stars = '';
  for (let i = 0; i < width / 14; i++) {
    const x = Math.floor(next() * width);
    stars += `M${x} ${Math.floor(next() * (grass - 34 * relief))}h1v1h-1z`;
  }
  let clouds = '';
  for (let i = 0; i < width / 130; i++) {
    const x = 20 + Math.floor(i * 130 + next() * 50);
    const y = 6 + Math.floor(next() * 12 * relief);
    clouds += `M${x} ${y + 3}h26v2h-26zM${x + 4} ${y + 1}h15v2h-15zM${x + 8} ${y}h7v1h-7z`;
  }
  let bushes = '';
  for (let i = 0; i < width / 70; i++) {
    const x = Math.floor(i * 70 + next() * 40);
    const size = 5 + Math.floor(next() * 5);
    bushes += `M${x} ${grass}v${2 - size}h2v-2h${size}v1h3v${size - 1}z`;
  }
  return {
    width,
    height,
    layers: [
      { kind: 'star', d: stars },
      { kind: 'cloud', d: clouds },
      { kind: 'far', d: far },
      { kind: 'near', d: near },
      { kind: 'bush', d: bushes },
      { kind: 'soil', d: soil },
      { kind: 'ground', d: `M0 ${grass}H${width}V${height - 6}H0Z` },
      { kind: 'edge', d: `M0 ${grass}H${width}v1H0Z${tufts}` },
    ],
  };
}

export const SOIL_HEIGHT = 11;

/** The strip of ground a course plant stands on; strips next to each other join. */
export function soilStrip(width: number, seed: number): Landscape {
  const next = random(seed);
  let tufts = '';
  for (let x = 4; x < width; x += 7 + Math.floor(next() * 19)) {
    tufts += `M${x} 1h1v2h-1zM${x + 2} 0h1v3h-1z`;
  }
  return {
    width,
    height: SOIL_HEIGHT,
    layers: [
      { kind: 'soil', d: `M0 7${soilEdge(width, 7, next)}V6H0Z` },
      { kind: 'ground', d: `M0 3H${width}V7H0Z` },
      { kind: 'edge', d: `M0 3H${width}v1H0Z${tufts}` },
    ],
  };
}
