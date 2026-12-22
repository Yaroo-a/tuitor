import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_SECURITY_POLICY,
  buildDevContentSecurityPolicy,
  contentSecurityPolicyForUrl,
  createDevCspNonceSource,
  devServerOrigin,
  generateCspNonce,
  isAppUrl,
  isDevServerUrl,
  isInsideDir,
  isPermissionAllowed,
  isPermissionRequestAllowed,
  isRequestAllowed,
} from './security.js';

const prod = { devOrigin: null };
const dev = { devOrigin: 'http://localhost:5173' };

describe('CONTENT_SECURITY_POLICY', () => {
  it('has no remote source and no unsafe script', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:|wss?:|\*/);
    const script = CONTENT_SECURITY_POLICY.split('; ').find((d) => d.startsWith('script-src'));
    expect(script).toBe("script-src 'self'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'none'");
  });

  it('lets Excalidraw load local fonts and blob/data images', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("font-src 'self' data: blob:");
    expect(CONTENT_SECURITY_POLICY).toContain("img-src 'self' data: blob:");
  });

  it('the renderer <meta> CSP (if any) has no http(s) source either', () => {
    const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
    const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html);
    if (meta) expect(meta[1]).not.toMatch(/https?:|wss?:|\*/);
  });
});

describe('dev CSP', () => {
  it('allows only the exact loopback dev origin and optional nonce without unsafe-inline in script-src', () => {
    const devCsp = buildDevContentSecurityPolicy('http://localhost:5173');
    const devScript = devCsp.split('; ').find((d) => d.startsWith('script-src'));
    expect(devScript).toBe("script-src 'self' http://localhost:5173");
    expect(devScript).not.toContain("'unsafe-inline'");
    expect(devCsp).toContain(
      "connect-src 'self' data: blob: http://localhost:5173 ws://localhost:5173",
    );
    expect(devCsp).not.toMatch(/https:|wss:|esm\.sh|\*/);
    expect(devCsp).toContain("object-src 'none'");

    const nonceCsp = buildDevContentSecurityPolicy('http://localhost:5173', 'AbCdEf0123456789+/');
    const nonceScript = nonceCsp.split('; ').find((d) => d.startsWith('script-src'));
    expect(nonceScript).toBe("script-src 'self' http://localhost:5173 'nonce-AbCdEf0123456789+/'");
    expect(nonceScript).not.toContain("'unsafe-inline'");

    expect(() => buildDevContentSecurityPolicy('https://localhost:5173')).toThrow();
    expect(() => buildDevContentSecurityPolicy('http://example.com:5173')).toThrow();
    expect(() => buildDevContentSecurityPolicy('http://localhost:5173', 'bad nonce;')).toThrow();
  });

  it('generates distinct cryptographic nonces per page load and reuses a nonce for subresources', () => {
    const first = generateCspNonce();
    const second = generateCspNonce();
    expect(first).not.toBe(second);
    expect(buildDevContentSecurityPolicy('http://localhost:5173', first)).toContain(
      `'nonce-${first}'`,
    );

    const source = createDevCspNonceSource();
    const load1Main = source.nextForRequest(1, 'mainFrame');
    const load1Script = source.nextForRequest(1, 'script');
    const load2Main = source.nextForRequest(1, 'mainFrame');
    expect(load1Script).toBe(load1Main);
    expect(load2Main).not.toBe(load1Main);

    source.delete(1);
    const load3 = source.nextForRequest(1, 'script');
    expect(load3).not.toBe(load2Main);
  });

  it('uses dev CSP only for matching devOrigin URLs and keeps prod CSP everywhere else', () => {
    expect(isDevServerUrl('http://localhost:5173/index.html', dev)).toBe(true);
    expect(isDevServerUrl('http://localhost:9999/index.html', dev)).toBe(false);
    expect(isDevServerUrl('http://localhost:5173/index.html', prod)).toBe(false);
    expect(isDevServerUrl('not a url', dev)).toBe(false);

    expect(contentSecurityPolicyForUrl('file:///app/out/renderer/index.html', prod)).toBe(
      CONTENT_SECURITY_POLICY,
    );
    expect(contentSecurityPolicyForUrl('http://localhost:5173/', prod)).toBe(
      CONTENT_SECURITY_POLICY,
    );
    const nonce = 'AbCdEf0123456789+/';
    expect(contentSecurityPolicyForUrl('http://localhost:5173/index.html', dev, nonce)).toBe(
      buildDevContentSecurityPolicy('http://localhost:5173', nonce),
    );
    expect(contentSecurityPolicyForUrl('http://localhost:9999/', dev, nonce)).toBe(
      CONTENT_SECURITY_POLICY,
    );
    expect(contentSecurityPolicyForUrl('file:///app/out/renderer/index.html', dev, nonce)).toBe(
      CONTENT_SECURITY_POLICY,
    );
  });
});

describe('devServerOrigin', () => {
  it('accepts only http on loopback', () => {
    expect(devServerOrigin('http://localhost:5173/')).toBe('http://localhost:5173');
    expect(devServerOrigin('http://127.0.0.1:5174/index.html')).toBe('http://127.0.0.1:5174');
    expect(devServerOrigin('https://localhost:5173')).toBeNull();
    expect(devServerOrigin('http://example.com:5173')).toBeNull();
    expect(devServerOrigin('http://localhost.example.com')).toBeNull();
    expect(devServerOrigin('not a url')).toBeNull();
    expect(devServerOrigin(undefined)).toBeNull();
  });
});

describe('isRequestAllowed', () => {
  it('allows only local schemes in production', () => {
    expect(isRequestAllowed('file:///app/out/renderer/index.html', prod)).toBe(true);
    expect(isRequestAllowed('data:image/png;base64,AAAA', prod)).toBe(true);
    expect(isRequestAllowed('blob:file:///1234', prod)).toBe(true);
    for (const url of [
      'https://esm.sh/@excalidraw/excalidraw/fonts/Xiaolai.woff2',
      'http://localhost:5173/',
      'ws://localhost:5173/',
      'wss://example.com/',
      'ftp://example.com/',
      'chrome-extension://abc/x.js',
      'garbage',
    ]) {
      expect(isRequestAllowed(url, prod), url).toBe(false);
    }
  });

  it('in dev additionally allows the dev server and its HMR socket only', () => {
    expect(isRequestAllowed('http://localhost:5173/src/main.ts', dev)).toBe(true);
    expect(isRequestAllowed('ws://localhost:5173/?token=x', dev)).toBe(true);
    expect(isRequestAllowed('http://localhost:5174/', dev)).toBe(false);
    expect(isRequestAllowed('https://localhost:5173/', dev)).toBe(false);
    expect(isRequestAllowed('https://esm.sh/x', dev)).toBe(false);
  });
});

describe('isAppUrl / isInsideDir', () => {
  const dir = resolve('/app/out/renderer');

  it('accepts files under the renderer directory only', () => {
    expect(isAppUrl(pathToFileURL(join(dir, 'index.html')).href, dir, prod)).toBe(true);
    expect(isAppUrl(pathToFileURL(join(dir, 'fonts/Excalifont/a.woff2')).href, dir, prod)).toBe(
      true,
    );
    expect(isAppUrl(pathToFileURL(resolve('/app/out/main/index.js')).href, dir, prod)).toBe(false);
    expect(isAppUrl('file:///etc/passwd', dir, prod)).toBe(false);
    // Not convertible to a path on this OS (remote host on POSIX, no drive on Windows).
    expect(isAppUrl('file://evil.example/share/index.html', dir, prod)).toBe(false);
    expect(isAppUrl(`${pathToFileURL(dir).href}/../main/index.js`, dir, prod)).toBe(false);
  });

  it('accepts the dev server only in dev', () => {
    expect(isAppUrl('http://localhost:5173/', dir, dev)).toBe(true);
    expect(isAppUrl('http://localhost:5173/', dir, prod)).toBe(false);
    expect(isAppUrl('http://localhost:9999/', dir, dev)).toBe(false);
    expect(isAppUrl('about:blank', dir, dev)).toBe(false);
  });

  it('isInsideDir rejects prefix tricks', () => {
    expect(isInsideDir('/app/out/renderer', '/app/out/renderer')).toBe(true);
    expect(isInsideDir('/app/out/renderer-evil/x', '/app/out/renderer')).toBe(false);
    expect(isInsideDir('/app/out/renderer/../x', '/app/out/renderer')).toBe(false);
  });
});

describe('isPermissionAllowed', () => {
  it('denies media (no voice) and everything but clipboard writes', () => {
    expect(isPermissionAllowed('clipboard-sanitized-write')).toBe(true);
    for (const p of ['media', 'microphone', 'geolocation', 'notifications', 'clipboard-read']) {
      expect(isPermissionAllowed(p), p).toBe(false);
    }
  });
});

describe('isPermissionRequestAllowed (origin check, SHELL-03)', () => {
  const rendererDir = process.platform === 'win32' ? 'C:\\app\\out\\renderer' : '/app/out/renderer';
  const appPage =
    process.platform === 'win32'
      ? 'file:///C:/app/out/renderer/index.html'
      : 'file:///app/out/renderer/index.html';
  const clip = 'clipboard-sanitized-write';

  it('allows the allowlisted permission only for the app top-level page', () => {
    expect(
      isPermissionRequestAllowed(
        clip,
        { requestingUrl: appPage, isMainFrame: true },
        rendererDir,
        prod,
      ),
    ).toBe(true);
    expect(
      isPermissionRequestAllowed(
        clip,
        { requestingUrl: appPage, isMainFrame: undefined },
        rendererDir,
        prod,
      ),
    ).toBe(true);
  });

  it('denies sub-frames, foreign/opaque origins, a missing URL, and non-allowlisted permissions', () => {
    const cases: [string, string | undefined, boolean | undefined][] = [
      [clip, appPage, false],
      [clip, 'https://example.invalid/', true],
      [clip, 'file:///etc/passwd', true],
      [clip, 'data:text/html,x', true],
      [clip, 'blob:file:///x', true],
      [clip, undefined, true],
      [clip, '', true],
      ['media', appPage, true],
      ['notifications', appPage, true],
    ];
    for (const [permission, requestingUrl, isMainFrame] of cases) {
      expect(
        isPermissionRequestAllowed(permission, { requestingUrl, isMainFrame }, rendererDir, prod),
        `${permission} ${String(requestingUrl)} ${String(isMainFrame)}`,
      ).toBe(false);
    }
  });

  it('accepts the dev server origin only in dev', () => {
    const url = 'http://localhost:5173/';
    expect(
      isPermissionRequestAllowed(clip, { requestingUrl: url, isMainFrame: true }, rendererDir, dev),
    ).toBe(true);
    expect(
      isPermissionRequestAllowed(
        clip,
        { requestingUrl: url, isMainFrame: true },
        rendererDir,
        prod,
      ),
    ).toBe(false);
  });
});
