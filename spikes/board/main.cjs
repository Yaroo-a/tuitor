// SPIKE-04 Electron main process. Plain CommonJS, no build step.
//
// Modes:
//   (default)    a normal window with the board (manual run by a person).
//   --self-test  OFFSCREEN only (show:false + webPreferences.offscreen): nothing appears on the
//                desktop. Drives synthetic pen (CDP Input.dispatchMouseEvent, pointerType "pen")
//                and mouse (webContents.sendInputEvent) strokes, measures fps of the curve
//                animation while drawing, rasterises frame snapshots (MathJax SVG vs KaTeX in
//                <foreignObject>), captures light/dark screenshots, checks that nothing went to
//                the network. Writes logs/selftest-<platform>.json + PNGs, exits 0/1. One run,
//                no retries, no loops.
//
// Ozone platform (Wayland native vs XWayland) is a *config setting*, not hard-coded:
//   config.json next to this file: { "ozonePlatform": "auto" | "wayland" | "x11" }
//   or --ozone=<value> on the command line (wins over the file). Applied with
//   app.commandLine.appendSwitch before `ready`, as the product will do it (ADR 0001).
const { app, BrowserWindow, nativeTheme, session } = require('electron');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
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
const log = (...parts) => console.log('[board-spike]', ...parts);

// ---- config: ozone platform ---------------------------------------------------------------
const OZONE = ['auto', 'wayland', 'x11'];
function readConfig() {
  const file = join(__dirname, 'config.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    log('config.json ignored:', String(err));
    return {};
  }
}
const ozone = option('ozone') ?? readConfig().ozonePlatform ?? 'auto';
if (!OZONE.includes(ozone)) {
  console.error(`ozonePlatform must be one of ${OZONE.join(', ')}, got "${ozone}"`);
  process.exit(2);
}
if (process.platform === 'linux') {
  if (ozone === 'auto') app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  else app.commandLine.appendSwitch('ozone-platform', ozone);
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
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null,
      DISPLAY: process.env.DISPLAY ?? null,
    },
    ozoneConfig: ozone,
    ozonePlatform: app.commandLine.getSwitchValue('ozone-platform') || null,
    ozonePlatformHint: app.commandLine.getSwitchValue('ozone-platform-hint') || null,
  };
}

function save(name, data) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  writeFileSync(file, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2));
  return file;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 860,
    show: false,
    title: 'SPIKE-04 board',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      // Self-test never maps a window: offscreen keeps the frame clock running (a plain
      // hidden window produces no frames, so no frame-aligned pointermove), and real
      // mouse/touchpad input of the person at the desk cannot reach it (ADR 0001).
      offscreen: selfTest,
    },
  });
  if (selfTest) win.webContents.setFrameRate(60);
  else win.once('ready-to-show', () => win.show());
  void win.loadFile(join(__dirname, 'dist', 'index.html'));
  return win;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(wc, expr, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await wc.executeJavaScript(expr).catch(() => false)) return true;
    await wait(100);
  }
  throw new Error(`timeout waiting for: ${expr}`);
}

const js = (wc, code) => wc.executeJavaScript(code);
const frames = (wc, n) =>
  js(wc, `new Promise((r) => { let n = 0; const f = () => (++n >= ${n} ? r(n) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);

/** Stroke path: a sine wave across a rect (CSS px in the window). */
function wave(rect, n, yFrac = 0.5, amp = 0.15) {
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(rect.x + rect.w * (0.1 + (0.8 * i) / (n - 1))),
    y: Math.round(rect.y + rect.h * yFrac + rect.h * amp * Math.sin((i / (n - 1)) * Math.PI * 2)),
  }));
}

/**
 * Synthetic pen stroke via CDP. Moves are sent in bursts of `burst` per ~16 ms so Chromium
 * coalesces them into one frame-aligned pointermove (as a real 133–200 Hz pen does).
 * `pressure(i)` gives the force of sample i; `between(i)` lets the caller inject foreign input.
 */
async function penStroke(wc, pts, pressure, { burst = 4, between } = {}) {
  const dbg = wc.debugger;
  const ev = (type, p, force, extra = {}) =>
    dbg.sendCommand('Input.dispatchMouseEvent', {
      type,
      x: p.x,
      y: p.y,
      pointerType: 'pen',
      force,
      tiltX: 10,
      tiltY: -5,
      ...extra,
    });
  await ev('mouseMoved', pts[0], 0, { buttons: 0 });
  await ev('mousePressed', pts[0], pressure(0), { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i < pts.length; i += burst) {
    const batch = [];
    for (let j = i; j < Math.min(pts.length, i + burst); j++) {
      batch.push(ev('mouseMoved', pts[j], pressure(j), { button: 'left', buttons: 1 }));
    }
    await Promise.all(batch);
    if (between) await between(i);
    await wait(16);
  }
  await ev('mouseReleased', pts.at(-1), 0, { button: 'left', buttons: 0, clickCount: 1 });
  await frames(wc, 3);
}

async function mouseStroke(wc, pts) {
  const send = (type, p, extra = {}) =>
    wc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1, ...extra });
  send('mouseMove', pts[0]);
  send('mouseDown', pts[0]);
  for (const p of pts.slice(1)) {
    send('mouseMove', p, { modifiers: ['leftButtonDown'] });
    await wait(8);
  }
  send('mouseUp', pts.at(-1));
  await frames(wc, 3);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 100) / 100 : null;
};

async function runSelfTest(win) {
  const wc = win.webContents;
  const report = { ok: false, environment: environment(), checks: [], measurements: {} };
  const M = report.measurements;
  const check = (name, pass, detail) => {
    report.checks.push({ name, pass: Boolean(pass), detail });
    log(pass ? 'PASS' : 'FAIL', name, JSON.stringify(detail));
  };
  const network = [];
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (!/^(file|data|blob|devtools|chrome-extension):/.test(details.url)) network.push(details.url);
    cb({});
  });

  try {
    await waitFor(wc, 'Boolean(window.boardSpike && window.boardSpike.ready())');
    M.startupMs = Date.now() - startedAt;
    await frames(wc, 10);
    await waitFor(wc, '!window.boardSpike.animating()', 5000); // initial from→to shift done
    M.env = await js(wc, 'window.boardSpike.env()');
    check('ink canvas backing store follows devicePixelRatio', Math.abs(M.env.canvasScale - M.env.dpr) < 0.01, { dpr: M.env.dpr, canvasScale: M.env.canvasScale });
    const ids = await js(wc, 'window.boardSpike.ids()');
    const origin = await js(wc, `(() => { const r = document.querySelector('canvas.live').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    const rect = async (id) => {
      const r = await js(wc, `window.boardSpike.rect(${JSON.stringify(id)})`);
      return { x: r.x + origin.x, y: r.y + origin.y, w: r.w, h: r.h };
    };
    const answer = await rect(ids.answer);
    const step = await rect(ids.step);
    const tutorBefore = JSON.stringify(await js(wc, 'window.boardSpike.tutor()'));
    const lastStroke = async () => (await js(wc, 'window.boardSpike.inkStats()')).strokes.at(-1);
    wc.debugger.attach('1.3');

    // A. Pen with real pressure, bursts → coalesced samples.
    const n = 60;
    const ramp = (i) => Math.round((0.1 + 0.9 * Math.sin((i / (n - 1)) * Math.PI)) * 1000) / 1000;
    await js(wc, 'window.boardSpike.resetStats()');
    await penStroke(wc, wave(answer, n, 0.3), ramp);
    const a = await lastStroke();
    const statsA = await js(wc, 'window.boardSpike.inkStats()');
    M.penStroke = { ...a, rawUpdates: statsA.rawUpdates };
    check('pen: stroke recorded as pen with real pressure', a && a.input === 'pen' && !a.simulate && a.pressure === 'real', a);
    check('pen: pressure reaches stored points (varies)', a && a.storedPressures.distinct >= 10 && a.storedPressures.max > 0.9 && a.storedPressures.min < 0.2, a && a.storedPressures);
    check('pen: coalesced samples are used (more samples than pointermove events)', a && a.coalescedSamples > a.events && a.points >= n - 3, a && { events: a.events, coalesced: a.coalescedSamples, points: a.points, injected: n });
    check('pen: pointerrawupdate is delivered', statsA.rawUpdates > 0, statsA.rawUpdates);

    // B. Pen with pressure 0 on pointerdown (and first move) — must stay a pen.
    await penStroke(wc, wave(answer, 30, 0.55, 0.05), (i) => (i < 2 ? 0 : 0.3 + 0.02 * i));
    const b = await lastStroke();
    check('pen with pressure 0 on pointerdown is still a pen, first point gets real pressure', b && b.input === 'pen' && b.firstRawPressure === 0 && b.firstPressure > 0 && !b.simulate, b);

    // C. Pen that only reports 0.5 (no pressure sensor data) → recognised, simulated.
    await penStroke(wc, wave(answer, 30, 0.7, 0.05), () => 0.5);
    const c = await lastStroke();
    check('pen with constant 0.5 is recognised as "no pressure" and simulated', c && c.input === 'pen' && c.simulate && c.pressure === 'constant-0.5', c);

    // D. Mouse: constant 0.5 → not a pen, simulated.
    await mouseStroke(wc, wave(answer, 30, 0.85, 0.05));
    const d = await lastStroke();
    check('mouse stroke: pressure 0.5 not taken as real, simulated', d && d.input === 'mouse' && d.simulate && d.pressure === 'not-a-pen' && d.firstRawPressure === 0.5, d);

    // E. Pen stroke with mouse/touchpad input in the middle (moves + a click elsewhere).
    const before = (await js(wc, 'window.boardSpike.strokes()')).length;
    const far = { x: Math.round(step.x + step.w * 0.5), y: Math.round(step.y + 60) };
    await penStroke(wc, wave(answer, 40, 0.45, 0.1), (i) => 0.2 + 0.015 * i, {
      between: async (i) => {
        if (i % 9 === 1) wc.sendInputEvent({ type: 'mouseMove', x: far.x + i, y: far.y });
        if (i === 17) {
          wc.sendInputEvent({ type: 'mouseDown', x: far.x, y: far.y, button: 'left', clickCount: 1 });
          wc.sendInputEvent({ type: 'mouseUp', x: far.x, y: far.y, button: 'left', clickCount: 1 });
        }
      },
    });
    const e = await lastStroke();
    const after = await js(wc, 'window.boardSpike.strokes()');
    const statsE = await js(wc, 'window.boardSpike.inkStats()');
    check('mouse in the middle of a pen stroke does not break it', e && e.input === 'pen' && after.length === before + 1 && e.points >= 37 && (e.rejected > 0 || statsE.ignoredForeignDown > 0), { stroke: e, strokes: after.length - before, ignoredForeignDown: statsE.ignoredForeignDown });
    M.mouseDuringPen = { rejectedMoves: e && e.rejected, ignoredForeignDown: statsE.ignoredForeignDown };

    // F. Eraser + undo on the live board never touch tutor elements.
    const strokesBefore = await js(wc, 'window.boardSpike.strokes()');
    const sweep = `(() => { const b = window.boardSpike; let n = 0; for (let x = 0; x < 1100; x += 8) for (let y = 0; y < 900; y += 8) n += b.eraseAt(x, y, 6).length; return n; })()`;
    const erased = await js(wc, sweep);
    const tutorAfterErase = JSON.stringify(await js(wc, 'window.boardSpike.tutor()'));
    let undone = 0;
    while (undone < 20 && (await js(wc, 'window.boardSpike.undo()'))) undone++;
    const tutorAfterUndo = JSON.stringify(await js(wc, 'window.boardSpike.tutor()'));
    check('eraser sweep over the whole board removes student strokes only', erased === strokesBefore.length && tutorAfterErase === tutorBefore, { erased, strokes: strokesBefore.length });
    check('undo walks back student ops only; tutor elements unchanged', tutorAfterUndo === tutorBefore && (await js(wc, 'window.boardSpike.strokes()')).length === 0, { undone });
    while (await js(wc, 'window.boardSpike.redo()'));

    // G. Curve shift animation fps, alone and while drawing with the pen.
    await js(wc, 'window.boardSpike.animate(true); window.boardSpike.meterStart()');
    await wait(2000);
    M.animationAlone = await js(wc, 'window.boardSpike.meterStop()');
    await js(wc, 'window.boardSpike.resetStats(); window.boardSpike.meterStart()');
    const long = 240;
    await penStroke(wc, wave({ ...answer, y: answer.y + 20, h: answer.h - 40 }, long, 0.5, 0.35), (i) => 0.2 + 0.7 * Math.abs(Math.sin(i / 20)));
    M.animationWhileDrawing = await js(wc, 'window.boardSpike.meterStop()');
    await js(wc, 'window.boardSpike.stopAnimation()');
    const live = (await js(wc, 'window.boardSpike.inkStats()')).liveRenderMs;
    const g = await lastStroke();
    M.liveStrokeRender = { frames: live.length, points: g && g.points, p50Ms: pct(live, 0.5), p95Ms: pct(live, 0.95), maxMs: pct(live, 1) };
    check('curve animation ≥ 55 fps alone', M.animationAlone.fps >= 55, M.animationAlone);
    check('curve animation ≥ 55 fps while drawing with the pen', M.animationWhileDrawing.fps >= 55 && M.animationWhileDrawing.over33ms <= 2, M.animationWhileDrawing);
    check('live stroke redraw fits a frame (p95 < 8 ms)', M.liveStrokeRender.p95Ms !== null && M.liveStrokeRender.p95Ms < 8, M.liveStrokeRender);
    wc.debugger.detach();

    // H. Frame snapshots: MathJax SVG vs KaTeX in <foreignObject>, offline.
    M.snapshots = {};
    // Canvas taint by source URL kind (blob: vs data:), for the ADR.
    M.taint = {};
    for (const mode of ['mathjax', 'foreignObject']) {
      for (const via of ['blob', 'data']) {
        const r = await js(wc, `window.boardSpike.snapshot(${JSON.stringify(ids.step)}, ${JSON.stringify(mode)}, { via: ${JSON.stringify(via)} }).then(() => 'ok', (e) => String((e && e.message) || e))`);
        M.taint[`${mode}/${via}`] = r;
      }
    }
    log('taint matrix', JSON.stringify(M.taint));
    const snap = async (frameId, mode, fonts = true) => {
      const runs = [];
      let last;
      for (let i = 0; i < 3; i++) {
        last = await js(wc, `window.boardSpike.snapshot(${JSON.stringify(frameId)}, ${JSON.stringify(mode)}, { fonts: ${fonts} }).catch((e) => ({ error: String((e && e.message) || e) }))`);
        if (last.error) throw new Error(`snapshot ${mode}${fonts ? '' : ' (no fonts)'}: ${last.error}`);
        runs.push(last.totalMs);
      }
      const analysis = await js(wc, `window.boardSpike.analyse(${JSON.stringify(last.snapshot.image.data)}, ${JSON.stringify(last.regions)})`);
      const name = `snapshot-${frameId === ids.answer ? 'answer' : 'step'}-${mode}${fonts ? '' : '-nofonts'}.png`;
      const file = save(name, Buffer.from(last.snapshot.image.data, 'base64'));
      const { snapshot, ...meta } = last;
      M.snapshots[name] = { ...meta, totalMsMedian: median(runs), file, analysis };
      return { ...last, analysis };
    };
    const mj = await snap(ids.step, 'mathjax');
    const fo = await snap(ids.step, 'foreignObject');
    const foBare = await snap(ids.step, 'foreignObject', false);
    const ans = await snap(ids.answer, 'mathjax');
    const ink = (s, kind) => (s.analysis.regions.find((r) => r.kind === kind) || {}).ink || 0;
    const stepRect = await js(wc, `window.boardSpike.rect(${JSON.stringify(ids.step)})`);
    check('snapshot PNGs validate against the contract FrameSnapshot', [mj, fo, ans].every((s) => s.contractOk), null);
    check('snapshot is exactly this frame (size = frame × 2)', mj.width === Math.ceil(stepRect.w) * 2 && mj.height === Math.ceil(stepRect.h) * 2, { png: [mj.width, mj.height], frame: stepRect });
    check('MathJax SVG: formula and curve rasterised', ink(mj, 'formula') > 0.01 && ink(mj, 'curve') > 0.005, mj.analysis.regions);
    check('KaTeX foreignObject: formula and curve rasterised (canvas not tainted)', ink(fo, 'formula') > 0.01 && ink(fo, 'curve') > 0.005, fo.analysis.regions);
    const fontDiff = await js(wc, `window.boardSpike.diff(${JSON.stringify(fo.snapshot.image.data)}, ${JSON.stringify(foBare.snapshot.image.data)})`);
    M.foreignObjectFontDiff = fontDiff;
    check('KaTeX foreignObject: inlined fonts are really applied (differs from no-font render)', fontDiff > 0.002, fontDiff);
    check('answer frame snapshot contains the student ink', ans.analysis.whole > 0.01, ans.analysis);

    // I. Screenshots of the whole board, light and dark theme.
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await frames(wc, 6);
      const scheme = (await js(wc, 'window.boardSpike.env()')).colorScheme;
      const img = await wc.capturePage();
      const file = save(`board-${theme}.png`, img.toPNG());
      check(`screenshot ${theme} theme`, scheme === theme && !img.isEmpty(), { scheme, file });
    }
    nativeTheme.themeSource = 'system';

    // J. Runtime DPR change (Wayland native gives 1.7, XWayland 1.0; offscreen is always 1.0,
    // so page zoom stands in): the ink canvas must re-scale its backing store and redraw.
    wc.setZoomFactor(1.7);
    await frames(wc, 6);
    const zoomed = await js(wc, 'window.boardSpike.env()');
    M.dprChange = { dpr: zoomed.dpr, canvasScale: zoomed.canvasScale };
    check('ink canvas re-scales when devicePixelRatio changes at runtime', Math.abs(zoomed.dpr - 1.7) < 0.01 && Math.abs(zoomed.canvasScale - zoomed.dpr) < 0.01, M.dprChange);
    save('board-dpr1.7.png', (await wc.capturePage()).toPNG());
    wc.setZoomFactor(1);

    check('no network requests (fully offline)', network.length === 0, network);
    report.ok = report.checks.every((c) => c.pass);
  } catch (err) {
    check('self-test completed', false, String(err && err.stack ? err.stack : err));
  }
  const dsf = app.commandLine.getSwitchValue('force-device-scale-factor');
  const file = save(`selftest-${process.env.XDG_SESSION_TYPE || process.platform}-${ozone}${dsf ? `-dsf${dsf}` : ''}.json`, report);
  log('report:', file);
  log(report.ok ? 'SELF-TEST OK' : 'SELF-TEST FAILED');
  app.exit(report.ok ? 0 : 1);
}

void app.whenReady().then(() => {
  log('ready', JSON.stringify(environment()));
  const win = createWindow();
  if (selfTest) {
    setTimeout(() => {
      log('SELF-TEST TIMEOUT');
      app.exit(2);
    }, 90000).unref();
    win.webContents.once('did-finish-load', () => void runSelfTest(win));
  }
});

app.on('window-all-closed', () => app.quit());
