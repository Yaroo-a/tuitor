import type { SeriesPoint } from './series.js';

/** One point per year of the range; years without a value stay `null`. */
export function fillYears(
  from: number,
  to: number,
  values: ReadonlyMap<number, { value: number; partial?: boolean }>,
): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  for (let year = from; year <= to; year += 1) {
    const found = values.get(year);
    points.push({
      period: String(year),
      value: found?.value ?? null,
      ...(found?.partial ? { partial: true as const } : {}),
    });
  }
  return points;
}
