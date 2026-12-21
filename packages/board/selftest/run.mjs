#!/usr/bin/env node
// `pnpm --filter @tutor/board selftest`: builds the self-test renderer with Vite and runs the
// OFFSCREEN Electron self-test (selftest/main.cjs). Extra arguments go to main.cjs, e.g.
//   node selftest/run.mjs --ozone=x11 --evidence=evidence
// One run, no retries. Exit code of Electron is passed through.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);

const vite = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const build = spawnSync(
  process.execPath,
  [vite, 'build', '--config', join(here, 'vite.config.mjs')],
  {
    cwd: here,
    stdio: 'inherit',
  },
);
if (build.status !== 0) process.exit(build.status ?? 1);

/** @type {string} */
const electron = require('electron');
const child = spawn(electron, [join(here, 'main.cjs'), ...args], { cwd: here, stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
