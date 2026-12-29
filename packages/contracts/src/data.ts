// Real data series and free images over IPC (CONTRACT-14, ADR 0027; DATA-01).
//
// - Main fetches them: the page has no network, and the FRED key never leaves main.
// - The page names a series, a search text or an `imageId` that main issued. It never sends an
//   address to load.
// - A missing value stays a gap, and stale data says so. Numbers are never made up.
import { z } from 'zod';
import { SeriesPrimitive } from './board.js';
import { DataSourceKind, IsoTimestamp } from './db/rows.js';
import { EntityId } from './ids.js';
import { MAX_IMAGE_BASE64_CHARS } from './provider.js';
import { SourceLinkUrl } from './source.js';

/** A page to open in the browser: https, no login inside, no key among the parameters. */
const PublicPageUrl = SourceLinkUrl.refine(
  (url) =>
    url.startsWith('https://') && !/[?&](api_?key|token|wstoken|passport|secret)=/i.test(url),
  'expected an https page address without keys',
);

const Localized = z.strictObject({
  uk: z.string().min(1).max(500),
  en: z.string().min(1).max(500),
});

/** Why there is no data. Codes only: texts of the sources stay in main. */
export const DATA_ERROR_CODES = [
  'unknown_series',
  /** The name fits several series. */
  'ambiguous_series',
  'unsupported_country',
  /** Only FRED has it, and the student has set no key. */
  'needs_api_key',
  'invalid_api_key',
  /** The source has nothing for these years, or nothing was found. */
  'no_data',
  'rate_limited',
  'offline',
  'timeout',
  /** The source is down or answers nonsense. */
  'unavailable',
  'failed',
] as const;
export const DataErrorCode = z.enum(DATA_ERROR_CODES);
export type DataErrorCode = z.infer<typeof DataErrorCode>;

const dataError = z.strictObject({ status: z.literal('error'), code: DataErrorCode });

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------

export const SeriesPoint = z.strictObject({
  period: z
    .string()
    .regex(/^\d{4}$/)
    .describe('Calendar year, e.g. "2024".'),
  value: z.number().nullable().describe('null is a gap: the source has no value. Never zero.'),
  partial: z
    .literal(true)
    .optional()
    .describe('The value covers only a part of the year (the current one, or the first one).'),
});
export type SeriesPoint = z.infer<typeof SeriesPoint>;

/** One series for the board, the same for World Bank, FRED and NBU. */
export const Series = z
  .strictObject({
    indicator: SeriesPrimitive.shape.series,
    country: SeriesPrimitive.shape.country,
    years: SeriesPrimitive.shape.years,
    frequency: z.literal('annual'),
    title: Localized,
    unit: Localized,
    note: Localized.describe('What exactly is measured; shown next to the chart.'),
    source: z.strictObject({
      id: DataSourceKind,
      name: z.string().min(1).max(200),
      code: z.string().min(1).max(200),
      url: PublicPageUrl,
    }),
    points: z.array(SeriesPoint).max(301).describe('One point per year of `years`, in order.'),
    fetchedAt: IsoTimestamp,
    stale: z
      .boolean()
      .describe('True: the source could not be reached and this is an expired copy; say so.'),
  })
  .refine(
    ({ years: [from, to], points }) =>
      points.length === to - from + 1 && points.every((p, i) => Number(p.period) === from + i),
    { message: 'expected one point per year of the range, in order', path: ['points'] },
  );
export type Series = z.infer<typeof Series>;

/** A board `SeriesPrimitive` as is; `source` picks another provider than the usual one. */
export const SeriesDataRequest = SeriesPrimitive.extend({ source: DataSourceKind.optional() });
export type SeriesDataRequest = z.infer<typeof SeriesDataRequest>;

export const SeriesDataResponse = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ok'), series: Series }),
  dataError,
]);
export type SeriesDataResponse = z.infer<typeof SeriesDataResponse>;

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export const FreeImageView = z.strictObject({
  imageId: EntityId.describe('Id main gave to a found image; good until the app quits.'),
  title: z.string().min(1).max(500),
  width: z.int().min(1),
  height: z.int().min(1),
  author: z.string().min(1).max(1000).nullable(),
  license: z.strictObject({ name: z.string().min(1).max(200), url: PublicPageUrl.nullable() }),
  sourceUrl: PublicPageUrl.describe("The file's page on Wikimedia Commons."),
  attribution: z.string().min(1).max(2000).describe('Always shown under the image.'),
});
export type FreeImageView = z.infer<typeof FreeImageView>;

export const ImageSearchRequest = z.strictObject({ query: z.string().trim().min(1).max(200) });
export type ImageSearchRequest = z.infer<typeof ImageSearchRequest>;

/** Best match first. Nothing found is `no_data`, not an empty list. */
export const ImageSearchResponse = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    images: z.array(FreeImageView).min(1).max(50),
    stale: z.boolean(),
  }),
  dataError,
]);
export type ImageSearchResponse = z.infer<typeof ImageSearchResponse>;

export const ImageDataRequest = z.strictObject({ imageId: EntityId });
export type ImageDataRequest = z.infer<typeof ImageDataRequest>;

/** An unknown `imageId` is `no_data`: search again. */
export const ImageDataResponse = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    data: z.base64().min(1).max(MAX_IMAGE_BASE64_CHARS),
  }),
  dataError,
]);
export type ImageDataResponse = z.infer<typeof ImageDataResponse>;
