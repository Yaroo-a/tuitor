// The renderer <meta> CSP must say the same as the header main sets (apps/desktop/src/main/
// security.ts): two policies intersect, so a stricter meta would silently break the board
// (Excalidraw needs blob: images). Static check over the two files (no Electron here).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const desktop = new URL('../../../apps/desktop/src/', import.meta.url);
const html = readFileSync(new URL('renderer/index.html', desktop), 'utf8');
const security = readFileSync(new URL('main/security.ts', desktop), 'utf8');

const metaCsp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
const arrayBody = /CONTENT_SECURITY_POLICY = \[([\s\S]*?)\]\.join/.exec(security)?.[1] ?? '';
const mainCsp = [...arrayBody.matchAll(/^\s*(["'])(.+)\1,$/gm)].map((m) => m[2]).join('; ');

describe('renderer CSP', () => {
  it('<meta> equals the header from main', () => {
    expect(metaCsp).toBeTruthy();
    expect(mainCsp).toContain("default-src 'self'");
    const directives = (csp: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .sort();
    expect(directives(metaCsp ?? '')).toEqual(directives(mainCsp));
  });

  it('allows blob: images for Excalidraw, no remote sources, no unsafe-inline scripts', () => {
    expect(metaCsp).toMatch(/img-src [^;]*blob:/);
    expect(metaCsp).not.toMatch(/https?:/);
    const scriptSrc = /script-src ([^;]+)/.exec(metaCsp ?? '')?.[1] ?? '';
    expect(scriptSrc).toBe("'self'");
  });
});
