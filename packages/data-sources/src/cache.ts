// Series cache: the `series_cache` table of the app database (migration 0001), or memory.
import { SeriesCacheRow } from '@tutor/contracts';
import { z } from 'zod';
import { SeriesPoint } from './series.js';

export interface SeriesKey {
  source: SeriesCacheRow['source'];
  code: string;
  country: string;
  from: number;
  to: number;
}

export interface CachedSeries {
  points: SeriesPoint[];
  unit: string;
  attribution: string;
  fetchedAt: string;
  expiresAt: string;
}

export interface SeriesStore {
  get(key: SeriesKey): CachedSeries | undefined;
  put(key: SeriesKey, value: CachedSeries): void;
}

export class MemorySeriesStore implements SeriesStore {
  private readonly entries = new Map<string, CachedSeries>();

  get(key: SeriesKey): CachedSeries | undefined {
    return this.entries.get(JSON.stringify(key));
  }

  put(key: SeriesKey, value: CachedSeries): void {
    this.entries.set(JSON.stringify(key), value);
  }
}

/** The part of a `better-sqlite3` database (`openDatabase()` of @tutor/storage) used here. */
export interface SqlDatabase {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
}

const Points = z.array(SeriesPoint);

/** Checks shape and semantics of cached points for `[from, to]`. */
export function validCachedPoints(
  json: unknown,
  from: number,
  to: number,
): SeriesPoint[] | undefined {
  const parsed = Points.safeParse(json);
  if (!parsed.success || parsed.data.length === 0) return undefined;
  const seen = new Set<number>();
  for (const point of parsed.data) {
    const year = Number(point.period);
    if (year < from || year > to || seen.has(year)) return undefined;
    if (point.value !== null && !Number.isFinite(point.value)) return undefined;
    seen.add(year);
  }
  return parsed.data;
}

export class SqliteSeriesStore implements SeriesStore {
  constructor(private readonly db: SqlDatabase) {}

  get(key: SeriesKey): CachedSeries | undefined {
    const raw = this.db
      .prepare(
        `SELECT * FROM series_cache
         WHERE source = ? AND series_code = ? AND country = ? AND year_from = ? AND year_to = ?`,
      )
      .get(key.source, key.code, key.country, key.from, key.to);
    const row = SeriesCacheRow.safeParse(raw);
    if (!row.success || row.data.expires_at === null || row.data.unit === null) return undefined;
    let json: unknown;
    try {
      json = JSON.parse(row.data.points_json);
    } catch {
      return undefined;
    }
    const points = validCachedPoints(json, key.from, key.to);
    if (!points) return undefined;
    return {
      points,
      unit: row.data.unit,
      attribution: row.data.attribution,
      fetchedAt: row.data.fetched_at,
      expiresAt: row.data.expires_at,
    };
  }

  put(key: SeriesKey, value: CachedSeries): void {
    this.db
      .prepare(
        `INSERT INTO series_cache
           (source, series_code, country, year_from, year_to, unit, attribution, points_json,
            fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, series_code, country, year_from, year_to) DO UPDATE SET
           unit = excluded.unit,
           attribution = excluded.attribution,
           points_json = excluded.points_json,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`,
      )
      .run(
        key.source,
        key.code,
        key.country,
        key.from,
        key.to,
        value.unit,
        value.attribution,
        JSON.stringify(value.points),
        value.fetchedAt,
        value.expiresAt,
      );
  }
}
