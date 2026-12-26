import { openDatabase } from '@tutor/storage';
import { describe, expect, it } from 'vitest';
import { SqliteSeriesStore } from './cache.js';
import { INDICATORS } from './catalog.js';
import { createDataSources, DataSourceError, type DataSourceErrorCode } from './index.js';
import { fakeHttp, fixture, json } from './test-helpers.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const KEY = 'abcdefabcdefabcdefabcdefabcdef12';

function recorded(url: URL): Response {
  if (url.hostname === 'api.worldbank.org') {
    if (url.pathname.includes('NY.GDP')) return json(fixture('worldbank-error.json'));
    return json(
      fixture(
        url.pathname.includes('SL.UEM')
          ? 'worldbank-unemployment-ua.json'
          : 'worldbank-inflation-ua.json',
      ),
    );
  }
  if (url.hostname === 'api.stlouisfed.org') return json(fixture('fred-unrate.documented.json'));
  if (url.pathname.endsWith('/key')) return json(fixture('nbu-key-rate.json'));
  return json(fixture('nbu-exchange-usd.json'));
}

function setup(
  handler: Parameters<typeof fakeHttp>[0] = recorded,
  options: Parameters<typeof createDataSources>[0] = {},
) {
  const clock = { now: NOW.getTime() };
  const http = fakeHttp(handler);
  const data = createDataSources({ http, now: () => new Date(clock.now), ...options });
  return { http, clock, data };
}

const offline = (): never => {
  throw new TypeError('fetch failed');
};

async function code(promise: Promise<unknown>): Promise<DataSourceErrorCode> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DataSourceError);
  return (error as DataSourceError).code;
}

const inflation = { series: 'inflation', country: 'UA', years: [2019, 2025] as [number, number] };

describe('World Bank (recorded)', () => {
  it('returns the unified series with source, link, units and date', async () => {
    const { data, http } = setup();
    const series = await data.getSeries(inflation);
    expect(series).toMatchObject({
      indicator: 'inflation',
      country: 'UA',
      years: [2019, 2025],
      frequency: 'annual',
      unit: { en: '% per year' },
      source: {
        id: 'worldbank',
        code: 'FP.CPI.TOTL.ZG',
        url: 'https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG?locations=UA',
      },
      fetchedAt: NOW.toISOString(),
      stale: false,
    });
    expect(series.title.uk).toContain('Інфляція');
    expect(series.note.uk).toContain('Середньорічний');
    expect(series.points).toHaveLength(7);
    expect(series.points[5]).toEqual({ period: '2024', value: 6.50198464669254 });
    expect(http.calls[0]!.pathname).toBe('/v2/country/UKR/indicator/FP.CPI.TOTL.ZG');
    expect(http.inits[0]!.headers).toEqual({ 'user-agent': 'TutorAI/0.1' });
  });

  it('keeps gaps as null, never zero', async () => {
    const { data } = setup();
    const series = await data.getSeries({ ...inflation, series: 'unemployment' });
    expect(series.points.map((p) => p.value)).toEqual([
      8.194,
      9.475,
      9.834,
      null,
      null,
      null,
      null,
    ]);
  });

  it('reports no_data when every year is empty, and remembers it', async () => {
    const request = {
      series: 'unemployment',
      country: 'UA',
      years: [2022, 2025] as [number, number],
    };
    const rows = JSON.parse(fixture('worldbank-unemployment-ua.json')) as [
      object,
      { date: string }[],
    ];
    const empty = fakeHttp(() => json([rows[0], rows[1].filter((r) => r.date >= '2022')]));
    const other = createDataSources({ http: empty, now: () => NOW });
    expect(await code(other.getSeries(request))).toBe('no_data');
    expect(await code(other.getSeries(request))).toBe('no_data');
    expect(empty.calls).toHaveLength(1);
  });

  it('turns a World Bank error message into not_found, without numbers', async () => {
    const { data } = setup();
    expect(await code(data.getSeries({ ...inflation, series: 'gdp' }))).toBe('not_found');
  });

  it('rejects an answer about another country', async () => {
    const { data } = setup();
    expect(await code(data.getSeries({ ...inflation, country: 'US' }))).toBe('bad_response');
  });
});

describe('NBU (recorded)', () => {
  it('averages daily official rates and marks an incomplete year', async () => {
    const { data, http } = setup();
    const series = await data.getSeries({
      series: 'exchange_rate',
      country: 'UA',
      years: [2023, 2024],
    });
    const rows = JSON.parse(fixture('nbu-exchange-usd.json')) as { rate_per_unit: number }[];
    const mean = rows.reduce((s, r) => s + r.rate_per_unit, 0) / rows.length;
    expect(series.points[0]).toEqual({ period: '2023', value: null });
    expect(series.points[1]!.value).toBeCloseTo(mean, 3);
    expect(series.points[1]!.partial).toBe(true);
    expect(series.unit.en).toBe('UAH per 1 USD');
    expect(http.calls[0]!.searchParams.get('valcode')).toBe('usd');
    expect(http.calls[0]!.searchParams.get('start')).toBe('20230101');
    expect(http.calls[0]!.searchParams.get('end')).toBe('20241231');
  });

  it('takes only the key policy rate from the key rates dataset', async () => {
    const { data } = setup();
    const series = await data.getSeries({
      series: 'policy_rate',
      country: 'UA',
      years: [2024, 2024],
    });
    expect(series.points).toEqual([{ period: '2024', value: 15, partial: true }]);
    expect(series.source.id).toBe('nbu');
  });

  it('does not ask for years the dataset cannot have', async () => {
    const { data, http } = setup();
    const request = { series: 'exchange_rate', country: 'UA', years: [1980, 1990] };
    expect(await code(data.getSeries(request as typeof inflation))).toBe('no_data');
    expect(http.calls).toHaveLength(0);
  });

  it('computes the NBU key rate yearly average from daily values', async () => {
    const rows = [
      { dt: '20240101', id_api: 'KEY_PolicyRate', value: 15 },
      { dt: '20240102', id_api: 'KEY_PolicyRate', value: 15 },
      { dt: '20240103', id_api: 'KEY_PolicyRate', value: 14.5 },
      { dt: '20240104', id_api: 'KEY_PolicyRate', value: 13 },
      { dt: '20240105', id_api: 'KEY_PolicyRate', value: 13 },
      { dt: '20240106', id_api: 'KEY_PolicyRate', value: 13 },
      { dt: '20250101', id_api: 'KEY_PolicyRate', value: 13 },
      { dt: '20250102', id_api: 'KEY_PolicyRate', value: 16 },
    ];
    const { data } = setup(() => json(rows));
    const series = await data.getSeries({
      series: 'policy_rate',
      country: 'UA',
      years: [2024, 2025],
    });
    // 2024: (15 + 15 + 14.5 + 13 + 13 + 13) / 6 = 83.5 / 6 ≈ 13.9167
    // 2025: (13 + 16) / 2 = 14.5
    expect(series.points).toEqual([
      { period: '2024', value: 13.9167, partial: true },
      { period: '2025', value: 14.5, partial: true },
    ]);
  });

  it('ignores NBU records outside the requested years, after today, or not matching', async () => {
    const keyRows = [
      { dt: '20231231', id_api: 'KEY_PolicyRate', value: 99 },
      { dt: '20240101', id_api: 'KEY_PolicyRate', value: 15 },
      { dt: '20240101', id_api: 'KEY_RateOvernightLoans', value: 99 },
      { dt: '20240102', id_api: 'KEY_PolicyRate', value: null },
      { dt: '20240103', id_api: 'KEY_PolicyRate', value: 17 },
      { dt: '20250101', id_api: 'KEY_PolicyRate', value: 99 },
    ];
    const keySeries = await setup(() => json(keyRows)).data.getSeries({
      series: 'policy_rate',
      country: 'UA',
      years: [2024, 2024],
    });
    expect(keySeries.points).toEqual([{ period: '2024', value: 16, partial: true }]);

    const fxRows = [
      { exchangedate: '31.12.2025', cc: 'USD', rate_per_unit: 99 },
      { exchangedate: '01.01.2026', cc: 'USD', rate_per_unit: 40 },
      { exchangedate: '02.01.2026', cc: 'USD', rate_per_unit: 42 },
      { exchangedate: '03.01.2026', cc: 'USD', rate_per_unit: 99 },
    ];
    const fxHttp = fakeHttp(() => json(fxRows));
    const fxData = createDataSources({
      http: fxHttp,
      now: () => new Date('2026-01-02T12:00:00.000Z'),
    });
    const fxSeries = await fxData.getSeries({
      series: 'exchange_rate',
      country: 'UA',
      years: [2026, 2026],
    });
    expect(fxSeries.points).toEqual([{ period: '2026', value: 41, partial: true }]);
  });
});

describe('FRED (built from the official documentation, no key was available)', () => {
  const request = {
    series: 'unemployment',
    country: 'US',
    years: [2021, 2024] as [number, number],
    source: 'fred' as const,
  };

  it('needs a key and does not touch the network without it', async () => {
    const { data, http } = setup();
    expect(await code(data.getSeries(request))).toBe('needs_api_key');
    expect(await code(data.getSeries(request, { fredApiKey: '  ' }))).toBe('needs_api_key');
    expect(http.calls).toHaveLength(0);
  });

  it('reads "." and missing years as gaps and keeps the key out of the result and cache', async () => {
    const opened = openDatabase({ path: ':memory:' });
    const { data, http } = setup(recorded, { store: new SqliteSeriesStore(opened.db) });
    const series = await data.getSeries(request, { fredApiKey: KEY });
    expect(series.points.map((p) => p.value)).toEqual([5.4, null, 3.6, null]);
    expect(http.calls[0]!.searchParams.get('api_key')).toBe(KEY);
    expect(JSON.stringify(series)).not.toContain(KEY);
    const rows = opened.db.prepare('SELECT * FROM series_cache').all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(KEY);
    opened.db.close();
  });

  it('never puts the key into errors', async () => {
    const failing = setup((url) => {
      throw new TypeError(`fetch failed: ${url.href}`);
    });
    const error = await failing.data
      .getSeries(request, { fredApiKey: KEY })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DataSourceError);
    const shown = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack}`;
    expect(shown).not.toContain(KEY);
    expect((error as Error).cause).toBeUndefined();

    const rejected = setup(() => json(fixture('fred-bad-key.documented.json'), 400));
    expect(await code(rejected.data.getSeries(request, { fredApiKey: KEY }))).toBe(
      'invalid_api_key',
    );
  });

  it('does not merge concurrent FRED requests with different keys', async () => {
    const badKey = 'badkey00000000000000000000000001';
    const goodKey = 'goodkey0000000000000000000000002';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opened = openDatabase({ path: ':memory:' });
    try {
      const { data, http } = setup(
        async (url) => {
          await gate;
          if (url.searchParams.get('api_key') === badKey) {
            return json(fixture('fred-bad-key.documented.json'), 400);
          }
          return json(fixture('fred-unrate.documented.json'));
        },
        { store: new SqliteSeriesStore(opened.db) },
      );
      const bad = data.getSeries(request, { fredApiKey: badKey });
      const good = data.getSeries(request, { fredApiKey: goodKey });
      await Promise.resolve();
      release();
      const [badResult, goodResult] = await Promise.allSettled([bad, good]);
      expect(badResult.status).toBe('rejected');
      if (badResult.status === 'rejected') {
        const badError: unknown = badResult.reason;
        expect(badError).toBeInstanceOf(DataSourceError);
        expect((badError as DataSourceError).code).toBe('invalid_api_key');
        expect(`${String(badError)} ${JSON.stringify(badError)}`).not.toContain(badKey);
        expect(`${String(badError)} ${JSON.stringify(badError)}`).not.toContain(goodKey);
      }
      expect(goodResult.status).toBe('fulfilled');
      if (goodResult.status === 'fulfilled') {
        expect(goodResult.value.points.map((p) => p.value)).toEqual([5.4, null, 3.6, null]);
      }
      expect(http.calls).toHaveLength(2);
      const rows = opened.db.prepare('SELECT * FROM series_cache').all();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(badKey);
      expect(JSON.stringify(rows)).not.toContain(goodKey);
    } finally {
      opened.db.close();
    }
  });

  it('merges concurrent FRED requests with the same key', async () => {
    const { data, http } = setup();
    const [a, b] = await Promise.all([
      data.getSeries(request, { fredApiKey: KEY }),
      data.getSeries(request, { fredApiKey: KEY }),
    ]);
    expect(http.calls).toHaveLength(1);
    expect(a).toEqual(b);
  });

  it('describes the EU FRED exchange rate as USD per 1 EUR in both languages', async () => {
    const { data } = setup();
    const series = await data.getSeries(
      { series: 'exchange_rate', country: 'EU', source: 'fred', years: [2021, 2024] },
      { fredApiKey: KEY },
    );
    expect(series.unit).toEqual({ uk: 'дол. США за 1 євро', en: 'USD per 1 EUR' });
    expect(series.title.en).toContain('Euro');
    expect(series.title.en).toContain('USD per 1 EUR');
    expect(series.title.uk).toContain('євро');
    expect(series.title.uk).toContain('дол. США за 1 євро');
  });
});

describe('catalogue', () => {
  it('answers with an error code instead of guessing', async () => {
    const { data, http } = setup();
    const ask = (patch: object) => code(data.getSeries({ ...inflation, ...patch }));
    expect(await ask({ series: 'happiness' })).toBe('unknown_series');
    expect(await ask({ series: 'rate' })).toBe('ambiguous_series');
    expect(await ask({ country: 'ZZ' })).toBe('unsupported_country');
    expect(await ask({ series: 'exchange_rate', country: 'US' })).toBe('unsupported_country');
    expect(await ask({ source: 'nbu' })).toBe('unsupported_source');
    expect(await ask({ years: [2025, 2019] })).toBe('invalid_request');
    expect(await ask({ url: 'https://example.com' })).toBe('invalid_request');
    expect(http.calls).toHaveLength(0);
  });

  it('accepts aliases', async () => {
    const { data } = setup();
    expect((await data.getSeries({ ...inflation, series: 'CPI' })).indicator).toBe('inflation');
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'treats prototype property name %s as unknown_series',
    async (name) => {
      const { data, http } = setup();
      expect(await code(data.getSeries({ ...inflation, series: name }))).toBe('unknown_series');
      expect(http.calls).toHaveLength(0);
    },
  );

  it('gets a new indicator from data alone', async () => {
    const { data, http } = setup(recorded, {
      catalog: [
        ...INDICATORS,
        { ...INDICATORS[0]!, id: 'food_inflation', aliases: [], title: { uk: 'Їжа', en: 'Food' } },
      ],
    });
    const series = await data.getSeries({ ...inflation, series: 'food_inflation' });
    expect(series.title.en).toBe('Food');
    expect(http.calls).toHaveLength(1);
  });

  it('has complete entries', () => {
    const ids = INDICATORS.flatMap((i) => [i.id, ...i.aliases]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const i of INDICATORS) {
      expect(i.id).toMatch(/^[a-z0-9]+(_[a-z0-9]+)*$/);
      for (const b of i.bindings) expect(b.note.uk && b.note.en && b.unit.uk).toBeTruthy();
    }
  });
});

describe('cache', () => {
  it('does not go to the network twice, also across restarts (SQLite)', async () => {
    const opened = openDatabase({ path: ':memory:' });
    const first = setup(recorded, { store: new SqliteSeriesStore(opened.db) });
    const a = await first.data.getSeries(inflation);
    await first.data.getSeries(inflation);
    expect(first.http.calls).toHaveLength(1);
    const second = setup(offline, { store: new SqliteSeriesStore(opened.db) });
    expect(await second.data.getSeries(inflation)).toEqual(a);
    expect(second.http.calls).toHaveLength(0);
    opened.db.close();
  });

  it('merges concurrent requests', async () => {
    const { data, http } = setup();
    const [a, b] = await Promise.all([data.getSeries(inflation), data.getSeries(inflation)]);
    expect(http.calls).toHaveLength(1);
    expect(a).toEqual(b);
  });

  it('refreshes an expired entry, or returns it marked stale when offline', async () => {
    let down = false;
    const { data, http, clock } = setup((url) => (down ? offline() : recorded(url)));
    await data.getSeries(inflation);
    clock.now += 2 * DAY;
    expect((await data.getSeries(inflation)).fetchedAt).toBe(new Date(clock.now).toISOString());
    expect(http.calls).toHaveLength(2);

    const last = new Date(clock.now).toISOString();
    clock.now += 2 * DAY;
    down = true;
    const stale = await data.getSeries(inflation);
    expect(stale).toMatchObject({ stale: true, fetchedAt: last });
  });

  it('says offline when there is nothing cached', async () => {
    const { data } = setup(offline);
    expect(await code(data.getSeries(inflation))).toBe('offline');
  });

  it('keeps working when the cache itself is broken', async () => {
    const broken = () => {
      throw new Error('disk');
    };
    const { data } = setup(recorded, { store: { get: broken, put: broken } });
    expect((await data.getSeries(inflation)).points).toHaveLength(7);
  });

  it('cancels only for the caller who cancelled', async () => {
    let release!: () => void;
    let shared: AbortSignal | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const http = fakeHttp(async (url, init) => {
      shared = init.signal!;
      await gate;
      return recorded(url);
    });
    const data = createDataSources({ http, now: () => NOW });
    const first = new AbortController();
    const a = data.getSeries(inflation, { signal: first.signal });
    const b = data.getSeries(inflation);
    first.abort();
    expect(await code(a)).toBe('aborted');
    expect(shared!.aborted).toBe(false);
    release();
    expect((await b).points).toHaveLength(7);
    expect(http.calls).toHaveLength(1);
  });

  it('cancels the download when nobody waits for it', async () => {
    let shared: AbortSignal | undefined;
    const http = fakeHttp(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          shared = init.signal!;
          shared.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const data = createDataSources({ http, now: () => NOW });
    const only = new AbortController();
    const request = data.getSeries(inflation, { signal: only.signal });
    only.abort();
    expect(await code(request)).toBe('aborted');
    expect(shared!.aborted).toBe(true);
  });

  it.each<[string, string]>([
    ['wrong shape', JSON.stringify([{ year: 2019, value: 1 }])],
    ['empty array', JSON.stringify([])],
    ['year outside range', JSON.stringify([{ period: '2018', value: 1 }])],
    ['short row', JSON.stringify([{ period: '2020', value: 1 }])],
    [
      'only the first years',
      JSON.stringify([
        { period: '2019', value: 1 },
        { period: '2020', value: 1 },
      ]),
    ],
    [
      'gap in years',
      JSON.stringify(
        [2019, 2020, 2021, 2023, 2024, 2025, 2026].map((year) => ({
          period: String(year),
          value: 1,
        })),
      ),
    ],
    [
      'unordered years',
      JSON.stringify(
        [2020, 2019, 2021, 2022, 2023, 2024, 2025].map((year) => ({
          period: String(year),
          value: 1,
        })),
      ),
    ],
    [
      'duplicate years',
      JSON.stringify([
        { period: '2020', value: 1 },
        { period: '2020', value: 2 },
      ]),
    ],
    [
      'duplicate year in full-length row',
      JSON.stringify(
        [2019, 2020, 2020, 2021, 2022, 2023, 2024].map((year) => ({
          period: String(year),
          value: 1,
        })),
      ),
    ],
    [
      'non-finite value',
      `[${[2019, 2020, 2021, 2022, 2023, 2024, 2025]
        .map((year) => `{"period":"${year}","value":${year === 2020 ? '1e309' : 1}}`)
        .join(',')}]`,
    ],
  ])('refetches when a cached row has %s', async (_name, pointsJson) => {
    const opened = openDatabase({ path: ':memory:' });
    try {
      opened.db
        .prepare(
          `INSERT INTO series_cache
             (source, series_code, country, year_from, year_to, unit, attribution, points_json,
              fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'worldbank',
          'FP.CPI.TOTL.ZG',
          'UA',
          2019,
          2025,
          '% per year',
          'World Bank, FP.CPI.TOTL.ZG',
          pointsJson,
          NOW.toISOString(),
          new Date(NOW.getTime() + DAY).toISOString(),
        );
      const { data, http } = setup(recorded, { store: new SqliteSeriesStore(opened.db) });
      const series = await data.getSeries(inflation);
      expect(http.calls).toHaveLength(1);
      expect(series.stale).toBe(false);
      expect(series.points).toHaveLength(7);
      expect(series.points[5]).toEqual({ period: '2024', value: 6.50198464669254 });
      const stored = opened.db.prepare('SELECT points_json FROM series_cache').get() as {
        points_json: string;
      };
      expect((JSON.parse(stored.points_json) as { period: string }[]).map((p) => p.period)).toEqual(
        ['2019', '2020', '2021', '2022', '2023', '2024', '2025'],
      );
    } finally {
      opened.db.close();
    }
  });

  it('serves a full valid cached row (including null gaps) without a network request', async () => {
    const opened = openDatabase({ path: ':memory:' });
    try {
      const points = [2019, 2020, 2021, 2022, 2023, 2024, 2025].map((year) => ({
        period: String(year),
        value: year === 2022 ? null : year - 2018,
      }));
      opened.db
        .prepare(
          `INSERT INTO series_cache
             (source, series_code, country, year_from, year_to, unit, attribution, points_json,
              fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'worldbank',
          'FP.CPI.TOTL.ZG',
          'UA',
          2019,
          2025,
          '% per year',
          'World Bank, FP.CPI.TOTL.ZG',
          JSON.stringify(points),
          NOW.toISOString(),
          new Date(NOW.getTime() + DAY).toISOString(),
        );
      const { data, http } = setup(offline, { store: new SqliteSeriesStore(opened.db) });
      const series = await data.getSeries(inflation);
      expect(http.calls).toHaveLength(0);
      expect(series.stale).toBe(false);
      expect(series.points).toEqual(points);
    } finally {
      opened.db.close();
    }
  });

  it('reports the network error when refetching a broken cached row fails', async () => {
    const opened = openDatabase({ path: ':memory:' });
    try {
      opened.db
        .prepare(
          `INSERT INTO series_cache
             (source, series_code, country, year_from, year_to, unit, attribution, points_json,
              fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'worldbank',
          'FP.CPI.TOTL.ZG',
          'UA',
          2019,
          2025,
          '% per year',
          'World Bank, FP.CPI.TOTL.ZG',
          JSON.stringify([{ period: '2018', value: 1 }]),
          NOW.toISOString(),
          new Date(NOW.getTime() + DAY).toISOString(),
        );
      const { data, http } = setup(offline, { store: new SqliteSeriesStore(opened.db) });
      expect(await code(data.getSeries(inflation))).toBe('offline');
      // the broken row was not served: one try and two retries
      expect(http.calls).toHaveLength(3);
    } finally {
      opened.db.close();
    }
  });

  it('refetches when a custom store returns non-finite values', async () => {
    const store = {
      get: () => ({
        points: [{ period: '2020', value: Number.NaN }],
        unit: '% per year',
        attribution: 'World Bank, FP.CPI.TOTL.ZG',
        fetchedAt: NOW.toISOString(),
        expiresAt: new Date(NOW.getTime() + DAY).toISOString(),
      }),
      put: () => {},
    };
    const { data, http } = setup(recorded, { store });
    const series = await data.getSeries(inflation);
    expect(http.calls).toHaveLength(1);
    expect(series.points).toHaveLength(7);
  });

  it('skips stale fallback on permanent errors and uses it on temporary ones', async () => {
    const fredRequest = {
      series: 'unemployment',
      country: 'US',
      years: [2021, 2024] as [number, number],
      source: 'fred' as const,
    };
    let mode: 'ok' | '503' | 'bad_key' | '404' = 'ok';
    const { data, clock } = setup((url) => {
      if (mode === '503') return json('', 503);
      if (mode === 'bad_key') return json(fixture('fred-bad-key.documented.json'), 400);
      if (mode === '404') return json('', 404);
      return recorded(url);
    });
    const first = await data.getSeries(fredRequest, { fredApiKey: KEY });
    expect(first.stale).toBe(false);

    clock.now += 2 * DAY;
    mode = '503';
    const stale = await data.getSeries(fredRequest, { fredApiKey: KEY });
    expect(stale).toMatchObject({ stale: true, fetchedAt: first.fetchedAt });

    mode = 'bad_key';
    expect(await code(data.getSeries(fredRequest, { fredApiKey: KEY }))).toBe('invalid_api_key');

    mode = 'ok';
    await data.getSeries(inflation);
    clock.now += 2 * DAY;
    mode = '404';
    expect(await code(data.getSeries(inflation))).toBe('not_found');
  });
});
