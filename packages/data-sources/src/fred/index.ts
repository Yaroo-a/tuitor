// https://fred.stlouisfed.org/docs/api/fred/series_observations.html
// The API key goes only into the request URL. It is never logged, cached or put into errors.
import { z } from 'zod';
import { DataSourceError } from '../errors.js';
import { fillYears } from '../fill.js';
import { httpGet, parseJson, type HttpDeps } from '../http.js';
import type { SeriesPoint } from '../series.js';

const Observations = z.looseObject({
  observations: z.array(z.looseObject({ date: z.string(), value: z.string() })),
});
const Failure = z.looseObject({ error_message: z.string() });

export async function fetchFred(
  binding: { code: string; units: 'lin' | 'pc1' },
  apiKey: string,
  from: number,
  to: number,
  deps: HttpDeps,
  signal?: AbortSignal,
): Promise<SeriesPoint[]> {
  const url = new URL('https://api.stlouisfed.org/fred/series/observations');
  url.search = new URLSearchParams({
    series_id: binding.code,
    api_key: apiKey,
    file_type: 'json',
    observation_start: `${from}-01-01`,
    observation_end: `${to}-12-31`,
    frequency: 'a',
    aggregation_method: 'avg',
    units: binding.units,
  }).toString();

  const response = await httpGet({ url, maxBytes: 2_000_000, signal }, deps);
  if (response.status === 400) {
    const failure = Failure.safeParse(parseJson(response.body));
    if (failure.success && /api[_ ]key/i.test(failure.data.error_message)) {
      throw new DataSourceError('invalid_api_key', 'FRED does not accept the API key.');
    }
    throw new DataSourceError('not_found', 'FRED rejected the series request.');
  }
  if (response.status !== 200) {
    throw new DataSourceError('upstream_error', `FRED rejected the request (${response.status}).`);
  }
  const parsed = Observations.safeParse(parseJson(response.body));
  if (!parsed.success) throw new DataSourceError('bad_response', 'Unexpected answer from FRED.');

  const values = new Map<number, { value: number }>();
  for (const { date, value } of parsed.data.observations) {
    if (value === '.') continue; // FRED's marker for "no value"
    const year = /^(\d{4})-\d{2}-\d{2}$/.exec(date)?.[1];
    const number = Number(value);
    if (!year || value.trim() === '' || !Number.isFinite(number)) {
      throw new DataSourceError('bad_response', 'FRED returned an unreadable observation.');
    }
    values.set(Number(year), { value: number });
  }
  return fillYears(from, to, values);
}
