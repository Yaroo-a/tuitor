#!/usr/bin/env node
// Launcher for the pen spike: builds the renderer if needed and starts Electron with the
// Chromium switches of the chosen session variant. Extra args go straight to Electron.
//
//   node run.mjs --session=auto|wayland|wayland-csd|x11 [--self-test] [--show] [--out-dir=…] [...]
//
// Variants (Electron 45; since Electron 38 the default is --ozone-platform=auto, i.e. native
// Wayland in a Wayland session, and ELECTRON_OZONE_PLATFORM_HINT is gone):
//   auto         --ozone-platform-hint=auto   (explicit form of the default)
//   wayland      --ozone-platform=wayland
//   wayland-csd  --ozone-platform=wayland --enable-features=WaylandWindowDecorations
//                (client-side title bar; only matters on compositors without SSD, e.g. GNOME)
//   x11          --ozone-platform=x11         (XWayland inside a Wayland session, or real X11)
//   none         no switches (whatever Electron picks)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export const SESSIONS = {
  auto: ['--ozone-platform-hint=auto'],
  wayland: ['--ozone-platform=wayland'],
  'wayland-csd': ['--ozone-platform=wayland', '--enable-features=WaylandWindowDecorations'],
  x11: ['--ozone-platform=x11'],
  none: [],
};

const args = process.argv.slice(2);
const sessionArg = args.find((a) => a.startsWith('--session='));
const session = sessionArg ? sessionArg.slice('--session='.length) : 'auto';
const passthrough = args.filter((a) => a !== sessionArg && a !== '--rebuild');

if (!(session in SESSIONS)) {
  console.error(`Unknown --session=${session}. Use one of: ${Object.keys(SESSIONS).join(', ')}`);
  process.exit(2);
}
// Linux-only switches are harmless elsewhere, but keep Windows/macOS runs clean.
const switches = process.platform === 'linux' ? SESSIONS[session] : [];

if (args.includes('--rebuild') || !existsSync(join(here, 'dist', 'index.html'))) {
  const r = spawnSync(process.execPath, [require.resolve('vite/bin/vite.js'), 'build'], {
    cwd: here,
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** @type {string} */
const electron = require('electron');
const full = [here, ...switches, ...passthrough];
console.log(`[pen-spike] launching (${session}): electron ${full.slice(1).join(' ')}`);
const child = spawn(electron, full, { cwd: here, stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
