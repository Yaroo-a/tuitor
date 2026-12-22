import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { excalidrawAssets } from '@tutor/board/vite';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

// Main and preload are bundled as CommonJS (package.json has no "type": "module"):
// a sandboxed preload script cannot be an ES module.
// - main: workspace packages ship TypeScript sources, so they (and zod) are bundled. Two entries:
//   `index.js` (the app) and `mcp-server.js` (our MCP server, run by the agent CLI through the
//   Electron binary in Node mode, ADR 0012). `better-sqlite3` stays external: a Node-API addon
//   with prebuilt binaries for Linux/Windows/macOS, loaded unchanged by Node and Electron.
//   Data files read at run time are copied next to the bundle: SQL migrations of
//   `@tutor/contracts` to `out/main/db/migrations/`, lesson templates and tutor prompts to
//   `out/main/lesson/`.
// - preload: everything is bundled, since a sandboxed preload can require only `electron`.
// - renderer: `@tutor/board/vite` serves Excalidraw fonts locally (no esm.sh, no Xiaolai);
//   the CSP comes from main (src/main/security.ts) and forbids any http(s) source.

const BUNDLED_DEPS = [
  '@tutor/agent-bridge',
  '@tutor/contracts',
  '@tutor/lesson',
  '@tutor/mcp-server',
  '@tutor/storage',
  'zod',
];

const requireFromApp = createRequire(join(__dirname, 'package.json'));
const sourceDir = (pkg: string): string => dirname(requireFromApp.resolve(pkg));

/** Data files emitted as assets of the main build: every `ext` file of `from` goes to `to`. */
const MAIN_DATA = [
  {
    from: join(sourceDir('@tutor/contracts'), 'db', 'migrations'),
    ext: '.sql',
    to: 'db/migrations',
  },
  { from: join(sourceDir('@tutor/lesson'), '..', 'prompts'), ext: '.md', to: 'lesson/prompts' },
  { from: resolve(__dirname, '../../templates/lessons'), ext: '.json', to: 'lesson/templates' },
] as const;

function mainDataFiles(): Plugin {
  return {
    name: 'tutor-main-data-files',
    generateBundle() {
      for (const { from, ext, to } of MAIN_DATA) {
        for (const file of readdirSync(from).filter((f) => f.endsWith(ext))) {
          this.emitFile({
            type: 'asset',
            fileName: `${to}/${file}`,
            source: readFileSync(join(from, file), 'utf8'),
          });
        }
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [mainDataFiles()],
    build: {
      externalizeDeps: { exclude: BUNDLED_DEPS },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'mcp-server': resolve(__dirname, 'src/main/mcp/entry.ts'),
        },
      },
    },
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
