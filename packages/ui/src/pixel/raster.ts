// Pixel pictures as plain data: no canvas here, so the drawing can be tested and repeated exactly.

export type Rgb = readonly [number, number, number];

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** RGBA, row by row. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
}

export const rgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

export const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];

/** Small LCG: the same seed always gives the same picture. */
export function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/** A transparent picture to draw on; pixels outside of it are ignored. */
export class Raster implements Picture {
  readonly data: Uint8ClampedArray<ArrayBuffer>;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }

  has(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  put(px: number, py: number, color: Rgb): void {
    const x = Math.trunc(px);
    const y = Math.trunc(py);
    if (!this.has(x, y)) return;
    const at = (y * this.width + x) * 4;
    this.data[at] = color[0];
    this.data[at + 1] = color[1];
    this.data[at + 2] = color[2];
    this.data[at + 3] = 255;
  }

  get(x: number, y: number): Rgb {
    const at = (y * this.width + x) * 4;
    return [this.data[at]!, this.data[at + 1]!, this.data[at + 2]!];
  }

  /** One column from `top` down to `bottom` (not included). */
  column(x: number, top: number, bottom: number, color: Rgb): void {
    for (let y = Math.max(0, top); y < bottom; y++) this.put(x, y, color);
  }

  /** Every pixel within `radius` of the centre. */
  disc(cx: number, cy: number, radius: number, color: (dx: number, dy: number) => Rgb | null) {
    const reach = Math.ceil(radius);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        if (Math.hypot(dx, dy) > radius) continue;
        const value = color(dx, dy);
        if (value) this.put(cx + dx, cy + dy, value);
      }
    }
  }
}
