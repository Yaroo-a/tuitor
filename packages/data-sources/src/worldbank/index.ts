import { z } from 'zod';
import { COUNTRIES } from '../catalog.js';
import { DataSourceError } from '../errors.js';
import { fillYears } from '../fill.js';
import { getJson, type HttpDeps } from '../http.js';
import type { SeriesPoint } from '../series.js';

const Meta = z.looseObject({ pages: z.number() });
const Row = z.looseObject({
  countryiso3code: z.string(),
  date: z.string(),
  value: z.number().nullable(),
});
const Payload = z.union([
  z.tuple([Meta, z.array(Row).nullable()]),
  z.tuple([z.looseObject({ message: z.array(z.unknown()) })]),
]);

export async function fetchWorldBank(
  code: string,
  country: string,
  from: number,
  to: number,
  deps: HttpDeps,
  signal?: AbortSignal,
): Promise<SeriesPoint[]> {
  const countryInfo = Object.hasOwn(COUNTRIES, country) ? COUNTRIES[country] : undefined;
  if (!countryInfo) {
    throw new DataSourceError('unsupported_country', `Unsupported country: ${country}.`);
  }
  const iso3 = countryInfo.worldbank;
  const url = new URL(
    `https://api.worldbank.org/v2/country/${iso3}/indicator/${encodeURIComponent(code)}`,
  );
  url.search = new URLSearchParams({
    format: 'json',
    date: `${from}:${to}`,
    per_page: '1000',
  }).toString();

  const parsed = Payload.safeParse(await getJson({ url, maxBytes: 2_000_000, signal }, deps));
  if (!parsed.success) {
    throw new DataSourceError('bad_response', 'Unexpected answer from the World Bank.');
  }
  if (parsed.data.length === 1) {
    throw new DataSourceError('not_found', 'The World Bank has no such indicator.');
  }
  const [meta, rows] = parsed.data;
  if (meta.pages > 1) {
    throw new DataSourceError('bad_response', 'The World Bank answer is incomplete.');
  }
  const values = new Map<number, { value: number }>();
  for (const row of rows ?? []) {
    if (row.countryiso3code !== iso3 || !/^\d{4}$/.test(row.date)) {
      throw new DataSourceError('bad_response', 'The World Bank answered about something else.');
    }
    if (row.value !== null) values.set(Number(row.date), { value: row.value });
  }
  return fillYears(from, to, values);
}
