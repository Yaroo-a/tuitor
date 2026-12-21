import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EXCLUDED_FONTS, excalidrawAssets, excalidrawFontsDir } from '../vite/assets.mjs';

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
