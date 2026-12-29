import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { COLOR_NAME_GLOBAL, PEN_PALETTE } from './pen-colors';
import {
  EXCLUDED_FONTS,
  REMOTE_FONT_ORIGIN,
  excalidrawAssets,
  excalidrawFontsDir,
  patchColorNames,
  patchStrokePicks,
  patchStrokeWidths,
  stripRemoteFontFallback,
} from '../vite/assets.mjs';

describe('excalidrawAssets (local fonts, QUESTIONS п.19)', () => {
  const out = mkdtempSync(join(tmpdir(), 'board-fonts-'));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it('copies Excalidraw fonts next to the build without Xiaolai (CJK)', () => {
    const plugin = excalidrawAssets() as unknown as {
      configResolved: (c: { build: { outDir: string } }) => void;
      closeBundle: () => void;
      config: () => { define: Record<string, string> };
    };
    plugin.configResolved({ build: { outDir: out } });
    plugin.closeBundle();
    const shipped = readdirSync(join(out, 'fonts'));
    expect(EXCLUDED_FONTS).toContain('Xiaolai');
    expect(readdirSync(excalidrawFontsDir())).toContain('Xiaolai');
    expect(shipped).not.toContain('Xiaolai');
    for (const f of ['Excalifont', 'Virgil', 'Nunito', 'Assistant']) expect(shipped).toContain(f);
    expect(existsSync(join(out, 'fonts', 'Excalifont'))).toBe(true);
    expect(plugin.config().define['process.env.IS_PREACT']).toBe('"false"');
  });
});

describe('stripRemoteFontFallback (no esm.sh font loads, UI-01)', () => {
  /** Every JS file of the installed Excalidraw dist (dev and prod builds). */
  const dist = dirname(dirname(excalidrawFontsDir()));
  const files = ['prod', 'dev'].flatMap((sub) =>
    readdirSync(join(dist, sub))
      .filter((f) => f.endsWith('.js'))
      .map((f) => join(dist, sub, f)),
  );

  it('finds the fallback in the installed Excalidraw and removes every trace of it', () => {
    let patchedFiles = 0;
    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      const out = stripRemoteFontFallback(code, file);
      if (out === null) {
        expect(code).not.toContain(REMOTE_FONT_ORIGIN);
        continue;
      }
      patchedFiles++;
      expect(out).not.toContain('esm.sh');
      expect(out).not.toMatch(/\.push\([^)]*ASSETS_FALLBACK_URL/);
    }
    // One chunk in prod and one in dev define the font face class.
    expect(patchedFiles).toBe(2);
  });

  it('keeps the expression shape valid (minified and readable forms)', () => {
    const prod = 'r.push(new URL(n,o));return r.push(new URL(n,jn.ASSETS_FALLBACK_URL)),r}';
    expect(stripRemoteFontFallback(prod, 'x')).toBe('r.push(new URL(n,o));return void 0,r}');
    const dev = '    urls.push(new URL(assetUrl, _ExcalidrawFontFace.ASSETS_FALLBACK_URL));';
    expect(stripRemoteFontFallback(dev, 'x')).toBe('    void 0;');
    expect(stripRemoteFontFallback('const a = 1;', 'x')).toBeNull();
  });

  it('fails loudly on a fallback shape it does not know', () => {
    expect(() =>
      stripRemoteFontFallback('urls.push(fallback(F.ASSETS_FALLBACK_URL, u));', 'chunk.js'),
    ).toThrow(/unknown Excalidraw font fallback in chunk\.js/);
  });

  it('is wired into the build transform and the dev pre-bundle', () => {
    const plugin = excalidrawAssets() as unknown as {
      config: () => { optimizeDeps: { rolldownOptions: { plugins: { name: string }[] } } };
      transform: (code: string, id: string) => { code: string } | null;
    };
    const id = '/x/node_modules/@excalidraw/excalidraw/dist/prod/chunk.js';
    const out = plugin.transform('a.push(new URL(b,C.ASSETS_FALLBACK_URL))', id);
    expect(out?.code).toBe('void 0');
    expect(plugin.transform('a.push(new URL(b,C.ASSETS_FALLBACK_URL))', '/src/x.ts')).toBeNull();
    expect(plugin.config().optimizeDeps.rolldownOptions.plugins.map((p) => p.name)).toContain(
      'tutor-board-excalidraw-offline-fonts',
    );
  });
});

describe('patchStrokePicks (BOARD-18)', () => {
  const dist = dirname(dirname(excalidrawFontsDir()));
  const ours = JSON.stringify(Object.values(PEN_PALETTE));

  it.each(['prod', 'dev'])('replaces the five colours of the installed Excalidraw (%s)', (sub) => {
    const patched = readdirSync(join(dist, sub))
      .filter((f) => f.endsWith('.js'))
      .map((f) => patchStrokePicks(readFileSync(join(dist, sub, f), 'utf8')))
      .filter((code) => code !== null);
    expect(patched).toHaveLength(1);
    expect(patched[0]!.split(ours)).toHaveLength(2);
  });

  it('leaves the background colours alone', () => {
    const code = 'a=[P.black,P.red[i],P.green[i],P.blue[i],P.yellow[i]],b=[P.transparent,P.red[j]]';
    expect(patchStrokePicks(code)).toBe(`a=${ours},b=[P.transparent,P.red[j]]`);
    expect(patchStrokePicks('b=[P.transparent,P.red[j]]')).toBeNull();
  });
});

describe('patchColorNames (BOARD-18)', () => {
  const dist = dirname(dirname(excalidrawFontsDir()));

  it.each(['prod', 'dev'])('finds the colour buttons of the installed Excalidraw (%s)', (sub) => {
    const patched = readdirSync(join(dist, sub))
      .filter((f) => f.endsWith('.js'))
      .map((f) => patchColorNames(readFileSync(join(dist, sub, f), 'utf8')))
      .filter((code) => code !== null);
    expect(patched).toHaveLength(1);
    expect(patched[0]!.split(COLOR_NAME_GLOBAL)).toHaveLength(2);
  });
});

describe('patchStrokeWidths (BOARD-20)', () => {
  const dist = dirname(dirname(excalidrawFontsDir()));

  it.each(['prod', 'dev'])('finds the three widths in the installed Excalidraw (%s)', (sub) => {
    const patched = readdirSync(join(dist, sub))
      .filter((f) => f.endsWith('.js'))
      .map((f) => patchStrokeWidths(readFileSync(join(dist, sub, f), 'utf8')))
      .filter((code) => code !== null);
    expect(patched).toHaveLength(1);
    expect(patched[0]!.match(/__tutorStrokeWidths/g)).toHaveLength(3);
  });

  it('asks the board and falls back to the values of Excalidraw', () => {
    const code = patchStrokeWidths('return {thin:1,bold:2,extraBold:4}')!;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    const widths = new Function(code)() as Record<string, number>;
    const target = globalThis as unknown as Record<string, unknown>;
    delete target.__tutorStrokeWidths;
    expect({ ...widths }).toEqual({ thin: 1, bold: 2, extraBold: 4 });
    target.__tutorStrokeWidths = (level: string) => (level === 'thin' ? 0.25 : 0.5);
    expect(widths.thin).toBe(0.25);
    delete target.__tutorStrokeWidths;
    expect(patchStrokeWidths('const a = 1;')).toBeNull();
  });
});
