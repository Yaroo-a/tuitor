import { cpSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
// The package has an `exports` map without ./package.json; resolve the main entry instead.
const excalidrawProd = dirname(require.resolve('@excalidraw/excalidraw'));

/**
 * Excalidraw loads its fonts from `window.EXCALIDRAW_ASSET_PATH` (otherwise from a CDN).
 * Copy them next to index.html so `EXCALIDRAW_ASSET_PATH = './'` serves them over file://.
 */
function excalidrawFonts(): Plugin {
  let outDir = 'dist';
  return {
    name: 'excalidraw-local-fonts',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      cpSync(join(excalidrawProd, 'fonts'), join(outDir, 'fonts'), { recursive: true });
    },
  };
}

// Renderer only. `base: './'` so dist/index.html loads over file:// in Electron.
// `zod` is aliased to this spike's copy: the tutor layer imports the real contract
// (packages/contracts/src/board.ts), and the spike must not depend on the workspace install.
export default defineConfig({
  base: './',
  plugins: [react(), excalidrawFonts()],
  define: { 'process.env.IS_PREACT': JSON.stringify('false') },
  resolve: { alias: { zod: dirname(require.resolve('zod/package.json')) } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 8000 },
  test: { include: ['src/**/*.test.ts'] },
});
