import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_SECURITY_POLICY,
  devServerOrigin,
  isAppUrl,
  isInsideDir,
  isPermissionAllowed,
  isRequestAllowed,
} from './security.js';

const prod = { devOrigin: null };
const dev = { devOrigin: 'http://localhost:5173' };

describe('CONTENT_SECURITY_POLICY', () => {
  it('has no remote source and no unsafe script', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:|wss?:|\*/);
    const script = CONTENT_SECURITY_POLICY.split('; ').find((d) => d.startsWith('script-src'));
    expect(script).toBe("script-src 'self'");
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
