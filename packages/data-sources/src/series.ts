// The one series shape returned for World Bank, FRED and NBU.
import { DataSourceKind } from '@tutor/contracts';
import { z } from 'zod';

const Year = z.int().min(1800).max(2100);

/** Accepts a board `SeriesPrimitive` as is; `source` picks a non-default provider. */
export const SeriesRequest = z.strictObject({
  series: z.string().trim().min(1).max(64),
  country: z.string().regex(/^[A-Z]{2}$/),
  years: z.tuple([Year, Year]).refine(([from, to]) => from <= to, 'years must be [from, to]'),
  source: DataSourceKind.optional(),
});
export type SeriesRequest = z.input<typeof SeriesRequest>;

export const Localized = z.strictObject({ uk: z.string().min(1), en: z.string().min(1) });
export type Localized = z.infer<typeof Localized>;

export const SeriesPoint = z.strictObject({
  /** Calendar year, e.g. "2024". */
  period: z.string().regex(/^\d{4}$/),
  /** `null` is a gap: the source has no value. Never replace it with zero. */
  value: z.number().nullable(),
  /** The value covers only part of the year (current or first year of a daily series). */
  partial: z.literal(true).optional(),
});
export type SeriesPoint = z.infer<typeof SeriesPoint>;

export interface Series {
  indicator: string;
  country: string;
  years: [number, number];
  frequency: 'annual';
  title: Localized;
  unit: Localized;
  /** What exactly is measured; sources differ, so show it next to the chart. */
  note: Localized;
  source: { id: DataSourceKind; name: string; code: string; url: string };
  /** One point per year of the requested range. */
  points: SeriesPoint[];
  /** When the numbers were downloaded (ISO-8601 UTC). */
  fetchedAt: string;
  /** True: the source could not be reached and this is an expired cached copy. */
  stale: boolean;
}
