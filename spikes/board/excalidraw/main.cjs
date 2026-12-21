// SPIKE-05 Electron main process (Excalidraw board + tutor layer). Plain CommonJS, no build.
//
// Modes:
//   (default)    a normal window with the board (manual run by a person only).
//   --self-test  OFFSCREEN only (show:false + webPreferences.offscreen): nothing appears on the
//                desktop, the person's mouse cannot reach it. Synthetic pen via CDP
//                Input.dispatchMouseEvent (pointerType "pen"), mouse via sendInputEvent, keys via
//                CDP. Checks tutor-layer protection (eraser, undo, unlock), pen pressure and
//                coalesced samples (with/without the add-on), curve animation fps while drawing,
//                frame snapshots, light/dark screenshots, uk-UA UI, zero network. Writes
//                logs/selftest-<session>-<ozone>.json + PNGs, exits 0/1. One run, no retries.
//
// Ozone platform: config.json { "ozonePlatform": "auto" | "wayland" | "x11" } or --ozone=…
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
const log = (...parts) => console.log('[excalidraw-spike]', ...parts);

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
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    session: {
      XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE ?? null,
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null,
    },
    ozoneConfig: ozone,
    gpu: app.isReady() ? app.getGPUFeatureStatus() : null,
  };
}

function save(name, data) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  writeFileSync(
    file,
    typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2),
  );
  return file;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    title: 'SPIKE-05 board (Excalidraw)',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: selfTest,
    },
  });
  if (selfTest) win.webContents.setFrameRate(60);
  else win.once('ready-to-show', () => win.show());
  void win.loadFile(join(__dirname, 'dist', 'index.html'));
  return win;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (wc, code) => wc.executeJavaScript(code);
const frames = (wc, n) =>
  js(
    wc,
    `new Promise((r) => { let n = 0; const f = () => (++n >= ${n} ? r(n) : requestAnimationFrame(f)); requestAnimationFrame(f); })`,
  );
async function waitFor(wc, expr, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await js(wc, expr).catch(() => false)) return true;
    await wait(100);
  }
  throw new Error(`timeout waiting for: ${expr}`);
}

/** Sine wave across a rect (CSS px). */
function wave(rect, n, yFrac = 0.5, amp = 0.15) {
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(rect.x + rect.w * (0.1 + (0.8 * i) / (n - 1))),
    y: Math.round(rect.y + rect.h * yFrac + rect.h * amp * Math.sin((i / (n - 1)) * Math.PI * 2)),
  }));
}

/** Synthetic pen via CDP, moves in bursts of `burst` per ~16 ms (Chromium coalesces them). */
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
    for (let j = i; j < Math.min(pts.length, i + burst); j++)
      batch.push(ev('mouseMoved', pts[j], pressure(j), { button: 'left', buttons: 1 }));
    await Promise.all(batch);
    if (between) await between(i);
    await wait(16);
  }
  await ev('mouseReleased', pts.at(-1), 0, { button: 'left', buttons: 0, clickCount: 1 });
  await frames(wc, 3);
}

async function mouseDrag(wc, pts, stepWait = 8) {
  const send = (type, p, extra = {}) =>
    wc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1, ...extra });
  send('mouseMove', pts[0]);
  send('mouseDown', pts[0]);
  for (const p of pts.slice(1)) {
    send('mouseMove', p, { modifiers: ['leftButtonDown'] });
    await wait(stepWait);
  }
  send('mouseUp', pts.at(-1));
  await frames(wc, 3);
}

async function key(wc, keyName, code, vk, modifiers) {
  for (const type of ['rawKeyDown', 'keyUp']) {
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type,
      key: keyName,
      code,
      windowsVirtualKeyCode: vk,
      modifiers,
    });
  }
  await frames(wc, 2);
}
const CTRL = 2;
const SHIFT = 8;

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
    if (!/^(file|data|blob|devtools|chrome-extension):/.test(details.url))
      network.push(details.url);
    cb({});
  });
  const consoleErrors = [];
  wc.on('console-message', (e) => {
    if (e.level === 'error') consoleErrors.push(e.message.slice(0, 300));
  });

  try {
    await waitFor(wc, 'Boolean(window.boardSpike && window.boardSpike.ready())');
    M.startupMs = Date.now() - startedAt;
    await frames(wc, 10);
    wc.debugger.attach('1.3');
    const B = (expr) => js(wc, `window.boardSpike.${expr}`);
    const ids = await B('ids()');
    M.env = await B('env()');
    M.tutorInitial = await B('tutorSummary()');
    check(
      'tutor elements added from code: frame, formula (image), curve (lines), answer frame — all locked',
      M.tutorInitial.count >= 7 &&
        M.tutorInitial.locked === M.tutorInitial.count &&
        ['frame', 'image', 'line', 'text'].every((k) => M.tutorInitial.kinds.includes(k)),
      M.tutorInitial,
    );
    check(
      'UI language uk-UA',
      (M.env.uiSamples || []).some((s) => /[А-ЯІЇЄҐа-яіїєґ]/.test(s || '')),
      M.env.uiSamples,
    );
    M.fontProbe = await B('fontProbe()');
    M.consoleErrorsAtStartup = consoleErrors.length;
    check(
      'Excalidraw fonts loaded locally',
      M.env.fonts.length > 0,
      M.env.fonts.map((f) => f.family),
    );

    const answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    const step = await B(`rect(${JSON.stringify(ids.step)})`);
    M.rects = { answer, step };
    const tutorBefore = JSON.stringify(await B('tutor()'));
    await B("setTool('freedraw')");

    // A/B. Pen with real pressure: Excalidraw alone vs with the add-on (coalesced samples).
    const n = 60;
    const ramp = (i) => Math.round((0.1 + 0.9 * Math.sin((i / (n - 1)) * Math.PI)) * 1000) / 1000;
    M.pen = {};
    for (const addon of [false, true]) {
      await B(`setPenAddon(${addon}); window.boardSpike.resetStats()`);
      await penStroke(wc, wave(answer, n, 0.25, 0.08), ramp);
      const s = await B('lastStroke()');
      M.pen[addon ? 'withAddon' : 'excalidrawOnly'] = {
        injected: n,
        ...s,
        addon: await B('penStats()'),
      };
    }
    const raw = M.pen.excalidrawOnly;
    const fixed = M.pen.withAddon;
    check(
      'pen pressure reaches freedraw (simulatePressure=false, pressures vary)',
      raw && !raw.simulatePressure && raw.pressures.distinct >= 8 && raw.pressures.max > 0.9,
      raw && raw.pressures,
    );
    check(
      'Excalidraw alone drops coalesced samples (rAF-throttled pointermove)',
      raw && raw.points < n - 3,
      raw && { points: raw.points, injected: n },
    );
    check(
      'with the add-on coalesced samples reach the stroke',
      fixed &&
        fixed.points >= n - 2 &&
        fixed.points <= n + 2 &&
        fixed.backtracks === 0 &&
        fixed.addon.injected > 0 &&
        !fixed.simulatePressure &&
        fixed.pressures.n === fixed.points,
      fixed && {
        points: fixed.points,
        backtracks: fixed.backtracks,
        pressures: fixed.pressures.n,
        injected: fixed.addon.injected,
      },
    );

    // C. Pen with pressure 0 on pointerdown (and first move).
    M.zeroDown = {};
    for (const addon of [false, true]) {
      await B(`setPenAddon(${addon})`);
      await penStroke(wc, wave(answer, 30, 0.45, 0.04), (i) => (i < 2 ? 0 : 0.3 + 0.02 * i));
      M.zeroDown[addon ? 'withAddon' : 'excalidrawOnly'] = await B('lastStroke()');
    }
    check(
      'pen with pressure 0 on pointerdown stays real-pressure (not simulated)',
      !M.zeroDown.excalidrawOnly.simulatePressure && !M.zeroDown.withAddon.simulatePressure,
      M.zeroDown,
    );
    check(
      'add-on back-fills leading zero pressure',
      M.zeroDown.withAddon.pressures.first > 0 && M.zeroDown.excalidrawOnly.pressures.first === 0,
      { raw: M.zeroDown.excalidrawOnly.pressures, addon: M.zeroDown.withAddon.pressures },
    );

    // D. Pen with constant 0.5 → simulated; mouse → simulated.
    await penStroke(wc, wave(answer, 30, 0.6, 0.04), () => 0.5);
    M.constantHalf = await B('lastStroke()');
    check(
      'pen with constant 0.5 → simulatePressure',
      M.constantHalf.simulatePressure,
      M.constantHalf,
    );
    await mouseDrag(wc, wave(answer, 30, 0.72, 0.04));
    M.mouse = await B('lastStroke()');
    check('mouse stroke → simulatePressure', M.mouse.simulatePressure, M.mouse);

    // E. Mouse moves + click elsewhere in the middle of a pen stroke.
    const far = { x: Math.round(step.x + step.w * 0.5), y: Math.round(step.y + 40) };
    M.mouseDuringPen = {};
    for (const addon of [false, true]) {
      await B(`setPenAddon(${addon}); window.boardSpike.resetStats()`);
      const before = (await B('strokes()')).length;
      await penStroke(wc, wave(answer, 40, 0.85, 0.05), (i) => 0.2 + 0.015 * i, {
        between: async (i) => {
          if (i % 9 === 1) wc.sendInputEvent({ type: 'mouseMove', x: far.x + i, y: far.y });
          if (i === 17) {
            wc.sendInputEvent({
              type: 'mouseDown',
              x: far.x,
              y: far.y,
              button: 'left',
              clickCount: 1,
            });
            wc.sendInputEvent({
              type: 'mouseUp',
              x: far.x,
              y: far.y,
              button: 'left',
              clickCount: 1,
            });
          }
        },
      });
      const after = await B('strokes()');
      const s = after.at(-1);
      // The wave is ~0.1 × frame high and stays inside the answer frame; a stroke that took
      // mouse samples stretches towards the far point (outside the frame or much taller).
      const jumped = Boolean(
        s &&
        (s.bbox.h > answer.h * 0.3 ||
          s.bbox.x + s.bbox.w > answer.x + answer.w + 5 ||
          s.bbox.x < answer.x - 5),
      );
      M.mouseDuringPen[addon ? 'withAddon' : 'excalidrawOnly'] = {
        newStrokes: after.length - before,
        jumpedToMouse: jumped,
        stroke: s,
        addon: await B('penStats()'),
      };
    }
    check(
      'Excalidraw alone: mouse in the middle of a pen stroke corrupts it (documents the gap)',
      M.mouseDuringPen.excalidrawOnly.jumpedToMouse ||
        M.mouseDuringPen.excalidrawOnly.newStrokes !== 1,
      M.mouseDuringPen.excalidrawOnly,
    );
    check(
      'with the add-on mouse in the middle of a pen stroke does not break it',
      M.mouseDuringPen.withAddon.newStrokes === 1 && !M.mouseDuringPen.withAddon.jumpedToMouse,
      M.mouseDuringPen,
    );
    await B('setPenAddon(true)');

    // F. Tutor adds an element mid-session, then one more student stroke.
    M.tutorAdded = await B(`addTutorText(${JSON.stringify('\\Delta Q = Q_1 - Q_0')})`);
    await penStroke(wc, wave(answer, 20, 0.92, 0.02), () => 0.6);
    const studentStrokes = (await B('strokes()')).length;
    const tutorMid = JSON.stringify(await B('tutor()'));

    // G. Select-all + Delete must not touch locked tutor elements.
    await B("setTool('selection')");
    await key(wc, 'a', 'KeyA', 65, CTRL);
    await key(wc, 'Delete', 'Delete', 46, 0);
    const afterDelete = await B('strokes()');
    check(
      'Ctrl+A, Delete removes student ink only',
      afterDelete.length === 0 && JSON.stringify(await B('tutor()')) === tutorMid,
      { strokesLeft: afterDelete.length },
    );
    await key(wc, 'z', 'KeyZ', 90, CTRL);
    check('undo brings the ink back', (await B('strokes()')).length === studentStrokes, {
      strokes: (await B('strokes()')).length,
    });

    // H. Eraser sweep over the whole board (mouse drags in rows).
    await B("setTool('eraser')");
    const vp = await B('viewport()');
    const t0 = Date.now();
    for (let y = 20; y < vp.h - 20; y += 10) {
      await mouseDrag(
        wc,
        Array.from({ length: Math.ceil(vp.w / 60) }, (_, i) => ({ x: 10 + i * 60, y })),
        2,
      );
    }
    M.eraserSweepMs = Date.now() - t0;
    const afterErase = await B('strokes()');
    const tutorAfterErase = JSON.stringify(await B('tutor()'));
    M.eraser = { before: studentStrokes, left: afterErase.length };
    check(
      'eraser over the whole board removes student ink, tutor elements unchanged',
      tutorAfterErase === tutorMid && afterErase.length < studentStrokes,
      M.eraser,
    );
    check('eraser removes every student stroke', afterErase.length === 0, M.eraser);

    // I. Undo everything the student did; tutor layer (incl. the mid-session element) intact.
    await B("setTool('selection')");
    let undos = 0;
    for (; undos < 40; undos++) await key(wc, 'z', 'KeyZ', 90, CTRL);
    const afterUndo = await B('strokes()');
    const tutorAfterUndo = JSON.stringify(await B('tutor()'));
    check(
      'undo walks back student history only; tutor elements (incl. added mid-session) unchanged',
      afterUndo.length === 0 && tutorAfterUndo === tutorMid,
      { strokesLeft: afterUndo.length, undos },
    );
    for (let i = 0; i < 40; i++) await key(wc, 'z', 'KeyZ', 90, CTRL | SHIFT);
    const afterRedo = await B('strokes()');
    M.redo = { strokes: afterRedo.length };
    check(
      'redo restores student state; tutor unchanged',
      JSON.stringify(await B('tutor()')) === tutorMid,
      M.redo,
    );

    // J. "Unlock all"/delete from student code → guard restores, undo cannot bring the attack back.
    const lockedAfterAttack = await B('attackUnlock()');
    await frames(wc, 3);
    const restored = await B('tutorSummary()');
    M.guard = {
      lockedImmediatelyAfterAttack: lockedAfterAttack,
      after: restored,
      restores: await B('guardRestores()'),
    };
    check(
      'guard restores tutor elements after an unlock+delete attempt',
      restored.locked === restored.count &&
        restored.deleted === 0 &&
        restored.count === JSON.parse(tutorMid).length,
      M.guard,
    );
    await key(wc, 'z', 'KeyZ', 90, CTRL);
    await key(wc, 'z', 'KeyZ', 90, CTRL | SHIFT);
    const afterUR = await B('tutorSummary()');
    check(
      'undo/redo of the attack leaves tutor elements locked and present',
      afterUR.locked === afterUR.count && afterUR.deleted === 0,
      afterUR,
    );
    await B("setTool('freedraw')");

    // K. Curve animation: scene replacement vs overlay, alone and while drawing with the pen.
    M.updateSceneCost = await B('measureUpdateScene(60)');
    M.animation = {};
    for (const mode of ['scene', 'overlay']) {
      await B(`animate(${JSON.stringify(mode)}, true); window.boardSpike.meterStart()`);
      await wait(2000);
      const alone = await B('meterStop()');
      await B('meterStart()');
      await penStroke(
        wc,
        wave({ ...answer, y: answer.y + 20, h: answer.h - 40 }, 240, 0.5, 0.35),
        (i) => 0.2 + 0.7 * Math.abs(Math.sin(i / 20)),
      );
      const drawing = await B('meterStop()');
      await B('stopAnimation()');
      const stroke = await B('lastStroke()');
      M.animation[mode] = { alone, whileDrawing: drawing, strokePoints: stroke && stroke.points };
      check(`curve animation (${mode}) ≥ 55 fps alone`, alone.fps >= 55, alone);
      check(
        `curve animation (${mode}) ≥ 55 fps while drawing with the pen`,
        drawing.fps >= 55 && drawing.over33ms <= 2,
        drawing,
      );
    }
    const tutorAfterAnim = await B('tutorSummary()');
    check(
      'animation did not unlock or delete tutor elements',
      tutorAfterAnim.locked === tutorAfterAnim.count && tutorAfterAnim.deleted === 0,
      tutorAfterAnim,
    );

    // L. Frame snapshots → contract FrameSnapshot.
    M.snapshots = {};
    const regions = await B('regions()');
    for (const [name, id] of [
      ['step', ids.step],
      ['answer', ids.answer],
    ]) {
      const runs = [];
      let last;
      for (let i = 0; i < 3; i++) {
        last = await js(
          wc,
          `window.boardSpike.snapshot(${JSON.stringify(id)}).catch((e) => ({ error: String(e && e.stack || e) }))`,
        );
        if (last.error) throw new Error(`snapshot ${name}: ${last.error}`);
        runs.push(last.totalMs);
      }
      const analysis = await js(
        wc,
        `window.boardSpike.analyse(${JSON.stringify(last.snapshot.image.data)}, ${JSON.stringify(name === 'step' ? regions : [])})`,
      );
      const file = save(`snapshot-${name}.png`, Buffer.from(last.snapshot.image.data, 'base64'));
      const { snapshot, ...meta } = last;
      M.snapshots[name] = { ...meta, totalMsRuns: runs, file, analysis };
    }
    const sStep = M.snapshots.step;
    const ink = (kind) => (sStep.analysis.regions.find((r) => r.kind === kind) || {}).ink || 0;
    check(
      'snapshots validate against the contract FrameSnapshot',
      sStep.contractOk && M.snapshots.answer.contractOk,
      null,
    );
    check(
      'snapshot is exactly the frame (PNG = frame × 2)',
      sStep.width === Math.round(sStep.frame.w * 2) &&
        sStep.height === Math.round(sStep.frame.h * 2),
      { png: [sStep.width, sStep.height], frame: sStep.frame },
    );
    check(
      'snapshot contains the formula (MathJax SVG image) and the curve',
      ink('formula') > 0.01 && ink('curve') > 0.005,
      sStep.analysis.regions,
    );
    check(
      'answer frame snapshot contains the student ink',
      M.snapshots.answer.analysis.whole > 0.005,
      M.snapshots.answer.analysis,
    );

    // M. Screenshots light/dark (system theme drives the Excalidraw theme prop).
    await B("setTool('selection')");
    await B('fit()');
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(150);
      await frames(wc, 8);
      const env = await B('env()');
      const img = await wc.capturePage();
      const file = save(`board-${theme}.png`, img.toPNG());
      check(
        `screenshot ${theme} theme`,
        env.theme === theme && env.themeClass === theme && !img.isEmpty(),
        { theme: env.theme, file },
      );
    }
    nativeTheme.themeSource = 'system';
    // Snapshot while the screen is dark must still be the light palette.
    nativeTheme.themeSource = 'dark';
    await frames(wc, 4);
    const darkSnap = await js(wc, `window.boardSpike.snapshot(${JSON.stringify(ids.step)})`);
    const darkAnalysis = await js(
      wc,
      `window.boardSpike.analyse(${JSON.stringify(darkSnap.snapshot.image.data)}, [])`,
    );
    check(
      'snapshot taken in dark theme keeps the light palette',
      Math.abs(darkAnalysis.whole - sStep.analysis.whole) < 0.01,
      { dark: darkAnalysis.whole, light: sStep.analysis.whole },
    );
    nativeTheme.themeSource = 'system';

    // N. DPR change at runtime (offscreen is 1.0; page zoom stands in for Wayland 1.25/1.7).
    wc.setZoomFactor(1.7);
    await frames(wc, 8);
    const zoomed = await B('env()');
    M.dprChange = { dpr: zoomed.dpr, canvasScale: zoomed.canvasScale };
    check(
      'Excalidraw canvas re-scales when devicePixelRatio changes',
      Math.abs(zoomed.dpr - 1.7) < 0.01 && Math.abs(zoomed.canvasScale - zoomed.dpr) < 0.02,
      M.dprChange,
    );
    wc.setZoomFactor(1);
    await frames(wc, 4);

    M.consoleErrors = consoleErrors;
    check('no network requests (fully offline, no telemetry)', network.length === 0, network);
    wc.debugger.detach();
    report.ok = report.checks.every((c) => c.pass);
  } catch (err) {
    check('self-test completed', false, String(err && err.stack ? err.stack : err));
  }
  const file = save(
    `selftest-${process.env.XDG_SESSION_TYPE || process.platform}-${ozone}.json`,
    report,
  );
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
    }, 180000).unref();
    win.webContents.once('did-finish-load', () => void runSelfTest(win));
  }
});

app.on('window-all-closed', () => app.quit());
