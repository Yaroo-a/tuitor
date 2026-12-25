// @live: real requests, never in CI. Run by hand: TUTOR_LIVE=1 pnpm --filter @tutor/data-sources test
import { describe, expect, it } from 'vitest';
import { createDataSources } from './index.js';

describe.skipIf(!process.env.TUTOR_LIVE)('@live public APIs', { timeout: 120_000 }, () => {
  const data = createDataSources();

  it.each([
    ['inflation', 'UA'],
    ['gdp', 'US'],
    ['unemployment', 'EU'],
    ['exchange_rate', 'UA'],
    ['policy_rate', 'UA'],
  ])('%s %s', async (series, country) => {
    const result = await data.getSeries({ series, country, years: [2020, 2023] });
    expect(result.points.every((p) => p.value !== null)).toBe(true);
  });

  it('finds and downloads a free image', async () => {
    const { images } = await data.searchImages('supply and demand');
    expect(images.length).toBeGreaterThan(0);
    expect((await data.downloadImage(images[0]!)).data.byteLength).toBeGreaterThan(0);
  });
});
