// NBU open data. Both datasets are daily; annual values are plain averages computed here.
import { z } from 'zod';
import { DataSourceError } from '../errors.js';
import { fillYears } from '../fill.js';
import { getJson, type HttpDeps } from '../http.js';
import type { SeriesPoint } from '../series.js';

const ExchangeRows = z.array(
  z.looseObject({
    exchangedate: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/),
    cc: z.string(),
    rate_per_unit: z.number().positive(),
  }),
);
const KeyRateRows = z.array(
  z.looseObject({
    dt: z.string().regex(/^\d{8}$/),
    id_api: z.string(),
    value: z.number().nullable(),
  }),
);

type NbuBinding =
  | { dataset: 'exchange'; currency: string; since: number }
  | { dataset: 'key-rate'; code: string; since: number };

export async function fetchNbu(
  binding: NbuBinding,
  from: number,
  to: number,
  now: Date,
  deps: HttpDeps,
  signal?: AbortSignal,
): Promise<SeriesPoint[]> {
  const today = now.toISOString().slice(0, 10).replaceAll('-', '');
  const start = `${Math.max(from, binding.since)}0101`;
  const end = [`${to}1231`, today].sort()[0]!;
  if (start > end) return fillYears(from, to, new Map());

  const url =
    binding.dataset === 'exchange'
      ? new URL('https://bank.gov.ua/NBU_Exchange/exchange_site')
      : new URL('https://bank.gov.ua/NBUStatService/v1/statdirectory/key');
  url.search = new URLSearchParams({
    start,
    end,
    ...(binding.dataset === 'exchange'
      ? { valcode: binding.currency.toLowerCase(), sort: 'exchangedate', order: 'asc' }
      : {}),
    json: '',
  }).toString();

  const raw = await getJson({ url, maxBytes: 12_000_000, timeoutMs: 40_000, signal }, deps);

  /** `yyyymmdd` to value; one value per day. */
  const days = new Map<string, number>();
  if (binding.dataset === 'exchange') {
    const rows = ExchangeRows.safeParse(raw);
    if (!rows.success) throw unexpected();
    for (const row of rows.data) {
      if (row.cc !== binding.currency) throw unexpected();
      const [d, m, y] = row.exchangedate.split('.') as [string, string, string];
      days.set(`${y}${m}${d}`, row.rate_per_unit);
    }
  } else {
    const rows = KeyRateRows.safeParse(raw);
    if (!rows.success) throw unexpected();
    for (const row of rows.data) {
      if (row.id_api === binding.code && row.value !== null) days.set(row.dt, row.value);
    }
  }

  const sums = new Map<number, { sum: number; count: number }>();
  for (const [day, value] of days) {
    if (day < start || day > end) continue;
    const year = Number(day.slice(0, 4));
    const total = sums.get(year) ?? { sum: 0, count: 0 };
    sums.set(year, { sum: total.sum + value, count: total.count + 1 });
  }
  const values = new Map<number, { value: number; partial?: boolean }>();
  for (const [year, { sum, count }] of sums) {
    const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
    values.set(year, {
      value: Math.round((sum / count) * 10_000) / 10_000,
      partial: count < daysInYear,
    });
  }
  return fillYears(from, to, values);
}

function unexpected(): DataSourceError {
  return new DataSourceError('bad_response', 'Unexpected answer from the NBU.');
}
