// SVG string → PNG via <img> + Canvas2D. Renderer only (needs DOM).

export interface RasterResult {
  base64: string;
  width: number;
  height: number;
  /** Time to decode the SVG image (includes font decoding for foreignObject). */
  decodeMs: number;
  totalMs: number;
  pngBytes: number;
}

/**
 * How the SVG reaches the <img>. Measured in SPIKE-04 (Electron 45 / Chromium 156): with a
 * `blob:` URL an SVG containing <foreignObject> TAINTS the canvas (toBlob throws); with a
 * `data:` URL it does not. Pure-SVG content (MathJax) works with both.
 */
export type SvgSource = 'blob' | 'data';

export async function svgToPng(
  svg: string,
  width: number,
  height: number,
  scale: number,
  via: SvgSource = 'data',
): Promise<RasterResult> {
  const t0 = performance.now();
  const url =
    via === 'blob'
      ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  try {
    const img = new Image(width, height);
    img.src = url;
    await img.decode();
    const decodeMs = performance.now() - t0;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    // toBlob throws/returns null on a tainted canvas: that is exactly what we want to detect.
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob returned null'))), 'image/png'),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {
      base64: btoa(bin),
      width: canvas.width,
      height: canvas.height,
      decodeMs,
      totalMs: performance.now() - t0,
      pngBytes: bytes.length,
    };
  } finally {
    if (via === 'blob') URL.revokeObjectURL(url);
  }
}

/** Decodes a PNG back to pixels (for self-test analysis). */
export async function pngPixels(base64: string): Promise<ImageData> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

/** Share of pixels in a region (in image px) that differ from white by more than `tol`. */
export function inkRatio(img: ImageData, x: number, y: number, w: number, h: number, tol = 60): number {
  let ink = 0;
  let total = 0;
  const x1 = Math.min(img.width, Math.round(x + w));
  const y1 = Math.min(img.height, Math.round(y + h));
  for (let yy = Math.max(0, Math.round(y)); yy < y1; yy++) {
    for (let xx = Math.max(0, Math.round(x)); xx < x1; xx++) {
      const i = (yy * img.width + xx) * 4;
      const d = 765 - (img.data[i]! + img.data[i + 1]! + img.data[i + 2]!);
      if (d > tol) ink++;
      total++;
    }
  }
  return total ? ink / total : 0;
}

/** Share of pixels that differ between two same-size images. */
export function diffRatio(a: ImageData, b: ImageData): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let diff = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d =
      Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 1]! - b.data[i + 1]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!);
    if (d > 30) diff++;
  }
  return diff / (a.width * a.height);
}
