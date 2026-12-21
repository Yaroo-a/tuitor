#!/usr/bin/env node
// Launcher: builds the renderer if needed (or with --rebuild) and starts Electron.
// Every other argument goes to main.cjs unchanged, e.g.
//   node run.mjs --self-test                 offscreen self-test, ozone platform from config.json
//   node run.mjs --self-test --ozone=x11     same, XWayland
//   node run.mjs                             normal window for a manual run
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);

if (args.includes('--rebuild') || !existsSync(join(here, 'dist', 'index.html'))) {
  const r = spawnSync(
    process.execPath,
    [join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js'), 'build'],
    {
      cwd: here,
      stdio: 'inherit',
    },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** @type {string} */
const electron = require('electron');
const full = [here, ...args.filter((a) => a !== '--rebuild')];
console.log(`[excalidraw-spike] electron ${full.slice(1).join(' ')}`);
const child = spawn(electron, full, { cwd: here, stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
