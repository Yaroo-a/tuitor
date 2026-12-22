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
//   The SQL migrations of `@tutor/contracts` are copied to `out/main/db/migrations/`.
// - preload: everything is bundled, since a sandboxed preload can require only `electron`.
// - renderer: `@tutor/board/vite` serves Excalidraw fonts locally (no esm.sh, no Xiaolai);
//   the CSP comes from main (src/main/security.ts) and forbids any http(s) source.

const BUNDLED_DEPS = [
  '@tutor/agent-bridge',
  '@tutor/contracts',
  '@tutor/mcp-server',
  '@tutor/storage',
  'zod',
];

/** Emits `@tutor/contracts` SQL migrations as assets of the main build (`db/migrations/*.sql`). */
function sqlMigrations(): Plugin {
  const requireFromApp = createRequire(join(__dirname, 'package.json'));
  const dir = join(dirname(requireFromApp.resolve('@tutor/contracts')), 'db', 'migrations');
  return {
    name: 'tutor-sql-migrations',
    generateBundle() {
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
        this.emitFile({
          type: 'asset',
          fileName: `db/migrations/${file}`,
          source: readFileSync(join(dir, file), 'utf8'),
        });
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [sqlMigrations()],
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
