import { z } from 'zod';
import { DataSourceError } from '../errors.js';
import { assertAllowedUrl, getJson, httpGet, parseJson, type HttpDeps } from '../http.js';
import { freeLicense } from './license.js';
import { plainText } from './text.js';

export const MAX_IMAGE_BYTES = 5_000_000;
const MAX_SIDE = 4096;
const MIN_SIDE = 100;
const THUMB_WIDTH = 1280;
const IMAGE_HOSTS = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org']);

const RASTER = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** SVG is allowed only as the PNG preview rendered by Commons; its source is never served. */
const SVG = 'image/svg+xml';

export interface FreeImage {
  title: string;
  /** Raster file (PNG, JPEG or WebP) on a Wikimedia server. */
  url: string;
  width: number;
  height: number;
  author: string | null;
  license: { name: string; url: string | null };
  /** The file's page on Commons. */
  sourceUrl: string;
  /** Ready to show under the image; it must always be shown. */
  attribution: string;
}

export interface ImageData {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Uint8Array;
}

const Field = z.looseObject({ value: z.union([z.string(), z.number()]) }).optional();
const Info = z.looseObject({
  url: z.string(),
  thumburl: z.string().optional(),
  descriptionurl: z.string(),
  mime: z.string(),
  width: z.number(),
  height: z.number(),
  thumbwidth: z.number().optional(),
  thumbheight: z.number().optional(),
  extmetadata: z
    .looseObject({
      License: Field,
      LicenseShortName: Field,
      Artist: Field,
      Attribution: Field,
      NonFree: Field,
    })
    .optional(),
});
const Page = z.looseObject({
  title: z.string(),
  index: z.number().optional(),
  imageinfo: z.array(z.unknown()).optional(),
});
const Payload = z.looseObject({
  batchcomplete: z.unknown().optional(),
  error: z.looseObject({ code: z.string() }).optional(),
  query: z.looseObject({ pages: z.array(Page) }).optional(),
});

const BUSY = /busy|maxlag|ratelimited|timeout/i;

function isBusy(body: Uint8Array): boolean {
  if (body.byteLength > 5_000) return false;
  try {
    const parsed = Payload.safeParse(parseJson(body));
    return parsed.success && BUSY.test(parsed.data.error?.code ?? '');
  } catch {
    return false;
  }
}

/** Parses a Wikimedia address and drops tracking parameters; `undefined` if it is not allowed. */
function imageUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    assertAllowedUrl(url);
    if (!IMAGE_HOSTS.has(url.hostname) || !url.pathname.startsWith('/wikipedia/commons/')) {
      return undefined;
    }
    url.search = '';
    url.hash = '';
    return url;
  } catch {
    return undefined;
  }
}

/** `undefined` for every file that must not be used. */
export function toFreeImage(title: string, rawInfo: unknown): FreeImage | undefined {
  const parsed = Info.safeParse(rawInfo);
  if (!parsed.success) return undefined;
  const info = parsed.data;
  const meta = info.extmetadata;
  if (!meta || (info.mime !== SVG && !RASTER.has(info.mime))) return undefined;
  if (meta.NonFree && !/^(false|0|)$/i.test(String(meta.NonFree.value))) return undefined;

  const license = freeLicense(
    meta.License && String(meta.License.value),
    String(meta.LicenseShortName?.value ?? ''),
  );
  if (!license) return undefined;

  const author = plainText(String(meta.Attribution?.value || meta.Artist?.value || '')) || null;
  if (license.requiresAuthor && !author) return undefined;

  const url = imageUrl(info.thumburl ?? info.url);
  if (!url) return undefined;
  // Small files are not scaled up: the address is the original, whatever `thumbwidth` says.
  const scaled = url.pathname.includes('/thumb/');
  if (info.mime === SVG && !scaled) return undefined;
  if (!/\.(png|jpe?g|webp)$/i.test(url.pathname)) return undefined;
  const width = scaled ? info.thumbwidth : info.width;
  const height = scaled ? info.thumbheight : info.height;
  if (!width || !height) return undefined;
  if (Math.min(width, height) < MIN_SIDE || Math.max(width, height) > MAX_SIDE) return undefined;

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(info.descriptionurl);
  } catch {
    return undefined;
  }
  if (sourceUrl.protocol !== 'https:' || sourceUrl.hostname !== 'commons.wikimedia.org') {
    return undefined;
  }

  const name = plainText(title.replace(/^File:/, '').replace(/\.\w+$/, ''));
  const licenseText = license.url ? `${license.name} (${license.url})` : license.name;
  return {
    title: name,
    url: url.href,
    width,
    height,
    author,
    license: { name: license.name, url: license.url },
    sourceUrl: sourceUrl.href,
    attribution: `«${name}», ${author ?? 'author unknown'}, ${licenseText}, Wikimedia Commons: ${sourceUrl.href}`,
  };
}

export async function searchCommons(
  query: string,
  deps: HttpDeps,
  signal?: AbortSignal,
): Promise<FreeImage[]> {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    maxlag: '5',
    generator: 'search',
    gsrnamespace: '6',
    gsrlimit: '20',
    gsrsearch: query,
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: String(THUMB_WIDTH),
    iiextmetadatalanguage: 'en',
    iiextmetadatafilter: 'License|LicenseShortName|Artist|Attribution|NonFree',
  }).toString();

  const parsed = Payload.safeParse(
    await getJson({ url, maxBytes: 1_000_000, signal, isBusy }, deps),
  );
  // A real empty answer has `batchcomplete` and no `query`; anything else is not an answer.
  if (!parsed.success || parsed.data.error) {
    throw new DataSourceError('bad_response', 'Unexpected answer from Wikimedia Commons.');
  }
  if (!parsed.data.query && parsed.data.batchcomplete === undefined) {
    throw new DataSourceError('bad_response', 'Unexpected answer from Wikimedia Commons.');
  }
  return [...(parsed.data.query?.pages ?? [])]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((page) => toFreeImage(page.title, page.imageinfo?.[0]) ?? []);
}

/** The file type by its first bytes; headers are not trusted. */
function sniff(data: Uint8Array): ImageData['mimeType'] | undefined {
  const starts = (bytes: number[], at = 0): boolean => bytes.every((b, i) => data[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return undefined;
}

export async function downloadImage(
  address: string,
  deps: HttpDeps,
  signal?: AbortSignal,
): Promise<ImageData> {
  const url = imageUrl(address);
  if (!url)
    throw new DataSourceError('blocked_url', 'Only Wikimedia Commons images can be loaded.');
  const response = await httpGet({ url, maxBytes: MAX_IMAGE_BYTES, signal }, deps);
  if (response.status !== 200) {
    throw new DataSourceError(
      response.status === 404 ? 'not_found' : 'upstream_error',
      `The image cannot be loaded (${response.status}).`,
    );
  }
  const mimeType = sniff(response.body);
  if (!mimeType) {
    throw new DataSourceError('bad_response', 'The file is not a PNG, JPEG or WebP image.');
  }
  return { mimeType, data: response.body };
}
