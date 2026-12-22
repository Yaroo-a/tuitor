#!/usr/bin/env node
// Start-up smoke test of the desktop shell (SHELL-01). Builds apps/desktop (electron-vite) and
// starts Electron with TUTOR_SMOKE=1: the window stays hidden (show: false, never shown), so
// nothing appears on the desktop. main runs its checks (src/main/smoke.ts) and prints
// `TUTOR_SMOKE_RESULT <json>`. One run, no retries.
//
//   node scripts/desktop-smoke.mjs [--ozone=auto|wayland|x11|headless] [--dev] [--no-build]
//                                  [--no-sandbox] [--disable-gpu] [--timeout=60000]
//                                  [--out=<file.json>]
//
// --ozone       Linux only: passed as --ozone-platform (auto = Electron's own choice).
// --dev         run `electron-vite dev` (what `pnpm dev` runs: dev server + Electron) instead
//               of the production build.
// --no-sandbox  CI runners without user namespaces; never used by the app itself.
// --disable-gpu environments without a usable GPU process (sandboxed agent shells).
// Exit code: 0 all checks pass, 1 a check failed, 2 timeout / no result / setup error.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const appDir = join(root, 'apps/desktop');
const requireFromApp = createRequire(join(appDir, 'package.json'));
const args = process.argv.slice(2);
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name) => args.includes(`--${name}`);

const ozone = option('ozone') ?? 'auto';
const timeoutMs = Number(option('timeout') ?? 60_000);
const out = option('out');
const PREFIX = 'TUTOR_SMOKE_RESULT ';
const log = (...parts) => console.log('[desktop-smoke]', ...parts);

if (!['auto', 'wayland', 'x11', 'headless'].includes(ozone)) {
  console.error(`[desktop-smoke] unknown --ozone=${ozone}`);
  process.exit(2);
}

const dev = flag('dev');
const electronVite = join(
  dirname(requireFromApp.resolve('electron-vite/package.json')),
  'bin',
  'electron-vite.js',
);

if (!dev && !flag('no-build')) {
  const build = spawnSync(process.execPath, [electronVite, 'build'], {
    cwd: appDir,
    stdio: 'inherit',
  });
  if (build.status !== 0) process.exit(build.status ?? 2);
}

if (!dev) {
  // The renderer build carries Excalidraw's fonts locally (@tutor/board/vite), without Xiaolai.
  const fontsDir = join(appDir, 'out/renderer/fonts');
  if (!existsSync(join(fontsDir, 'Excalifont')) || existsSync(join(fontsDir, 'Xiaolai'))) {
    console.error('[desktop-smoke] out/renderer/fonts: expected Excalifont and no Xiaolai');
    process.exit(2);
  }
  log('renderer fonts: local, no Xiaolai');
}

const switches = [];
if (process.platform === 'linux' && ozone !== 'auto') switches.push(`--ozone-platform=${ozone}`);
if (flag('no-sandbox')) switches.push('--no-sandbox');
if (flag('disable-gpu')) switches.push('--disable-gpu');

const userData = mkdtempSync(join(tmpdir(), 'tutor-smoke-'));
const env = { ...process.env, TUTOR_SMOKE: '1', TUTOR_SMOKE_USER_DATA: userData };
delete env.ELECTRON_RENDERER_URL;
delete env.ELECTRON_RUN_AS_NODE;
/** @type {[string, string[]]} */
const [command, commandArgs] = dev
  ? [process.execPath, [electronVite, 'dev', '--', ...switches]]
  : [requireFromApp('electron'), [appDir, ...switches]];
log(`${dev ? 'electron-vite dev' : 'electron'} ${switches.join(' ') || '(no switches)'}`);
const child = spawn(command, commandArgs, { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });

let stdout = '';
child.stdout.on('data', (chunk) => {
  stdout += chunk;
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

const timer = setTimeout(() => {
  log(`timeout after ${timeoutMs} ms`);
  child.kill('SIGKILL');
}, timeoutMs);

child.on('exit', (code, signal) => {
  clearTimeout(timer);
  rmSync(userData, { recursive: true, force: true });
  const line = stdout.split('\n').find((l) => l.startsWith(PREFIX));
  if (!line) {
    log(`no result (exit ${code ?? signal})`);
    process.exit(2);
  }
  const result = JSON.parse(line.slice(PREFIX.length));
  if (out) {
    const file = resolve(out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ozone, dev, ...result }, null, 2));
  }
  for (const c of result.checks)
    log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  log(`${result.ok ? 'OK' : 'FAILED'}: ozone=${ozone}${dev ? ' (dev)' : ''}, exit ${code}`);
  process.exit(result.ok && code === 0 ? 0 : 1);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
