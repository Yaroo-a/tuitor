import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
const katexDist = dirname(require.resolve('katex/dist/katex.min.css'));

/**
 * `virtual:katex-inline-css`: KaTeX CSS with fonts inlined as woff2 data: URLs, for the
 * <foreignObject> snapshot path (an SVG rendered as an image cannot load external files).
 * `withoutFonts` drops @font-face entirely — used to prove the fonts are really applied.
 */
function katexInlineCss(): Plugin {
  const id = 'virtual:katex-inline-css';
  return {
    name: 'katex-inline-css',
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load(resolved) {
      if (resolved !== `\0${id}`) return undefined;
      const css = readFileSync(join(katexDist, 'katex.min.css'), 'utf8');
      const withFonts = css.replace(
        /src:url\(fonts\/(KaTeX_[\w-]+)\.woff2\)[^;}]*/g,
        (_m, name: string) => {
          const b64 = readFileSync(join(katexDist, 'fonts', `${name}.woff2`)).toString('base64');
          return `src:url(data:font/woff2;base64,${b64}) format("woff2")`;
        },
      );
      const withoutFonts = css.replace(/@font-face\{[^}]*\}/g, '');
      return `export const withFonts = ${JSON.stringify(withFonts)};\nexport const withoutFonts = ${JSON.stringify(withoutFonts)};`;
    },
  };
}

// Renderer only. `base: './'` so dist/index.html loads over file:// in Electron.
// `zod` is aliased to this spike's copy: the document model imports the real contract
// (packages/contracts/src/board.ts), and the spike must not depend on the workspace install.
export default defineConfig({
  base: './',
  plugins: [react(), katexInlineCss()],
  resolve: { alias: { zod: dirname(require.resolve('zod/package.json')) } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 6000 },
  test: { include: ['src/**/*.test.ts'] },
});
