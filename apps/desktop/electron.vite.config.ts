import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

// Main and preload are bundled as CommonJS (package.json has no "type": "module"):
// a sandboxed preload script cannot be an ES module.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html'),
      },
    },
  },
});
