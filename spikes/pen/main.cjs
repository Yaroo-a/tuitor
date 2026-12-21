// SPIKE-01 Electron main process. Plain CommonJS, no build step.
//
// Modes:
//   (default)     window with tldraw + pointer-event overlay; "Export JSON" saves a log.
//   --self-test   drives synthetic mouse (webContents.sendInputEvent) and pen
//                 (CDP Input.dispatchMouseEvent with pointerType "pen", force, tilt)
//                 strokes through Chromium's input pipeline, then checks that the
//                 overlay logger saw them and that tldraw stored pressure in the
//                 draw shape. Writes a JSON report and exits 0 (pass) / 1 (fail).
//
// The self-test renders offscreen: no window appears on the desktop and real input cannot
// interfere. Options: --out-dir=<dir> (default: ./logs next to this file), --visible
// (self-test in a normal window, manual debugging only). Chromium/ozone switches are passed
// on the command line by run.mjs.
const { app, BrowserWindow, ipcMain } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const argv = process.argv.slice(1);
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};

const selfTest = flag('self-test');
const outDir = resolve(option('out-dir') ?? join(__dirname, 'logs'));
const startedAt = Date.now();

function log(...parts) {
  // Prefixed so run.mjs / CI logs are easy to grep.
  console.log('[pen-spike]', ...parts);
}

function environment() {
  return {
    platform: process.platform,
    arch: process.arch,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    session: {
      XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE ?? null,
      XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP ?? null,
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null,
      DISPLAY: process.env.DISPLAY ?? null,
    },
    // Chromium switches the app was started with (from run.mjs / manual launch).
    switches: argv.filter((a) => a.startsWith('--')),
    ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') || null,
    ozonePlatformHint: app.commandLine.getSwitchValue('ozone-platform-hint') || null,
    enableFeatures: app.commandLine.getSwitchValue('enable-features') || null,
  };
}

function save(name, data) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

ipcMain.handle('pen:environment', () => environment());
ipcMain.handle('pen:save-log', (_e, payload) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const session = process.env.XDG_SESSION_TYPE || process.platform;
  const file = save(`pen-log-${session}-${stamp}.json`, { environment: environment(), ...payload });
  log('log saved:', file);
  return file;
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    // The self-test never shows a window on the desktop. A plain hidden window produces
    // no frames, so Chromium never flushes frame-aligned pointermove and tldraw sees only
    // part of the stroke; offscreen rendering keeps the frame clock running without
    // mapping a surface, and real mouse/touchpad input cannot reach it (tldraw bails a pen
    // stroke as a "palm" as soon as a non-pen pointermove arrives, Drawing.onPointerMove).
    // `--visible` shows a normal window instead (only for manual debugging).
    show: false,
    title: 'SPIKE-01 pen',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: selfTest && !flag('visible'),
    },
  });
  if (selfTest) {
    win.webContents.setFrameRate(60);
    if (flag('visible')) win.once('ready-to-show', () => win.showInactive());
  } else {
    win.once('ready-to-show', () => win.show());
  }
  void win.loadFile(join(__dirname, 'dist', 'index.html'));
  return win;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls a renderer expression until it is truthy. */
async function waitFor(wc, expr, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await wc.executeJavaScript(expr).catch(() => false)) return true;
    await wait(100);
  }
  throw new Error(`timeout waiting for: ${expr}`);
}

/**
 * Stroke points: a sine wave over the free canvas area, in CSS px of the current view.
 * Relative to the view size because a tiling compositor (Hyprland) decides the window
 * size; fixed coordinates landed on tldraw's style panel in a narrow tile.
 */
function strokePoints(view, yFrac, n = 40) {
  const x0 = view.w * 0.1;
  const dx = (view.w * 0.4) / (n - 1);
  const amp = view.h * 0.06;
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(x0 + i * dx),
    y: Math.round(view.h * yFrac + amp * Math.sin((i / (n - 1)) * Math.PI * 2)),
  }));
}

/** View size and whether the stroke start point hits tldraw's canvas (not UI). */
function probeView(wc, yFrac) {
  return wc.executeJavaScript(`(() => {
    const w = innerWidth, h = innerHeight;
    const el = document.elementFromPoint(Math.round(w * 0.1), Math.round(h * ${yFrac}));
    return { w, h, dpr: devicePixelRatio, startOnCanvas: Boolean(el && el.closest('.tl-canvas')) };
  })()`);
}

async function mouseStroke(wc, view, yFrac) {
  const pts = strokePoints(view, yFrac);
  const send = (type, p, extra = {}) =>
    wc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1, ...extra });
  send('mouseMove', pts[0]);
  send('mouseDown', pts[0]);
  for (const p of pts.slice(1)) {
    send('mouseMove', p, { modifiers: ['leftButtonDown'] });
    await wait(8);
  }
  send('mouseUp', pts.at(-1));
  await wait(200);
}

async function penStroke(wc, view, yFrac) {
  const dbg = wc.debugger;
  const pts = strokePoints(view, yFrac);
  const n = pts.length;
  // Pressure ramps 0.1 -> 1.0 -> 0.1, tilt sweeps -40..40 / 20..-20 degrees.
  const pressure = (i) => Math.round((0.1 + 0.9 * Math.sin((i / (n - 1)) * Math.PI)) * 1000) / 1000;
  const tiltX = (i) => Math.round(-40 + (80 * i) / (n - 1));
  const tiltY = (i) => Math.round(20 - (40 * i) / (n - 1));
  const ev = (type, p, i, extra = {}) =>
    dbg.sendCommand('Input.dispatchMouseEvent', {
      type,
      x: p.x,
      y: p.y,
      pointerType: 'pen',
      force: pressure(i),
      tiltX: tiltX(i),
      tiltY: tiltY(i),
      twist: 0,
      ...extra,
    });
  await ev('mouseMoved', pts[0], 0, { buttons: 0, force: 0 });
  await ev('mousePressed', pts[0], 0, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i < n; i++) {
    await ev('mouseMoved', pts[i], i, { button: 'left', buttons: 1 });
    await wait(8);
  }
  await ev('mouseReleased', pts[n - 1], n - 1, {
    button: 'left',
    buttons: 0,
    clickCount: 1,
    force: 0,
  });
  await wait(200);
}

async function runSelfTest(win) {
  const wc = win.webContents;
  const report = { ok: false, environment: environment(), startupMs: null, checks: [] };
  const check = (name, pass, detail) => {
    report.checks.push({ name, pass: Boolean(pass), detail });
    log(pass ? 'PASS' : 'FAIL', name, JSON.stringify(detail));
  };
  try {
    await waitFor(wc, 'Boolean(window.penSpike && window.penSpike.ready())');
    report.startupMs = Date.now() - startedAt;
    log('renderer ready in', report.startupMs, 'ms');
    // Input injected while the compositor is still mapping the surface gets partly lost
    // (seen on Hyprland: half a stroke, tool stuck in draw.drawing). Wait until the
    // window is visible and a few frames were produced.
    {
      if (flag('visible') && !win.isVisible()) await new Promise((r) => win.once('show', r));
      await wc.executeJavaScript(
        'new Promise((r) => { let n = 0; const f = () => (++n >= 5 ? r(n) : requestAnimationFrame(f)); requestAnimationFrame(f); })',
      );
      await wait(300);
    }
    const idle = 'window.penSpike.snapshot().toolPath === "draw.idle"';

    // Runs one synthetic stroke. Injected events have integer coordinates and only the
    // expected pointerType; anything else is real input from the person at the desk.
    // setIgnoreMouseEvents() does not stop it on Hyprland/Wayland (observed), and tldraw
    // then bails the stroke, so such an attempt is repeated (max 3) and counted.
    report.interferedAttempts = { mouse: 0, pen: 0 };
    async function phase(kind, yFrac, stroke) {
      for (let attempt = 1; ; attempt++) {
        await wc.executeJavaScript('window.penSpike.reset()');
        await waitFor(wc, idle, 3000).catch(() => log(`tool not idle before ${kind} stroke`));
        const view = await probeView(wc, yFrac);
        await stroke(view, yFrac);
        await waitFor(wc, idle, 3000).catch(() => log(`tool not idle after ${kind} stroke`));
        const snap = await wc.executeJavaScript('window.penSpike.snapshot()');
        const events = (await wc.executeJavaScript('window.penSpike.samples()')).filter(
          (x) => x.source === 'event',
        );
        const foreign = events.filter(
          (x) => x.pointerType !== kind || !Number.isInteger(x.x) || !Number.isInteger(x.y),
        );
        if (foreign.length === 0 || attempt === 3) {
          return { ...snap, view, events, foreignEvents: foreign.length };
        }
        report.interferedAttempts[kind]++;
        log(`${kind} stroke disturbed by ${foreign.length} real input events, retrying`);
        await wait(500);
      }
    }

    // 1. Mouse via Electron's own input injection.
    const mouse = await phase('mouse', 0.4, (view, y) => mouseStroke(wc, view, y));
    check('mouse stroke area is tldraw canvas', mouse.view.startOnCanvas, mouse.view);
    check('no real input during mouse stroke', mouse.foreignEvents === 0, mouse.foreignEvents);
    const m = mouse.summary.find((s) => s.pointerType === 'mouse');
    check('mouse events reach the logger', m && m.events + m.coalescedSamples >= 40, m);
    check(
      'mouse pressure is the constant 0.5 while pressed (no real pressure)',
      m && !m.pressureVaries,
      m && m.pressedPressure,
    );
    check(
      'mouse stroke becomes a tldraw draw shape',
      mouse.lastDraw && mouse.lastDraw.points >= 5,
      mouse.lastDraw,
    );
    check(
      'mouse draw shape has isPen=false (tldraw simulates pressure)',
      mouse.lastDraw && mouse.lastDraw.isPen === false,
      mouse.lastDraw,
    );

    // 2. Pen via CDP: pointerType, force -> pressure, tiltX/Y.
    wc.debugger.attach('1.3');
    const pen = await phase('pen', 0.65, (view, y) => penStroke(wc, view, y));
    wc.debugger.detach();
    check('pen stroke area is tldraw canvas', pen.view.startOnCanvas, pen.view);
    check('no real input during pen stroke', pen.foreignEvents === 0, pen.foreignEvents);
    const p = pen.summary.find((s) => s.pointerType === 'pen');
    check('pen events reach the logger with pointerType "pen"', p && p.events >= 20, p);
    check('pen pressure varies in PointerEvent', p && p.pressureVaries, p && p.pressedPressure);
    check(
      'pen tilt is reported in PointerEvent',
      p && p.tiltReported,
      p && { tiltX: p.tiltX, tiltY: p.tiltY },
    );
    check(
      'pen stroke becomes a draw shape with isPen=true',
      pen.lastDraw && pen.lastDraw.isPen === true,
      pen.lastDraw,
    );
    check(
      'pressure reaches the draw shape (z of stored points varies)',
      pen.lastDraw && pen.lastDraw.z && pen.lastDraw.z.distinct > 3,
      pen.lastDraw && pen.lastDraw.z,
    );

    // 3. tldraw licence gate: an unlicensed *production* build hides the editor after
    // 5 s (LicenseProvider, LICENSE_TIMEOUT). file:// + NODE_ENV=production counts as
    // production, so wait past that and check the canvas is still there.
    await wait(Math.max(0, startedAt + 7000 - Date.now()));
    const gate = await wc.executeJavaScript(`({
      canvas: Boolean(document.querySelector('.tl-canvas')),
      expired: Boolean(document.querySelector('[data-testid="tl-license-expired"]')),
      licenseState: window.penSpike.licenseState(),
    })`);
    check(
      'editor still rendered after the 5 s licence timeout',
      gate.canvas && !gate.expired,
      gate,
    );
    report.mouse = mouse;
    report.pen = pen;
    report.ok = report.checks.every((c) => c.pass);
  } catch (err) {
    check('self-test completed', false, String(err && err.stack ? err.stack : err));
  }
  const session = process.env.XDG_SESSION_TYPE || process.platform;
  const platform = report.environment.ozonePlatform || 'default';
  const file = save(`selftest-${session}-${platform}.json`, report);
  log('report:', file);
  log(report.ok ? 'SELF-TEST OK' : 'SELF-TEST FAILED');
  app.exit(report.ok ? 0 : 1);
}

void app.whenReady().then(() => {
  log('ready', JSON.stringify(environment()));
  const win = createWindow();
  if (selfTest) {
    // Hard stop so a stuck GUI never lingers.
    setTimeout(() => {
      log('SELF-TEST TIMEOUT');
      app.exit(2);
    }, 60000).unref();
    win.webContents.once('did-finish-load', () => void runSelfTest(win));
  }
});

app.on('window-all-closed', () => app.quit());
