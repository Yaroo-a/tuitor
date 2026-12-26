import { describe, expect, it } from 'vitest';
import { DataSourceError } from './errors.js';
import { httpGet } from './http.js';
import { fakeHttp, json } from './test-helpers.js';

const url = new URL('https://api.worldbank.org/v2/x');
const get = (http: ReturnType<typeof fakeHttp>, patch: object = {}) =>
  httpGet({ url, maxBytes: 100, ...patch }, http);

describe('httpGet', () => {
  it.each([
    'http://api.worldbank.org/v2/x',
    'https://example.com/v2/x',
    'https://api.worldbank.org.example.com/x',
    'https://api.worldbank.org:8443/x',
    'https://user:pass@api.worldbank.org/x',
    'file:///etc/passwd',
  ])('refuses %s before any request', async (address) => {
    const http = fakeHttp(() => json('{}'));
    await expect(get(http, { url: new URL(address) })).rejects.toMatchObject({
      code: 'blocked_url',
    });
    expect(http.calls).toHaveLength(0);
  });

  it('checks every redirect', async () => {
    const away = fakeHttp(() => json('', 302, { location: 'https://evil.example/x' }));
    await expect(get(away)).rejects.toMatchObject({ code: 'blocked_url' });
    expect(away.calls).toHaveLength(1);
    expect(away.inits[0]!.redirect).toBe('manual');

    const near = fakeHttp((u) =>
      u.pathname === '/v2/x' ? json('', 301, { location: '/v2/y' }) : json('{}'),
    );
    await expect(get(near)).resolves.toMatchObject({ status: 200 });
    expect(near.calls[1]!.pathname).toBe('/v2/y');

    const loop = fakeHttp(() => json('', 302, { location: '/v2/x' }));
    await expect(get(loop, { retries: 0 })).rejects.toMatchObject({ code: 'upstream_error' });
    expect(loop.calls).toHaveLength(4);
  });

  it('refuses cross-host redirects without leaking URL or key', async () => {
    const dummyKey = 'DUMMY_FRED_KEY_000000';
    const fredUrl = new URL(
      `https://api.stlouisfed.org/fred/series/observations?api_key=${dummyKey}`,
    );
    const cross = fakeHttp(() =>
      json('', 302, { location: `https://api.worldbank.org/v2/x?api_key=${dummyKey}` }),
    );
    const error = await get(cross, { url: fredUrl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DataSourceError);
    expect((error as DataSourceError).code).toBe('upstream_error');
    expect(cross.calls).toHaveLength(1);
    const shown = `${String(error)} ${JSON.stringify(error)}`;
    expect(shown).not.toContain(dummyKey);
    expect(shown).not.toContain('api.worldbank.org');
    expect(shown).not.toContain('api.stlouisfed.org');
    expect((error as Error).cause).toBeUndefined();

    const wiki = fakeHttp(() =>
      json('', 302, { location: 'https://thumb.wikimedia.org/wikipedia/commons/a/aa/Chart.png' }),
    );
    const wikiUrl = new URL('https://upload.wikimedia.org/wikipedia/commons/a/aa/Chart.png');
    await expect(get(wiki, { url: wikiUrl })).rejects.toMatchObject({ code: 'upstream_error' });
    expect(wiki.calls).toHaveLength(1);
  });

  it('limits the response size, declared or not', async () => {
    const big = 'x'.repeat(101);
    const headerSets: Record<string, string>[] = [{}, { 'content-length': '101' }];
    for (const headers of headerSets) {
      const http = fakeHttp(() => json(big, 200, headers));
      await expect(get(http)).rejects.toMatchObject({ code: 'too_large' });
      expect(http.calls).toHaveLength(1);
    }
  });

  it('retries politely and gives up', async () => {
    const down = fakeHttp(() => json('', 503));
    await expect(get(down)).rejects.toMatchObject({ code: 'upstream_error' });
    expect(down.calls).toHaveLength(3);
    expect(down.waits).toEqual([500, 1500]);

    const slow = fakeHttp(() => json('', 429, { 'retry-after': '2' }));
    await expect(get(slow)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(slow.waits).toEqual([2000, 2000]);

    const later = fakeHttp(() => json('', 429, { 'retry-after': '3600' }));
    await expect(get(later)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(later.calls).toHaveLength(1);

    const missing = fakeHttp(() => json('', 404));
    await expect(get(missing)).resolves.toMatchObject({ status: 404 });
    expect(missing.calls).toHaveLength(1);
  });

  it('times out', async () => {
    const hanging = fakeHttp(
      (_u, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('timeout')));
        }),
    );
    await expect(get(hanging, { timeoutMs: 10, retries: 0 })).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('does nothing for a cancelled caller', async () => {
    const http = fakeHttp(() => json('{}'));
    await expect(get(http, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(http.calls).toHaveLength(0);
  });
});
