import { describe, expect, it } from 'vitest';
import { FreeImageView, ImageDataResponse, Series } from './data.js';
import { parseIpcRequest, parseIpcResponse } from './ipc.js';

const TS = '2026-12-29T10:00:00.000Z';
const text = { uk: 'Інфляція', en: 'Inflation' };
const series: Series = {
  indicator: 'inflation',
  country: 'UA',
  years: [2022, 2024],
  frequency: 'annual',
  title: text,
  unit: { uk: '%', en: '%' },
  note: text,
  source: {
    id: 'worldbank',
    name: 'World Bank',
    code: 'FP.CPI.TOTL.ZG',
    url: 'https://data.example.org/indicator/FP.CPI.TOTL.ZG?locations=UA',
  },
  points: [
    { period: '2022', value: 20.2 },
    { period: '2023', value: null },
    { period: '2024', value: 6.5, partial: true },
  ],
  fetchedAt: TS,
  stale: false,
};
const image: FreeImageView = {
  imageId: 'img-1',
  title: 'File:Market.jpg',
  width: 1280,
  height: 800,
  author: null,
  license: { name: 'CC0', url: null },
  sourceUrl: 'https://commons.example.org/wiki/File:Market.jpg',
  attribution: 'Market, CC0',
};

describe('data:series', () => {
  it('takes a board element as is and keeps gaps', () => {
    const element = { series: 'inflation', country: 'UA', years: [2022, 2024] };
    expect(parseIpcRequest('data:series', element).ok).toBe(true);
    expect(parseIpcRequest('data:series', { ...element, source: 'nbu' }).ok).toBe(true);
    expect(parseIpcRequest('data:series', { ...element, years: [2024, 2022] }).ok).toBe(false);
    const answer = { status: 'ok', series };
    expect(parseIpcResponse('data:series', answer)).toEqual({ ok: true, data: answer });
  });

  it('refuses a missing, a double or a misplaced year', () => {
    const [a, b, c] = series.points;
    for (const points of [
      [a, c],
      [a, b, b],
      [b, a, c],
      [a, b, c, { period: '2025', value: 1 }],
    ]) {
      expect(Series.safeParse({ ...series, points }).success).toBe(false);
    }
  });

  it('never carries a key', () => {
    const at = (url: string) =>
      Series.safeParse({ ...series, source: { ...series.source, url } }).success;
    expect(at('https://fred.example.org/series/UNRATE')).toBe(true);
    expect(at('https://fred.example.org/obs?id=UNRATE&api_key=abc')).toBe(false);
    expect(at('https://fred.example.org/obs?API_KEY=abc')).toBe(false);
    expect(at('https://key@fred.example.org/')).toBe(false);
    expect(at('http://fred.example.org/')).toBe(false);
    for (const extra of [{ apiKey: 'abc' }, { message: 'bad key abc' }]) {
      const answer = { status: 'error', code: 'invalid_api_key', ...extra };
      expect(parseIpcResponse('data:series', answer).ok).toBe(false);
    }
    const element = { series: 'inflation', country: 'UA', years: [2022, 2024], apiKey: 'abc' };
    expect(parseIpcRequest('data:series', element).ok).toBe(false);
  });
});

describe('images', () => {
  it('are found by words and loaded by an id, never by an address', () => {
    const found = { status: 'ok', images: [image], stale: false };
    expect(parseIpcResponse('data:image-search', found)).toEqual({ ok: true, data: found });
    expect(parseIpcRequest('data:image', { imageId: 'img-1' }).ok).toBe(true);
    expect(parseIpcRequest('data:image', { url: 'https://example.org/a.png' }).ok).toBe(false);
    expect(parseIpcRequest('data:image', { imageId: 'https://example.org/a.png' }).ok).toBe(false);
  });

  it('always have an attribution and safe links', () => {
    expect(FreeImageView.safeParse({ ...image, attribution: '' }).success).toBe(false);
    expect(FreeImageView.safeParse({ ...image, sourceUrl: 'javascript:alert(1)' }).success).toBe(
      false,
    );
    const license = { name: 'CC0', url: 'file:///etc/passwd' };
    expect(FreeImageView.safeParse({ ...image, license }).success).toBe(false);
  });

  it('come as a raster, not as SVG', () => {
    const answer = { status: 'ok', mimeType: 'image/png', data: 'iVBORw0KGgo=' };
    expect(ImageDataResponse.safeParse(answer).success).toBe(true);
    expect(ImageDataResponse.safeParse({ ...answer, mimeType: 'image/svg+xml' }).success).toBe(
      false,
    );
  });
});
