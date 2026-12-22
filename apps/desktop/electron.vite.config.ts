import { resolve } from 'node:path';
import { excalidrawAssets } from '@tutor/board/vite';
import { defineConfig } from 'electron-vite';

// Main and preload are bundled as CommonJS (package.json has no "type": "module"):
// a sandboxed preload script cannot be an ES module.
// - main: the workspace contracts ship TypeScript sources, so they (and zod) are bundled.
// - preload: everything is bundled, since a sandboxed preload can require only `electron`.
// - renderer: `@tutor/board/vite` serves Excalidraw fonts locally (no esm.sh, no Xiaolai);
//   the CSP comes from main (src/main/security.ts) and forbids any http(s) source.
export default defineConfig({
  main: {
    build: { externalizeDeps: { exclude: ['@tutor/contracts', 'zod'] } },
  },
  preload: {
    build: { externalizeDeps: false },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [excalidrawAssets()],
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html'),
      },
    },
  },
});
