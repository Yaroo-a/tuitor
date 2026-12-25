import { validCachedPoints, type CachedSeries, type SeriesKey, type SeriesStore } from './cache.js';
import { INDICATORS, type Binding, type Indicator } from './catalog.js';
import { allowsStaleFallback, DataSourceError } from './errors.js';
import { fetchFred } from './fred/index.js';
import type { HttpDeps } from './http.js';
import { fetchNbu } from './nbu/index.js';
import { resolveBinding, resolveIndicator } from './resolve.js';
import { SeriesRequest, type Series, type SeriesPoint } from './series.js';
import { SingleFlight } from './single-flight.js';
import { fetchWorldBank } from './worldbank/index.js';

export const SERIES_TTL_MS = 24 * 60 * 60 * 1000;

const SOURCE_NAMES = {
  worldbank: 'World Bank',
  fred: 'FRED, Federal Reserve Bank of St. Louis',
  nbu: 'Національний банк України',
} as const;

export interface SeriesOptions {
  /** FRED key from the app's secret storage; needed only for FRED series. */
  fredApiKey?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface SeriesServiceDeps {
  http: HttpDeps;
  store: SeriesStore;
  now: () => Date;
  catalog?: readonly Indicator[] | undefined;
}

function humanUrl(binding: Binding, country: string): string {
  if (binding.source === 'worldbank') {
    return `https://data.worldbank.org/indicator/${binding.code}?locations=${country}`;
  }
  if (binding.source === 'fred') return `https://fred.stlouisfed.org/series/${binding.code}`;
  return binding.dataset === 'exchange'
    ? 'https://bank.gov.ua/ua/markets/exchangerates'
    : 'https://bank.gov.ua/ua/open-data/api-dev';
}

export function createSeriesService(deps: SeriesServiceDeps) {
  const flights = new SingleFlight<CachedSeries>();

  // A broken cache must not break a chart: read and write failures count as a miss.
  const read = (key: SeriesKey): CachedSeries | undefined => {
    try {
      const value = deps.store.get(key);
      return value && validCachedPoints(value.points, key.from, key.to) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const write = (key: SeriesKey, value: CachedSeries): void => {
    try {
      deps.store.put(key, value);
    } catch {
      /* the data is still returned */
    }
  };

  const download = (
    binding: Binding,
    key: SeriesKey,
    fredApiKey: string | undefined,
    signal: AbortSignal,
  ): Promise<SeriesPoint[]> => {
    const { country, from, to } = key;
    switch (binding.source) {
      case 'worldbank':
        return fetchWorldBank(binding.code, country, from, to, deps.http, signal);
      case 'fred':
        return fetchFred(binding, fredApiKey!, from, to, deps.http, signal);
      case 'nbu':
        return fetchNbu(binding, from, to, deps.now(), deps.http, signal);
    }
  };

  return async function getSeries(
    request: SeriesRequest,
    options: SeriesOptions = {},
  ): Promise<Series> {
    const parsed = SeriesRequest.safeParse(request);
    if (!parsed.success) {
      throw new DataSourceError('invalid_request', 'Invalid series request.');
    }
    const { series, country, years, source } = parsed.data;
    const [from, to] = years;
    const indicator = resolveIndicator(series, deps.catalog ?? INDICATORS);
    const binding = resolveBinding(indicator, country, source);
    const key: SeriesKey = { source: binding.source, code: binding.code, country, from, to };

    let cached = read(key);
    let stale = false;
    if (!cached || Date.parse(cached.expiresAt) <= deps.now().getTime()) {
      const fredApiKey = options.fredApiKey?.trim() || undefined;
      if (binding.source === 'fred' && !fredApiKey) {
        throw new DataSourceError(
          'needs_api_key',
          'This series comes from FRED: add a FRED API key in the settings.',
        );
      }
      // The API key stays out of the cache, database, logs and errors; it joins the in-memory
      // flight key for FRED so concurrent calls with different keys are not merged.
      const flightKey =
        binding.source === 'fred' ? JSON.stringify([key, fredApiKey]) : JSON.stringify(key);
      try {
        cached = await flights.run(flightKey, options.signal, async (signal) => {
          const points = await download(binding, key, fredApiKey, signal);
          const now = deps.now();
          const value: CachedSeries = {
            points,
            unit: binding.unit.en,
            attribution: `${SOURCE_NAMES[binding.source]}, ${binding.code}`,
            fetchedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + SERIES_TTL_MS).toISOString(),
          };
          write(key, value);
          return value;
        });
      } catch (error) {
        if (!cached || !allowsStaleFallback(error)) throw error;
        stale = true;
      }
    }

    if (cached.points.every((p) => p.value === null)) {
      throw new DataSourceError('no_data', 'The source has no data for these years.');
    }
    return {
      indicator: indicator.id,
      country,
      years: [from, to],
      frequency: 'annual',
      title: binding.title ?? indicator.title,
      unit: binding.unit,
      note: binding.note,
      source: {
        id: binding.source,
        name: SOURCE_NAMES[binding.source],
        code: binding.code,
        url: humanUrl(binding, country),
      },
      points: cached.points,
      fetchedAt: cached.fetchedAt,
      stale,
    };
  };
}
