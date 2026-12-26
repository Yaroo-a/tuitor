import { describe, expect, it } from 'vitest';
import { createDataSources } from './index.js';
import { fakeHttp, fixture, json } from './test-helpers.js';
import { toFreeImage } from './wikimedia/index.js';
import { plainText } from './wikimedia/text.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const titles = () => fixture('commons-titles.json');

const value = (v: string) => ({ value: v });
const info = (patch: object = {}, meta: object = {}) => ({
  url: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Chart.png',
  thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Chart.png/1280px-Chart.png',
  descriptionurl: 'https://commons.wikimedia.org/wiki/File:Chart.png',
  mime: 'image/png',
  width: 2000,
  height: 1000,
  thumbwidth: 1280,
  thumbheight: 640,
  ...patch,
  extmetadata: {
    License: value('cc-by-sa-4.0'),
    LicenseShortName: value('CC BY-SA 4.0'),
    Artist: value('Ann'),
    ...meta,
  },
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const file = (bytes: Uint8Array | string) =>
  new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'image/png' } });

describe('Commons search (recorded)', () => {
  it('returns raster files with author, licence and link as plain text', async () => {
    const http = fakeHttp(() => json(titles()));
    const data = createDataSources({ http, now: () => NOW });
    const { images, stale } = await data.searchImages('supply and demand');
    expect(stale).toBe(false);
    expect(images).toHaveLength(4);
    expect(JSON.stringify(images)).not.toMatch(/<|utm_|display/);

    const [chart, equilibrium, , keynes] = images;
    expect(chart).toMatchObject({
      title: 'Supply-and-demand',
      author: 'Paweł Zdziarski (faxe), Astarot',
      license: { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Supply-and-demand.svg',
      width: 1280,
    });
    // an SVG is served only as its PNG preview
    expect(chart!.url).toMatch(/\.svg\/1280px-Supply-and-demand\.svg\.png$/);
    expect(chart!.attribution).toContain('CC BY-SA 3.0');
    expect(chart!.attribution).toContain('Paweł Zdziarski');
    expect(equilibrium!.author).toBe('SilverStar at English Wikipedia');
    // a small original is not upscaled, whatever `thumbwidth` claims
    expect(keynes).toMatchObject({ width: 289, height: 300, author: 'Unknown author' });
  });

  it('keeps the search ranking of a real search answer', async () => {
    const data = createDataSources({ http: fakeHttp(() => json(fixture('commons-search.json'))) });
    const { images } = await data.searchImages('Adam Smith portrait');
    expect(images).toHaveLength(6);
    expect(images[0]!.title).toContain('Google Art Project');
    expect(images[1]!.title).toBe('Adam Smith The Muir portrait');
  });

  it('sends the query only as a search parameter', async () => {
    const http = fakeHttp(() => json({ batchcomplete: true }));
    const data = createDataSources({ http });
    const query = 'https://evil.example/?a=1&action=delete#x';
    expect((await data.searchImages(query)).images).toEqual([]);
    const url = http.calls[0]!;
    expect(url.origin + url.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    expect(url.searchParams.get('gsrsearch')).toBe(query);
    expect(url.searchParams.getAll('action')).toEqual(['query']);
    await expect(data.searchImages('  ')).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('caches, merges and serves an old copy offline', async () => {
    const clock = { now: NOW.getTime() };
    let down = false;
    const http = fakeHttp(() => {
      if (down) throw new TypeError('fetch failed');
      return json(titles());
    });
    const data = createDataSources({ http, now: () => new Date(clock.now) });
    await Promise.all([data.searchImages('smith'), data.searchImages('smith')]);
    await data.searchImages('smith');
    expect(http.calls).toHaveLength(1);
    down = true;
    clock.now += 48 * 60 * 60 * 1000;
    const old = await data.searchImages('smith');
    expect(old).toMatchObject({ stale: true, fetchedAt: NOW.toISOString() });
    expect(old.images).toHaveLength(4);
  });

  it('treats a recorded "too busy" answer as retry later, not as no results', async () => {
    const http = fakeHttp(() => json(fixture('commons-busy.json')));
    const data = createDataSources({ http });
    await expect(data.searchImages('smith')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(http.calls).toHaveLength(3);
  });
});

describe('licence and file filter', () => {
  it('accepts a normal free file', () => {
    expect(toFreeImage('File:Chart.png', info())?.license.name).toBe('CC BY-SA 4.0');
    expect(toFreeImage('File:Chart.png', info({}, { License: value('cc0') }))).toBeDefined();
  });

  it.each<[string, object, object]>([
    ['no licence', {}, { License: undefined }],
    ['an unknown licence', {}, { License: value('gfdl') }],
    ['non-commercial', {}, { License: value('cc-by-nc-4.0') }],
    ['no derivatives', {}, { License: value('cc-by-nd-4.0') }],
    ['a contradicting label', {}, { LicenseShortName: value('CC BY-NC-SA 4.0') }],
    ['the non-free flag', {}, { NonFree: value('true') }],
    ['BY without an author', {}, { Artist: value('<span></span>') }],
    ['TIFF', { mime: 'image/tiff' }, {}],
    ['PDF', { mime: 'application/pdf' }, {}],
    [
      'SVG source',
      {
        mime: 'image/svg+xml',
        thumburl: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Chart.svg',
      },
      {},
    ],
    ['a foreign host', { thumburl: 'https://evil.example/wikipedia/commons/a.png' }, {}],
    ['a huge picture', { thumbheight: 20_000 }, {}],
    ['a tiny picture', { thumbheight: 20 }, {}],
    ['a foreign file page', { descriptionurl: 'javascript:alert(1)' }, {}],
  ])('rejects %s', (_name, patch, meta) => {
    expect(toFreeImage('File:Chart.png', info(patch, meta))).toBeUndefined();
  });

  it('rejects a file without metadata', () => {
    expect(toFreeImage('File:Chart.png', { ...info(), extmetadata: undefined })).toBeUndefined();
  });

  it.each([
    'Non-free',
    'non free',
    'Nonfree',
    'non_free',
    'Non\u2011free',
    'Non\u2010free',
    'Non\u2013free',
    'Non\u00a0free',
    'nOn\u2011FrEe',
    'Fair use',
    'Fair-use',
    'Non-commercial',
    'NonCommercial',
    'Non commercial',
    'Non_commercial',
    'No derivatives',
    'NoDerivatives',
    'No-Derivs',
    'no_derivs',
    'CC BY-NC',
    'CC BY ND',
  ])('rejects contradicting label %s even with a free code', (label) => {
    expect(
      toFreeImage('File:Chart.png', info({}, { LicenseShortName: value(label) })),
    ).toBeUndefined();
  });

  it.each<[string, string]>([
    ['cc-by-sa-4.0', 'CC BY-SA 4.0'],
    ['cc-by-sa-3.0', 'CC BY-SA 3.0'],
    ['cc-by-4.0', 'CC BY 4.0'],
    ['cc0', 'CC0'],
    ['cc0', 'CC0 1.0'],
    ['pd', 'Public domain'],
    ['pd', 'PD-old-100'],
  ])('accepts free code %s with label %s', (code, label) => {
    expect(
      toFreeImage(
        'File:Chart.png',
        info({}, { License: value(code), LicenseShortName: value(label) }),
      ),
    ).toBeDefined();
  });

  it.each([
    'https://upload.wikimedia.org/wikipedia/en/a/aa/Chart.png',
    'https://thumb.wikimedia.org/wikipedia/en/thumb/a/aa/Chart.png/1280px-Chart.png',
    'https://upload.wikimedia.org/other/Chart.png',
  ])('rejects allowed host outside commons path prefix %s', (thumburl) => {
    expect(toFreeImage('File:Chart.png', info({ thumburl }))).toBeUndefined();
  });
});

describe('plainText', () => {
  it('leaves no markup, also from encoded input', () => {
    const dirty =
      '<a href="x" onclick="y()">Ann</a> &amp; <script>steal()</script>&lt;img src=x onerror=1&gt;\u202e';
    const clean = plainText(dirty);
    expect(clean).toBe('Ann & img src=x onerror=1');
    expect(clean).not.toMatch(/[<>]|steal|onclick/);
  });

  it('keeps unknown and prototype HTML entities as literal text without tags', () => {
    const dirty = '&constructor; &toString; &__proto__; &nosuch; <b>Ann</b>';
    expect(plainText(dirty)).toBe('&constructor; &toString; &__proto__; &nosuch; Ann');
    const image = toFreeImage('File:Chart.png', info({}, { Artist: value(dirty) }));
    expect(image?.attribution).toContain('&constructor;');
    expect(image?.attribution).not.toMatch(/[<>]|function\s+Object/);
  });
});

describe('image download', () => {
  const image = toFreeImage('File:Chart.png', info())!;

  it('returns bytes recognised by their content', async () => {
    const data = createDataSources({ http: fakeHttp(() => file(PNG)) });
    await expect(data.downloadImage(image)).resolves.toEqual({ mimeType: 'image/png', data: PNG });
  });

  it('refuses SVG or HTML whatever the header says', async () => {
    const data = createDataSources({ http: fakeHttp(() => file('<svg onload="x()"/>')) });
    await expect(data.downloadImage(image)).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('refuses foreign addresses and oversized files', async () => {
    const http = fakeHttp(() => file(new Uint8Array(5_000_001)));
    const data = createDataSources({ http });
    for (const url of ['https://bank.gov.ua/a.png', 'https://evil.example/a.png', 'nonsense']) {
      await expect(data.downloadImage({ ...image, url })).rejects.toMatchObject({
        code: 'blocked_url',
      });
    }
    expect(http.calls).toHaveLength(0);
    await expect(data.downloadImage(image)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses allowed hosts outside the commons path prefix', async () => {
    const http = fakeHttp(() => file(PNG));
    const data = createDataSources({ http });
    for (const url of [
      'https://upload.wikimedia.org/wikipedia/en/a/aa/Chart.png',
      'https://thumb.wikimedia.org/wikipedia/en/thumb/a/aa/Chart.png/1280px-Chart.png',
      'https://upload.wikimedia.org/other/Chart.png',
    ]) {
      await expect(data.downloadImage({ ...image, url })).rejects.toMatchObject({
        code: 'blocked_url',
      });
    }
    expect(http.calls).toHaveLength(0);
  });
});
