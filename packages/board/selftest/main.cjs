// Offscreen self-test of @tutor/board (BOARD-01). Electron main process, plain CommonJS.
//
// OFFSCREEN ONLY: `show: false` + `webPreferences.offscreen` — nothing appears on the desktop
// and the person's mouse cannot reach the window. One run, no retries, exits 0 (all checks
// pass) / 1 (a check failed) / 2 (timeout or setup error).
// Input: pen via CDP `Input.dispatchMouseEvent` (pointerType "pen"), mouse via sendInputEvent
// and CDP (right click for the context menu), keys via CDP `Input.dispatchKeyEvent`.
//
// Options: --out-dir=<dir> (report + PNGs, default selftest/dist/report), --no-sandbox (CI),
//          --evidence=<dir> (copy screenshots there), --ozone=auto|wayland|x11 (Linux).
// Chromium switches pass through, e.g. --in-process-gpu or --disable-gpu (see "GPU mode" below).
//
// GPU mode (BOARD-05, ADR 0005). The fps gate (≥ 55 fps of the curve animation while drawing)
// is a property of the board on a GPU-composited page, as the app runs. Two environments are
// known where that is not what runs:
// - A sandboxed agent shell where Chromium's separate GPU process cannot start (its sandbox
//   needs namespaces the outer sandbox forbids): the page never gets an animation frame and the
//   test times out. `--in-process-gpu` runs the GPU thread inside the browser process: GPU
//   compositing stays on and the fps gate applies (measured 60 fps, as SPIKE-05).
// - `--disable-gpu` (or a machine without GL): software compositing. Copying a 1280×860
//   offscreen frame in software caps the frame rate below 60 for any full-window canvas — the
//   SPIKE-05 page drops to 17–23 fps there too, with < 1 ms of JS per frame. In that mode the
//   gate checks the board's own share instead: main-thread work per frame (rAF callbacks incl.
//   Excalidraw's render, p95) must fit the 60 fps budget with room to spare (≤ 8 ms). fps is
//   still measured and reported.
const { app, BrowserWindow, nativeTheme, session } = require('electron');
const { existsSync, mkdirSync, readdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const argv = process.argv.slice(1);
const option = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const distDir = join(__dirname, 'dist');
const outDir = resolve(option('out-dir') ?? join(distDir, 'report'));
const evidenceDir = option('evidence') ? resolve(option('evidence')) : null;
const ozone = option('ozone') ?? 'auto';
const startedAt = Date.now();
/** Main-thread budget per frame when compositing is software (see "GPU mode" above). */
const SOFTWARE_RAF_WORK_P95_MS = 8;
const log = (...parts) => console.log('[board-selftest]', ...parts);

if (process.platform === 'linux') {
  if (ozone === 'auto') app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  else app.commandLine.appendSwitch('ozone-platform', ozone);
}
// CI runners (Ubuntu 24.04 AppArmor, no SUID chrome-sandbox) cannot start Chromium's sandbox.
// Only for this offscreen test page, never for the app.
if (argv.includes('--no-sandbox')) app.commandLine.appendSwitch('no-sandbox');

function save(dir, name, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(
    file,
    typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2),
  );
  return file;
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

/** Straight horizontal line across a rect (CSS px) — perpendicular to vertical column scans. */
function horizontalLine(rect, n, yFrac = 0.5) {
  const y = Math.round(rect.y + rect.h * yFrac);
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(rect.x + rect.w * (0.1 + (0.8 * i) / (n - 1))),
    y,
  }));
}

/** Synthetic pen via CDP, moves in bursts of `burst` per ~16 ms (Chromium coalesces them). */
async function penStroke(wc, pts, pressure, { burst = 4, between } = {}) {
  const ev = (type, p, force, extra = {}) =>
    wc.debugger.sendCommand('Input.dispatchMouseEvent', {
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

async function click(wc, p, button = 'left') {
  const ev = (type, buttons) =>
    wc.debugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      x: p.x,
      y: p.y,
      button,
      buttons,
      clickCount: 1,
      pointerType: 'mouse',
    });
  await ev('mouseMoved', 0);
  await ev('mousePressed', button === 'right' ? 2 : 1);
  await ev('mouseReleased', 0);
  await frames(wc, 4);
}

async function key(wc, keyName, code, vk, modifiers = 0, text) {
  for (const type of ['rawKeyDown', 'char', 'keyUp']) {
    if (type === 'char' && !text) continue;
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type,
      key: keyName,
      code,
      windowsVirtualKeyCode: vk,
      modifiers,
      ...(type === 'char' ? { text, unmodifiedText: text } : {}),
    });
  }
  await frames(wc, 2);
}
const CTRL = 2;
const SHIFT = 8;
const undo = (wc) => key(wc, 'z', 'KeyZ', 90, CTRL);
const redo = (wc) => key(wc, 'z', 'KeyZ', 90, CTRL | SHIFT);
const escape = (wc) => key(wc, 'Escape', 'Escape', 27);

async function runSelfTest(win) {
  const wc = win.webContents;
  const report = {
    ok: false,
    environment: {
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      ozone,
      gpuFeatures: app.getGPUFeatureStatus(),
      switches: argv.filter((a) => a.startsWith('--')),
    },
    checks: [],
    measurements: {},
  };
  const M = report.measurements;
  const check = (name, pass, detail) => {
    report.checks.push({ name, pass: Boolean(pass), detail });
    log(pass ? 'PASS' : 'FAIL', name, JSON.stringify(detail));
  };
  const network = [];
  const localFonts = [];
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (/^file:.*\/fonts\//.test(details.url))
      localFonts.push(details.url.replace(/^.*\/fonts\//, ''));
    if (!/^(file|data|blob|devtools|chrome-extension):/.test(details.url))
      network.push(details.url);
    cb({});
  });
  const consoleErrors = [];
  wc.on('console-message', (e) => {
    if (e.level === 'error') consoleErrors.push(String(e.message).slice(0, 300));
  });

  try {
    await waitFor(wc, 'Boolean(window.boardTest && window.boardTest.ready())');
    M.startupMs = Date.now() - startedAt;
    await frames(wc, 10);
    wc.debugger.attach('1.3');
    const B = (expr) => js(wc, `window.boardTest.${expr}`);
    const ids = await B('ids()');
    const env = await B('env()');
    M.env = env;

    // 0. Pen on start & wide (1280+) layout unchanged (BOARD-14).
    const initialTool = await B('tool()');
    const initialFrames = await B('sceneFrameRects()');
    M.board14Start = { initialTool, initialFrames };
    check('active tool is freedraw after initialisation completes', initialTool === 'freedraw', {
      initialTool,
    });
    check(
      'layout at 1280+ matches previous side-by-side positions',
      initialFrames[ids.step] &&
        initialFrames[ids.answer] &&
        initialFrames[ids.step].x === 40 &&
        initialFrames[ids.step].w === 560 &&
        initialFrames[ids.answer].x === 648 &&
        initialFrames[ids.answer].y === 40 &&
        initialFrames[ids.answer].w === 480,
      initialFrames,
    );

    // 1. Tutor layer: added through BoardApi, locked, tagged.
    const t0 = await B('tutorSummary()');
    M.tutorInitial = t0;
    check(
      'tutor layer via BoardApi: frame, formula (MathJax SVG image), text, answer frame — all locked',
      t0.count === 4 &&
        t0.locked === 4 &&
        ['frame', 'image', 'text'].every((k) => t0.kinds.includes(k)),
      t0,
    );
    check(
      'UI language uk-UA',
      (env.uiSamples || []).some((s) => /[А-ЯІЇЄҐа-яіїєґ]/.test(s || '')),
      env.uiSamples,
    );
    check('Excalidraw fonts load locally', env.fonts.includes('Excalifont'), env.fonts);

    // 2. BoardApi facade: validation and typed errors on the real board.
    const probe = await B('apiProbe()');
    M.apiProbe = probe;
    check(
      'BoardApi rejects unsupported primitives/annotate with unsupported_primitive, unknown curve with unknown_curve, coordinates with invalid_input, kind change with kind_mismatch',
      probe.series === 'unsupported_primitive' &&
        probe.unknownCurve === 'unknown_curve' &&
        probe.annotate === 'unsupported_primitive' &&
        probe.coords === 'invalid_input' &&
        probe.kind === 'kind_mismatch' &&
        probe.missing === 'not_found',
      probe,
    );
    check(
      'BoardApi renders invalid LaTeX as marked text with a warning without throwing or rolling back',
      probe.badLatex === 'ok' &&
        probe.badLatexType === 'text' &&
        probe.badLatexText === '⚠ \\frac{' &&
        probe.badLatexWarning === true &&
        probe.badLatexWarningCode === 'latex_invalid' &&
        typeof probe.badLatexWarningMessage === 'string' &&
        !probe.badLatexWarningMessage.includes('\\frac{'),
      probe,
    );
    check(
      'BoardApi.update re-renders the element in place',
      probe.update === 'ok' &&
        /Ціна\?$/.test(probe.updatedText || '') &&
        probe.after === probe.before,
      probe,
    );

    let answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    let formula = await B(`rect(${JSON.stringify(ids.formula)})`);
    let note = await B(`rect(${JSON.stringify(ids.note)})`);
    M.rects = { answer, formula, note };

    // 3. Pen add-on: coalesced samples, real pressure, back-filled start, no zero tail, mouse filter.
    await B("setTool('freedraw')");
    const n = 60;
    const ramp = (i) =>
      Math.round((0.1 + 0.9 * Math.sin((i / (n - 1)) * Math.PI * 0.9)) * 1000) / 1000;
    await B('resetPen()');
    await penStroke(wc, wave(answer, n, 0.2, 0.06), ramp);
    const s1 = await B('lastStroke()');
    M.penStroke = { stroke: s1, addon: await B('penStats()') };
    check(
      'pen:pressure reaches freedraw (simulatePressure=false, pressures vary)',
      s1 && !s1.simulatePressure && s1.pressures.distinct >= 8,
      s1 && s1.pressures,
    );
    check(
      'pen:coalesced samples reach the stroke (points ≈ samples, no backtracks)',
      s1 && s1.points >= n - 2 && s1.points <= n + 3 && s1.backtracks === 0,
      s1 && { points: s1.points, injected: n },
    );
    check(
      'pen:no zero-pressure tail at pointerup',
      s1 && s1.pressures.last > 0 && M.penStroke.addon.tailsFixed >= 1,
      s1 && s1.pressures,
    );

    await penStroke(wc, wave(answer, 30, 0.35, 0.04), (i) => (i < 2 ? 0 : 0.3 + 0.02 * i));
    const z = await B('lastStroke()');
    check(
      'pen:pressure 0 on pointerdown is back-filled, not simulated',
      z && !z.simulatePressure && z.pressures.first > 0,
      z && z.pressures,
    );

    await mouseDrag(wc, wave(answer, 30, 0.5, 0.04));
    const mouse = await B('lastStroke()');
    check(
      'pen:mouse stroke uses simulated pressure',
      mouse && mouse.simulatePressure,
      mouse && mouse.pressures,
    );

    const far = { x: Math.round(note.x + note.w * 0.5), y: Math.round(note.y - 30) };
    const before = (await B('strokes()')).length;
    await penStroke(wc, wave(answer, 40, 0.65, 0.05), (i) => 0.2 + 0.015 * i, {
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
          wc.sendInputEvent({ type: 'mouseUp', x: far.x, y: far.y, button: 'left', clickCount: 1 });
        }
      },
    });
    const after = await B('strokes()');
    const ms = after.at(-1);
    // Stroke boxes are in scene units, so compare with the frame in scene units too: `answer` is
    // on screen, and the two differ as soon as the view is scrolled.
    const answerScene = (await B('sceneFrameRects()'))[ids.answer];
    const jumped = Boolean(
      ms &&
      (ms.bbox.h > answerScene.h * 0.3 ||
        ms.bbox.x + ms.bbox.w > answerScene.x + answerScene.w + 5 ||
        ms.bbox.x < answerScene.x - 5),
    );
    check(
      'pen:mouse in the middle of a pen stroke does not break it',
      after.length - before === 1 && !jumped,
      { newStrokes: after.length - before, stroke: ms },
    );

    // 4. Ink over tutor elements → eraser over the formula → undo/redo: tutor unchanged.
    // The properties island (stroke width, opacity) sits on the left: bring the formula to the
    // middle of the viewport so the pen lands on the canvas over it.
    await B(`focus(${JSON.stringify(ids.formula)})`);
    await frames(wc, 4);
    formula = await B(`rect(${JSON.stringify(ids.formula)})`);
    note = await B(`rect(${JSON.stringify(ids.note)})`);
    answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    M.rectsCentered = { answer, formula, note };
    const tutorBefore = JSON.stringify(await B('tutor()'));
    const overFormula = [0.3, 0.5, 0.7].map((f) => wave(formula, 24, f, 0.1));
    for (const pts of overFormula) await penStroke(wc, pts, () => 0.6);
    const overNote = wave(note, 20, 0.5, 0.2);
    await penStroke(wc, overNote, () => 0.6);
    const withInk = await B('strokes()');
    const inkOnTutor = withInk.length - after.length;
    check('ink drawn over the formula and the text (4 strokes)', inkOnTutor === 4, { inkOnTutor });

    await B("setTool('eraser')");
    await frames(wc, 3);
    M.eraserTool = await B('tool()');
    for (const pts of [...overFormula, overNote]) await mouseDrag(wc, pts, 4);
    const afterErase = await B('strokes()');
    const tutorAfterErase = JSON.stringify(await B('tutor()'));
    M.eraserOverFormula = { before: withInk.length, after: afterErase.length };
    check(
      'eraser over the formula: ink over it is erased, the formula and the rest of the tutor layer are unchanged',
      afterErase.length === after.length && tutorAfterErase === tutorBefore,
      M.eraserOverFormula,
    );

    await B("setTool('selection')");
    // At most one history entry per eraser drag (a drag can take two close strokes at once).
    let undos = 0;
    while (undos < overFormula.length + 1 && (await B('strokes()')).length < withInk.length) {
      await undo(wc);
      undos++;
    }
    const afterUndo1 = await B('strokes()');
    check(
      'undo after erasing brings the ink back; tutor elements unchanged',
      afterUndo1.length === withInk.length && JSON.stringify(await B('tutor()')) === tutorBefore,
      { strokes: afterUndo1.length, undos },
    );

    // Tutor adds a formula mid-session; the student's undo must never remove it.
    M.midSession = await B(`addTutorFormula(${JSON.stringify('\\Delta Q = Q_1 - Q_0')})`);
    await frames(wc, 3);
    const tutorMid = JSON.stringify(await B('tutor()'));
    for (let i = 0; i < 40; i++) await undo(wc);
    const allUndone = await B('strokes()');
    const tutorAfterUndo = JSON.stringify(await B('tutor()'));
    check(
      'undo walks back student history only; tutor layer (incl. mid-session formula) unchanged',
      allUndone.length === 0 && tutorAfterUndo === tutorMid,
      { strokesLeft: allUndone.length, tutor: (await B('tutorSummary()')).count },
    );
    for (let i = 0; i < 40; i++) await redo(wc);
    const allRedone = await B('strokes()');
    // Redo replays the whole student history up to its latest entry (after the erasing).
    check(
      'redo replays the student history; tutor layer unchanged',
      allRedone.length === afterErase.length && JSON.stringify(await B('tutor()')) === tutorMid,
      { strokes: allRedone.length, expected: afterErase.length },
    );

    // 5. Select all + Delete removes the student ink only.
    await key(wc, 'a', 'KeyA', 65, CTRL);
    await key(wc, 'Delete', 'Delete', 46);
    const afterDelete = await B('strokes()');
    check(
      'Ctrl+A, Delete removes student ink only',
      afterDelete.length === 0 && JSON.stringify(await B('tutor()')) === tutorMid,
      { strokesLeft: afterDelete.length },
    );
    await undo(wc);

    // 6. The real "Unlock all" from the canvas context menu (right click through CDP).
    // "Unlock all" is offered only when nothing is selected (Excalidraw's predicate): a left
    // click on the bare canvas clears the selection first, as a student would.
    const g0 = await B('guardStats()');
    const empty = await B('emptyPoint()');
    M.emptyPoint = empty;
    await click(wc, empty);
    await click(wc, empty, 'right');
    const ctx = await B('ui()');
    M.contextMenu = ctx.contextMenu;
    const item = await B(`center('.context-menu .context-menu-item', 'Розблокувати все')`);
    check('context menu offers "Розблокувати все"', Boolean(item), ctx.contextMenu);
    if (item) await click(wc, item);
    await frames(wc, 4);
    const g1 = await B('guardStats()');
    const sumUnlock = await B('tutorSummary()');
    M.unlockAll = { guardBefore: g0, guardAfter: g1, tutor: sumUnlock };
    check(
      '"Розблокувати все" via the context menu: guard re-locks every tutor element, semantics unchanged',
      g1.restores > g0.restores &&
        sumUnlock.locked === sumUnlock.count &&
        sumUnlock.deleted === 0 &&
        JSON.stringify(await B('tutor()')) === tutorMid,
      M.unlockAll,
    );
    await undo(wc);
    await redo(wc);
    const sumUR = await B('tutorSummary()');
    check(
      'undo/redo of "Unlock all" leaves the tutor layer locked and unchanged',
      sumUR.locked === sumUR.count && JSON.stringify(await B('tutor()')) === tutorMid,
      sumUR,
    );

    // 7. Guard is quiet when nothing happens (semantic compare, no version fights).
    const gIdle0 = await B('guardStats()');
    await wait(1000);
    await frames(wc, 10);
    const gIdle1 = await B('guardStats()');
    check('guard does not restore anything while idle', gIdle1.restores === gIdle0.restores, {
      gIdle0,
      gIdle1,
    });

    // 8. Offline UI (QUESTIONS п.19): menu, help, library, extra tools.
    // No menu button at all (BOARD-29), and the shortcut that offers to wipe the board is off.
    const menuButton = await B(`center('.main-menu-trigger')`);
    await key(wc, 'Delete', 'Delete', 46, CTRL);
    await frames(wc, 3);
    const wipeDialog = await B(`center('.confirm-dialog, .Dialog')`);
    const uiMenu = await B('ui()');
    M.uiMenu = uiMenu;
    check(
      'no main menu, no way to wipe the board, no external links',
      menuButton === null &&
        wipeDialog === null &&
        uiMenu.menuItems.length === 0 &&
        uiMenu.externalLinks.length === 0,
      { menuButton, wipeDialog, items: uiMenu.menuItems, links: uiMenu.externalLinks },
    );
    await escape(wc);
    await key(wc, '?', 'Slash', 191, SHIFT, '?');
    const uiHelp = await B('ui()');
    M.uiHelp = {
      helpDialog: uiHelp.helpDialog,
      openDialog: uiHelp.openDialog,
      links: uiHelp.externalLinks,
    };
    check(
      'help dialog ("?") opens and has no visible external links',
      uiHelp.helpDialog && uiHelp.externalLinks.length === 0,
      M.uiHelp,
    );
    await B('closeDialog()');
    await frames(wc, 3);
    M.uiBeforeExtra = await B('ui()');
    const extra = await B(`center('.App-toolbar__extra-tools-trigger')`);
    M.extraTrigger = extra;
    if (extra) await click(wc, extra);
    const uiExtra = await B('ui()');
    check(
      'extra tools: no web-embed / Mermaid entries',
      uiExtra.extraToolsOpen && !uiExtra.embeddableTool,
      { open: uiExtra.extraToolsOpen, embeddable: uiExtra.embeddableTool },
    );
    await escape(wc);
    await B('openLibrary()');
    await frames(wc, 6);
    const uiLib = await B('ui()');
    check(
      'library: no trigger, opening it programmatically is closed again, no help button',
      !uiLib.libraryTrigger &&
        !uiLib.libraryPanel &&
        !(uiLib.openSidebar && uiLib.openSidebar.tab === 'library') &&
        !uiLib.helpButton,
      {
        trigger: uiLib.libraryTrigger,
        panel: uiLib.libraryPanel,
        openSidebar: uiLib.openSidebar,
        help: uiLib.helpButton,
      },
    );

    // 9. Frame snapshots → contract FrameSnapshot (light palette, ×2, only this frame).
    await B("setTool('freedraw')");
    await B(`focus(${JSON.stringify(ids.answer)})`);
    await frames(wc, 4);
    answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    await penStroke(wc, wave(answer, 30, 0.8, 0.05), () => 0.7);
    M.snapshots = {};
    for (const [name, id] of [
      ['step', ids.step],
      ['answer', ids.answer],
    ]) {
      const s = await js(
        wc,
        `window.boardTest.snapshot(${JSON.stringify(id)}).catch((e) => ({ error: String(e && e.stack || e) }))`,
      );
      if (s.error) throw new Error(`snapshot ${name}: ${s.error}`);
      const region = name === 'step' ? await B('formulaInFrame()') : null;
      const analysis = await js(
        wc,
        `window.boardTest.analyse(${JSON.stringify(s.snapshot.image.data)}, ${JSON.stringify(region)})`,
      );
      const file = save(
        outDir,
        `snapshot-${name}.png`,
        Buffer.from(s.snapshot.image.data, 'base64'),
      );
      M.snapshots[name] = {
        width: s.width,
        height: s.height,
        frame: s.frame,
        ms: s.ms,
        answer: s.snapshot.answer,
        analysis,
        file,
        data: s.snapshot.image.data,
      };
    }
    const st = M.snapshots.step;
    check(
      'snapshot = exactly the frame ×2',
      st.width === Math.round(st.frame.w * 2) && st.height === Math.round(st.frame.h * 2),
      { png: [st.width, st.height], frame: st.frame },
    );
    check(
      'snapshot of the step frame contains the formula',
      st.analysis.region > 0.01,
      st.analysis,
    );
    check(
      'snapshot of the answer frame contains the student ink',
      M.snapshots.answer.analysis.whole > 0.003,
      M.snapshots.answer.analysis,
    );

    // 10. Screenshots light/dark (the system theme drives the board theme).
    await B("setTool('selection')");
    await B('fit()');
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(150);
      await frames(wc, 8);
      const e = await B('env()');
      const img = await wc.capturePage();
      const file = save(outDir, `board-${theme}.png`, img.toPNG());
      if (evidenceDir) save(evidenceDir, `board-${theme}.png`, img.toPNG());
      check(
        `screenshot ${theme} theme`,
        e.theme === theme && e.themeClass === theme && !img.isEmpty(),
        { file },
      );
    }
    const dark = await js(wc, `window.boardTest.snapshot(${JSON.stringify(ids.step)})`);
    const darkA = await js(
      wc,
      `window.boardTest.analyse(${JSON.stringify(dark.snapshot.image.data)})`,
    );
    check(
      'snapshot taken in the dark theme keeps the light palette',
      Math.abs(darkA.whole - st.analysis.whole) < 0.01,
      { dark: darkA.whole, light: st.analysis.whole },
    );
    nativeTheme.themeSource = 'system';
    if (evidenceDir)
      save(evidenceDir, 'snapshot-answer.png', Buffer.from(M.snapshots.answer.data, 'base64'));
    for (const s of Object.values(M.snapshots)) delete s.data;

    // 11. Curve catalog & shift animation (BOARD-05): fps during pen stroke, exact end shift,
    //     guard quietness, replay, and erase/undo isolation.
    const curveId = await B(`addCurve('demand', { from: 0, to: 20 })`);
    const cSummary = await B(`curveSummary(${JSON.stringify(curveId)})`);
    M.curveSummary = cSummary;
    check(
      'curve added via BoardApi: axes, labels, title, line — all locked',
      cSummary.count >= 6 &&
        cSummary.locked === cSummary.count &&
        cSummary.deleted === 0 &&
        ['line', 'text'].every((k) => cSummary.kinds.includes(k)),
      cSummary,
    );
    await waitFor(wc, `!window.boardTest.isCurveAnimating(${JSON.stringify(curveId)})`);
    const cInit = await B(`curveState(${JSON.stringify(curveId)}, 20)`);
    check(
      'initial curve shift animation ends exactly at shift.to with normalized geometry',
      cInit.shift === 20 && !cInit.animating && cInit.matchesTarget,
      cInit,
    );

    // Measure fps of the shift animation while a synthetic pen stroke is drawn.
    await B("setTool('freedraw')");
    await B('fit()');
    await frames(wc, 4);
    answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    const gAnim0 = await B('guardStats()');
    await B('meterStart()');
    const animReplayStarted = await B(`replayCurve(${JSON.stringify(curveId)})`);
    await penStroke(
      wc,
      wave({ ...answer, y: answer.y + 20, h: Math.max(40, answer.h - 40) }, 140, 0.5, 0.3),
      (i) => 0.2 + 0.7 * Math.abs(Math.sin(i / 20)),
    );
    await waitFor(wc, `!window.boardTest.isCurveAnimating(${JSON.stringify(curveId)})`);
    const animMetrics = await B('meterStop()');
    const gAnim1 = await B('guardStats()');
    const cAfterAnim = await B(`curveState(${JSON.stringify(curveId)}, 20)`);
    M.curveAnimation = {
      started: animReplayStarted,
      metrics: animMetrics,
      endState: cAfterAnim,
      guardBefore: gAnim0,
      guardAfter: gAnim1,
    };
    const gpuCompositing = String(report.environment.gpuFeatures.gpu_compositing ?? '');
    const softwareMode = !gpuCompositing.startsWith('enabled');
    M.curveAnimation.mode = softwareMode ? 'software-compositing' : 'gpu-compositing';
    if (softwareMode)
      check(
        `curve shift animation while drawing with the pen: main-thread work per frame p95 ≤ ${SOFTWARE_RAF_WORK_P95_MS} ms (software compositing: fps ${animMetrics.fps} reported, not gated — run with GPU or --in-process-gpu for the 55 fps gate)`,
        animReplayStarted &&
          animMetrics.frames > 0 &&
          animMetrics.longTasks === 0 &&
          animMetrics.rafWorkP95Ms !== null &&
          animMetrics.rafWorkP95Ms <= SOFTWARE_RAF_WORK_P95_MS,
        { gpuCompositing, ...animMetrics },
      );
    else
      check(
        'curve shift animation runs at ≥ 55 fps while drawing with the pen',
        animReplayStarted && animMetrics.frames > 0 && animMetrics.fps >= 55,
        { gpuCompositing, ...animMetrics },
      );
    check(
      'curve shift ends exactly at shift.to (20) with matching normalized geometry',
      cAfterAnim.shift === 20 && !cAfterAnim.animating && cAfterAnim.matchesTarget,
      cAfterAnim,
    );
    check(
      'tutor guard does not roll back curve animation frames',
      gAnim1.restores === gAnim0.restores,
      { guardBefore: gAnim0, guardAfter: gAnim1 },
    );

    // Replay check: restarts from shift.from and completes exactly at shift.to.
    const replayed = await B(`replayCurve(${JSON.stringify(curveId)})`);
    await frames(wc, 2);
    const cMidReplay = await B(`curveState(${JSON.stringify(curveId)}, 20)`);
    await waitFor(wc, `!window.boardTest.isCurveAnimating(${JSON.stringify(curveId)})`);
    const cEndReplay = await B(`curveState(${JSON.stringify(curveId)}, 20)`);
    M.curveReplay = { replayed, mid: cMidReplay, end: cEndReplay };
    check(
      'curve replay restarts animation and ends exactly at shift.to (20)',
      replayed &&
        cMidReplay.animating &&
        cMidReplay.shift !== null &&
        cMidReplay.shift < 20 &&
        cEndReplay.shift === 20 &&
        !cEndReplay.animating &&
        cEndReplay.matchesTarget,
      M.curveReplay,
    );

    // Erase and undo over the curve leave all curve elements unchanged.
    await B(`focusCurve(${JSON.stringify(curveId)})`);
    await frames(wc, 4);
    const curveRect = await B(`curveRect(${JSON.stringify(curveId)})`);
    const curveBefore = JSON.stringify(await B(`curveTutor(${JSON.stringify(curveId)})`));
    const strokesBeforeCurve = (await B('strokes()')).length;
    const overCurve = wave(curveRect, 24, 0.5, 0.15);
    await penStroke(wc, overCurve, () => 0.6);
    const strokesOnCurve = (await B('strokes()')).length;
    await B("setTool('eraser')");
    await frames(wc, 3);
    await mouseDrag(wc, overCurve, 4);
    const strokesAfterCurveErase = (await B('strokes()')).length;
    const curveAfterErase = JSON.stringify(await B(`curveTutor(${JSON.stringify(curveId)})`));
    await B("setTool('selection')");
    await undo(wc);
    const strokesAfterCurveUndo = (await B('strokes()')).length;
    const curveAfterUndo = JSON.stringify(await B(`curveTutor(${JSON.stringify(curveId)})`));
    M.curveEraseUndo = {
      before: strokesBeforeCurve,
      withStroke: strokesOnCurve,
      afterErase: strokesAfterCurveErase,
      afterUndo: strokesAfterCurveUndo,
    };
    check(
      'eraser and undo over the curve affect student ink only; curve elements unchanged',
      strokesOnCurve === strokesBeforeCurve + 1 &&
        strokesAfterCurveErase === strokesBeforeCurve &&
        strokesAfterCurveUndo === strokesOnCurve &&
        curveAfterErase === curveBefore &&
        curveAfterUndo === curveBefore,
      M.curveEraseUndo,
    );

    // 11b. Pen pressure visual snapshot test (BOARD-02): rasterise two horizontal CDP pen
    //      strokes — a CDP pen 0.1→1.0→0.1 pressure ramp and a mouse drag (0.5) — and assert width
    //      variation (max/min ≥ 1.8) for the ramp and uniformity (max/min ≤ 1.3) for constant 0.5.
    await B("setTool('freedraw')");
    await B(`focus(${JSON.stringify(ids.answer)})`);
    await frames(wc, 4);
    answer = await B(`rect(${JSON.stringify(ids.answer)})`);
    const visualN = 80;
    const widthFractions = [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92];
    const ramp01 = (i) =>
      Math.round((0.1 + 0.9 * Math.sin((i / (visualN - 1)) * Math.PI) ** 2) * 1000) / 1000;

    // Excalidraw inserts a stroke drawn inside a frame next to that frame's children, not at the
    // end of the scene, so `lastStroke()` may return an older one: pick the stroke by new id.
    const drawNewStroke = async (draw) => {
      const known = new Set((await B('strokes()')).map((s) => s.id));
      await B('clearPointerLog()');
      await draw();
      const added = (await B('strokes()')).filter((s) => !known.has(s.id));
      if (added.length !== 1) {
        const why = await B('inputDiagnostics()');
        throw new Error(`expected 1 new stroke, got ${added.length}: ${JSON.stringify(why)}`);
      }
      return added[0];
    };

    const rampStroke = await drawNewStroke(() =>
      penStroke(wc, horizontalLine(answer, visualN, 0.3), ramp01),
    );
    const rampPng = await js(
      wc,
      `window.boardTest.exportStrokePng(${JSON.stringify(rampStroke.id)})`,
    );
    const rampBuf = Buffer.from(rampPng.data, 'base64');
    const rampFile = save(outDir, 'pen-pressure-ramp.png', rampBuf);
    if (evidenceDir) save(evidenceDir, 'pen-pressure-ramp.png', rampBuf);
    const rampMeasure = await js(
      wc,
      `window.boardTest.measureStrokeWidth(${JSON.stringify(rampPng.data)}, ${JSON.stringify(widthFractions)})`,
    );

    const constStroke = await drawNewStroke(() =>
      mouseDrag(wc, horizontalLine(answer, visualN, 0.72)),
    );
    const constPng = await js(
      wc,
      `window.boardTest.exportStrokePng(${JSON.stringify(constStroke.id)})`,
    );
    const constBuf = Buffer.from(constPng.data, 'base64');
    const constFile = save(outDir, 'pen-mouse-constant.png', constBuf);
    if (evidenceDir) save(evidenceDir, 'pen-mouse-constant.png', constBuf);
    const constMeasure = await js(
      wc,
      `window.boardTest.measureStrokeWidth(${JSON.stringify(constPng.data)}, ${JSON.stringify(widthFractions)})`,
    );

    M.penWidthVisual = {
      ramp: { stroke: rampStroke, measure: rampMeasure, file: rampFile },
      constantMouse: { stroke: constStroke, measure: constMeasure, file: constFile },
    };
    check(
      'pen:visual pressure ramp 0.1→1.0→0.1 has variable width (max/min ≥ 1.8)',
      rampStroke &&
        !rampStroke.simulatePressure &&
        rampStroke.pressures.distinct >= 8 &&
        rampStroke.pressures.first > 0 &&
        rampStroke.pressures.last > 0 &&
        rampMeasure.samples.every((s) => s.widthPx > 0) &&
        rampMeasure.ratio !== null &&
        rampMeasure.ratio >= 1.8,
      {
        simulatePressure: rampStroke && rampStroke.simulatePressure,
        pressures: rampStroke && rampStroke.pressures,
        ratio: rampMeasure.ratio,
        min: rampMeasure.min,
        max: rampMeasure.max,
        samples: rampMeasure.samples,
        file: rampFile,
      },
    );
    check(
      'pen:visual constant 0.5 (mouse) has near-constant width (max/min ≤ 1.3)',
      constStroke &&
        constStroke.simulatePressure &&
        constStroke.pressures.n === 0 &&
        constMeasure.samples.every((s) => s.widthPx > 0) &&
        constMeasure.ratio !== null &&
        constMeasure.ratio <= 1.3,
      {
        simulatePressure: constStroke && constStroke.simulatePressure,
        pressures: constStroke && constStroke.pressures,
        ratio: constMeasure.ratio,
        min: constMeasure.min,
        max: constMeasure.max,
        samples: constMeasure.samples,
        file: constFile,
      },
    );

    // 11c. Answer-frame overlay, widgets, confidence gating, double submit, snapshot isolation,
    //      and pen drag leaving the board (BOARD-06). Always selects strokes by NEW element id.
    await B('clearCheckPayloads()');
    await B('setPending(false)');
    const freeDemo = await B(`addAnswerDemoFrame('freehand')`);
    await B(`focus(${JSON.stringify(freeDemo.answerId)})`);
    await frames(wc, 5);
    const freeRect = await B(`rect(${JSON.stringify(freeDemo.answerId)})`);
    const freeUi0 = await B(`answerUi(${JSON.stringify(freeDemo.answerId)})`);
    const freeConfPt = await B(
      `center('[data-answer-frame-id="${freeDemo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
    );
    if (freeConfPt) await click(wc, freeConfPt);
    await frames(wc, 3);
    const freeUiConfOnly = await B(`answerUi(${JSON.stringify(freeDemo.answerId)})`);
    await B("setTool('freedraw')");
    const freePenStroke = await drawNewStroke(() =>
      penStroke(wc, horizontalLine(freeRect, 20, 0.45), () => 0.6),
    );
    await frames(wc, 4);
    const freeUiReady = await B(`answerUi(${JSON.stringify(freeDemo.answerId)})`);
    const freeSubmitPt = await B(`center('[data-submit-frame-id="${freeDemo.answerId}"]')`);
    if (freeSubmitPt) await click(wc, freeSubmitPt);
    await frames(wc, 3);
    const freePayloads1 = await B('checkPayloads()');
    await B('setPending(true)');
    await frames(wc, 3);
    const freeUiPending = await B(`answerUi(${JSON.stringify(freeDemo.answerId)})`);
    if (freeSubmitPt) await click(wc, freeSubmitPt);
    const hotkeyWhilePending = await B(`submitCheck(${JSON.stringify(freeDemo.answerId)})`);
    const freePayloadsPending = await B('checkPayloads()');
    await B('setPending(false)');
    await frames(wc, 3);
    const freeUiAfterPending = await B(`answerUi(${JSON.stringify(freeDemo.answerId)})`);
    M.board06Freehand = {
      freeUi0,
      freeUiConfOnly,
      freePenStroke,
      freeUiReady,
      freePayloads1,
      freeUiPending,
      hotkeyWhilePending,
      freePayloadsPending,
      freeUiAfterPending,
    };
    check(
      'answer-frame freehand: disabled before confidence and before stroke; pen works in free area; pending blocks double submit',
      freeUi0 &&
        freeUi0.confidenceChecked === null &&
        freeUi0.submitDisabled === true &&
        !freeUi0.hasNumberInput &&
        freeUi0.directions.length === 0 &&
        freeUi0.choices.length === 0 &&
        freeUiConfOnly.confidenceChecked === 'confident' &&
        freeUiConfOnly.submitDisabled === true &&
        freePenStroke.points >= 2 &&
        freeUiReady.submitDisabled === false &&
        freePayloads1.length === 1 &&
        freePayloads1[0].frameId === freeDemo.answerId &&
        freePayloads1[0].taskId === 'mt-freehand' &&
        freePayloads1[0].confidence === 'confident' &&
        freePayloads1[0].answer === null &&
        freeUiPending.submitDisabled === true &&
        freeUiPending.submitBusy === true &&
        hotkeyWhilePending === false &&
        freePayloadsPending.length === 1 &&
        freeUiAfterPending.submitDisabled === false &&
        freeUiAfterPending.submitBusy === false,
      M.board06Freehand,
    );

    // Structured check: number ("1,000" invalid vs "3,5" valid).
    await B('clearCheckPayloads()');
    const numDemo = await B(`addAnswerDemoFrame('number')`);
    await B(`focus(${JSON.stringify(numDemo.answerId)})`);
    await frames(wc, 5);
    const numInputPt = await B(
      `center('[data-answer-frame-id="${numDemo.answerId}"] .tutor-answer-input')`,
    );
    if (numInputPt) await click(wc, numInputPt);
    await wc.debugger.sendCommand('Input.insertText', { text: '1,000' });
    await frames(wc, 3);
    const numUiBad = await B(`answerUi(${JSON.stringify(numDemo.answerId)})`);
    const numStateBad = await B(`answerState(${JSON.stringify(numDemo.answerId)})`);
    const numConfPt = await B(
      `center('[data-answer-frame-id="${numDemo.answerId}"] .tutor-answer-confidence input[value="unsure"]')`,
    );
    if (numConfPt) await click(wc, numConfPt);
    await frames(wc, 2);
    const numUiBadWithConf = await B(`answerUi(${JSON.stringify(numDemo.answerId)})`);
    if (numInputPt) await click(wc, numInputPt);
    await key(wc, 'a', 'KeyA', 65, CTRL);
    await wc.debugger.sendCommand('Input.insertText', { text: '3,5' });
    await frames(wc, 3);
    const numUiGood = await B(`answerUi(${JSON.stringify(numDemo.answerId)})`);
    const numSubmitPt = await B(`center('[data-submit-frame-id="${numDemo.answerId}"]')`);
    if (numSubmitPt) await click(wc, numSubmitPt);
    await frames(wc, 3);
    const numPayloads = await B('checkPayloads()');
    const numSnap = await js(wc, `window.boardTest.snapshot(${JSON.stringify(numDemo.answerId)})`);
    const confOnCanvas = await B(`tutorContainsText('unsure')`);
    M.board06Number = {
      numUiBad,
      numStateBad,
      numUiBadWithConf,
      numUiGood,
      numPayloads,
      snapAnswer: numSnap.snapshot.answer,
      confOnCanvas,
    };
    check(
      'answer-frame number: "1,000" is invalid (no guess, disabled); "3,5" + confidence submits & appears in snapshotFrame without confidence on canvas',
      numUiBad.numberInvalid === true &&
        numStateBad.value === null &&
        numUiBadWithConf.submitDisabled === true &&
        numUiGood.numberInvalid === false &&
        numUiGood.submitDisabled === false &&
        numPayloads.length === 1 &&
        numPayloads[0].confidence === 'unsure' &&
        numPayloads[0].answer &&
        numPayloads[0].answer.check === 'number' &&
        numPayloads[0].answer.value === 3.5 &&
        numSnap.snapshot.answer &&
        numSnap.snapshot.answer.value === 3.5 &&
        confOnCanvas === false,
      M.board06Number,
    );

    // Structured check: direction buttons + hotkey submitCheck.
    await B('clearCheckPayloads()');
    const dirDemo = await B(`addAnswerDemoFrame('direction')`);
    await B(`focus(${JSON.stringify(dirDemo.answerId)})`);
    await frames(wc, 5);
    const dirUi0 = await B(`answerUi(${JSON.stringify(dirDemo.answerId)})`);
    const dirBtnPt = await B(
      `center('[data-answer-frame-id="${dirDemo.answerId}"] [data-direction="right"]')`,
    );
    if (dirBtnPt) await click(wc, dirBtnPt);
    await frames(wc, 2);
    const dirUiNoConf = await B(`answerUi(${JSON.stringify(dirDemo.answerId)})`);
    const dirConfPt = await B(
      `center('[data-answer-frame-id="${dirDemo.answerId}"] .tutor-answer-confidence input[value="guessing"]')`,
    );
    if (dirConfPt) await click(wc, dirConfPt);
    await frames(wc, 2);
    const dirSubmitted = await B(`submitCheck(${JSON.stringify(dirDemo.answerId)})`);
    const dirPayloads = await B('checkPayloads()');
    check(
      'answer-frame direction: only offered buttons shown, disabled until confidence, submitCheck hotkey path works',
      dirUi0.directions.join(',') === 'left,right' &&
        dirUiNoConf.submitDisabled === true &&
        dirSubmitted === true &&
        dirPayloads.length === 1 &&
        dirPayloads[0].confidence === 'guessing' &&
        dirPayloads[0].answer &&
        dirPayloads[0].answer.check === 'direction' &&
        dirPayloads[0].answer.value === 'right',
      { dirUi0, dirUiNoConf, dirSubmitted, dirPayloads },
    );

    // Structured check: choice radio group.
    await B('clearCheckPayloads()');
    const chDemo = await B(`addAnswerDemoFrame('choice')`);
    await B(`focus(${JSON.stringify(chDemo.answerId)})`);
    await frames(wc, 5);
    const chOptPt = await B(
      `center('[data-answer-frame-id="${chDemo.answerId}"] .tutor-answer-choice-option input[value="b"]')`,
    );
    if (chOptPt) await click(wc, chOptPt);
    await frames(wc, 2);
    const chUiNoConf = await B(`answerUi(${JSON.stringify(chDemo.answerId)})`);
    const chConfPt = await B(
      `center('[data-answer-frame-id="${chDemo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
    );
    if (chConfPt) await click(wc, chConfPt);
    await frames(wc, 2);
    const chSubmitPt = await B(`center('[data-submit-frame-id="${chDemo.answerId}"]')`);
    if (chSubmitPt) await click(wc, chSubmitPt);
    await frames(wc, 3);
    const chPayloads = await B('checkPayloads()');
    check(
      'answer-frame choice: radio click + confidence enables «Перевір» and sends chosen optionId',
      chUiNoConf.submitDisabled === true &&
        chPayloads.length === 1 &&
        chPayloads[0].confidence === 'confident' &&
        chPayloads[0].answer &&
        chPayloads[0].answer.check === 'choice' &&
        chPayloads[0].answer.optionId === 'b',
      { chUiNoConf, chPayloads },
    );

    // Keyboard focus on a widget outside the viewport must not scroll the overlay or the board.
    await B(`focus(${JSON.stringify(numDemo.answerId)})`);
    await frames(wc, 5);
    const align0 = await B(`overlayAlignment(${JSON.stringify(numDemo.answerId)})`);
    // Right and down: only there a hidden box has something to scroll to.
    await B('panBy(3000, 2000)');
    await frames(wc, 5);
    const numSel = `[data-answer-frame-id="${numDemo.answerId}"]`;
    await B(`focusElement(${JSON.stringify(`${numSel} .tutor-answer-input`)})`);
    await frames(wc, 3);
    const alignFocus = await B(`overlayAlignment(${JSON.stringify(numDemo.answerId)})`);
    await key(wc, 'Tab', 'Tab', 9);
    await frames(wc, 3);
    const alignTab = await B(`overlayAlignment(${JSON.stringify(numDemo.answerId)})`);
    await B('panBy(-3000, -2000)');
    await frames(wc, 5);
    const alignBack = await B(`overlayAlignment(${JSON.stringify(numDemo.answerId)})`);
    const aligned = (a) => a.dx === align0.dx && a.dy === align0.dy && a.scrolled.length === 0;
    check(
      'answer-frame overlay: focusing an off-screen widget (focus, Tab) scrolls nothing and keeps widgets on their frame',
      alignFocus.offscreen &&
        alignFocus.focusInside &&
        alignTab.focusInside &&
        aligned(alignFocus) &&
        aligned(alignTab) &&
        aligned(alignBack),
      { align0, alignFocus, alignTab, alignBack },
    );

    // Small zoom: widgets do not scale, the button must still be reachable.
    await B('setZoom(0.3)');
    await frames(wc, 3);
    await B(`focus(${JSON.stringify(chDemo.answerId)})`);
    await frames(wc, 5);
    const smallZoom = {
      frame: await B(`rect(${JSON.stringify(chDemo.answerId)})`),
      submit: await B(`hittable('[data-submit-frame-id="${chDemo.answerId}"]')`),
    };
    check('answer-frame at zoom 0.3: «Перевір» is not cut off', smallZoom.submit, smallZoom);
    await B('setZoom(1)');
    await frames(wc, 3);

    // Widgets never draw: clicks and a pen drag starting on a widget, with the pen tool active.
    await B(`focus(${JSON.stringify(chDemo.answerId)})`);
    await frames(wc, 5);
    await B("setTool('freedraw')");
    const strokeIds = async () => (await B('strokes()')).map((s) => s.id).join();
    const inkBeforeWidgets = await strokeIds();
    const penBeforeWidgets = (await B('penStats()')).strokes;
    const chSel = `[data-answer-frame-id="${chDemo.answerId}"]`;
    const widgetClicks = [];
    for (const sel of [
      `${chSel} .tutor-answer-choice-option input[value="a"]`,
      `${chSel} .tutor-answer-confidence input[value="unsure"]`,
      `${chSel} .tutor-answer-widget`,
      `${chSel} .tutor-answer-footer`,
    ]) {
      const pt = await B(`center(${JSON.stringify(sel)})`);
      widgetClicks.push(Boolean(pt));
      if (pt) await click(wc, pt);
    }
    const widgetPt = await B(`center(${JSON.stringify(`${chSel} .tutor-answer-widget`)})`);
    await penStroke(
      wc,
      Array.from({ length: 12 }, (_, i) => ({ x: widgetPt.x + i * 4, y: widgetPt.y + i * 6 })),
      () => 0.6,
    );
    const widgetInk = {
      widgetClicks,
      strokesUnchanged: (await strokeIds()) === inkBeforeWidgets,
      penStrokesStarted: (await B('penStats()')).strokes - penBeforeWidgets,
    };
    check(
      'answer-frame widgets: clicks and a pen drag starting on a widget draw nothing',
      widgetClicks.every(Boolean) &&
        widgetInk.strokesUnchanged &&
        widgetInk.penStrokesStarted === 0,
      widgetInk,
    );

    // Confidence never reaches the canvas (and so never the PNG).
    const sceneJson = await B('sceneJson()');
    const leaked = [
      'confident',
      'unsure',
      'guessing',
      'Впевненість',
      'Впевнено',
      'Не дуже',
      'Вгадую',
    ].filter((w) => sceneJson.includes(w));
    check('confidence is nowhere on the canvas (elements and files)', leaked.length === 0, leaked);

    // 11d. Snapshot isolation test: 1 stroke in target frame, 1 in another frame, 1 on free
    //      canvas, 1 crossing the border. Exact PNG pixel size, only target-frame ink present.
    const isoDemo = await B(`addAnswerDemoFrame('freehand')`);
    await B(`focus(${JSON.stringify(isoDemo.answerId)})`);
    await frames(wc, 5);
    await B("setTool('freedraw')");
    const isoTargetRect = await B(`rect(${JSON.stringify(isoDemo.answerId)})`);
    const isoOtherRect = await B(`rect(${JSON.stringify(isoDemo.frameId)})`);
    const vp = await B('viewport()');
    const targetStroke = await drawNewStroke(() =>
      penStroke(wc, horizontalLine(isoTargetRect, 20, 0.42), () => 0.7),
    );
    // The task frame sits to the left of the answer frame and is partly off-screen / under the
    // properties island (left edge): draw only on its bare-canvas part.
    const ISLAND_RIGHT_PX = 260;
    const otherVisible = {
      ...isoOtherRect,
      x: ISLAND_RIGHT_PX,
      w: isoOtherRect.x + isoOtherRect.w - ISLAND_RIGHT_PX,
    };
    if (otherVisible.w < 60) throw new Error(`other frame not visible: ${otherVisible.w}px`);
    const otherStroke = await drawNewStroke(() =>
      penStroke(wc, horizontalLine(otherVisible, 16, 0.15), () => 0.7),
    );
    // A stroke of the OTHER frame (starts there) that runs on into the target frame.
    const intruderStartX = Math.round(otherVisible.x + 20);
    const intruderEndX = Math.round(isoTargetRect.x + isoTargetRect.w * 0.35);
    const intruderStroke = await drawNewStroke(() =>
      penStroke(
        wc,
        Array.from({ length: 24 }, (_, i) => ({
          x: Math.round(intruderStartX + ((intruderEndX - intruderStartX) * i) / 23),
          y: Math.round(isoTargetRect.y + isoTargetRect.h * 0.53),
        })),
        () => 0.7,
      ),
    );
    const freeStartX = Math.min(vp.w - 30, Math.round(isoTargetRect.x + isoTargetRect.w + 90));
    const freeEndX = Math.min(vp.w - 15, freeStartX + 40);
    const freeCanvasStroke = await drawNewStroke(() =>
      penStroke(
        wc,
        Array.from({ length: 10 }, (_, i) => ({
          x: Math.round(freeStartX + ((freeEndX - freeStartX) * i) / 9),
          y: Math.round(isoTargetRect.y + isoTargetRect.h * 0.2),
        })),
        () => 0.7,
      ),
    );
    // Crossing stroke starts on bare free canvas outside the RIGHT edge of the target frame and
    // enters the target frame around yFrac = 0.65.
    const crossStartX = Math.min(vp.w - 20, Math.round(isoTargetRect.x + isoTargetRect.w + 60));
    const crossEndX = Math.round(isoTargetRect.x + isoTargetRect.w * 0.65);
    const crossY = Math.round(isoTargetRect.y + isoTargetRect.h * 0.65);
    const crossingStroke = await drawNewStroke(() =>
      penStroke(
        wc,
        Array.from({ length: 18 }, (_, i) => ({
          x: Math.round(crossStartX + ((crossEndX - crossStartX) * i) / 17),
          y: crossY,
        })),
        () => 0.7,
      ),
    );
    const isoContentIds = await B(`frameContentIds(${JSON.stringify(isoDemo.answerId)})`);
    const isoSnap = await js(wc, `window.boardTest.snapshot(${JSON.stringify(isoDemo.answerId)})`);
    const isoTargetBand = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.15, 0.36, 0.85, 0.48)`,
    );
    const isoCrossBand = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.7, 0.59, 0.98, 0.71)`,
    );
    const isoIntruderBand = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.03, 0.5, 0.3, 0.56)`,
    );
    // The border-crossing stroke reaches the very right edge of the PNG: it is cut there.
    const isoCrossEdge = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.975, 0.63, 0.995, 0.67)`,
    );
    const isoEmptyTopBand = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.05, 0.05, 0.95, 0.25)`,
    );
    const isoFooterBand = await js(
      wc,
      `window.boardTest.analyseFraction(${JSON.stringify(isoSnap.snapshot.image.data)}, 0.05, 0.88, 0.95, 0.98)`,
    );
    M.board06SnapshotIsolation = {
      frame: isoSnap.frame,
      png: [isoSnap.width, isoSnap.height],
      targetStrokeId: targetStroke.id,
      otherStrokeId: otherStroke.id,
      freeCanvasStrokeId: freeCanvasStroke.id,
      crossingStrokeId: crossingStroke.id,
      intruderStrokeId: intruderStroke.id,
      strokeFrames: {
        target: targetStroke.frameId,
        other: otherStroke.frameId,
        intruder: intruderStroke.frameId,
        freeCanvas: freeCanvasStroke.frameId,
        crossing: crossingStroke.frameId,
      },
      isoIntruderBand,
      isoCrossEdge,
      isoContentIds,
      isoTargetBand,
      isoCrossBand,
      isoEmptyTopBand,
      isoFooterBand,
    };
    check(
      'snapshotFrame isolation: exact frame PNG size, includes target & clipped border-crossing ink only, excludes other frame, free canvas, and HTML overlay',
      isoSnap.width === Math.round(isoSnap.frame.w * 2) &&
        isoSnap.height === Math.round(isoSnap.frame.h * 2) &&
        isoContentIds.includes(targetStroke.id) &&
        isoContentIds.includes(crossingStroke.id) &&
        !isoContentIds.includes(otherStroke.id) &&
        !isoContentIds.includes(freeCanvasStroke.id) &&
        !isoContentIds.includes(intruderStroke.id) &&
        targetStroke.frameId === isoDemo.answerId &&
        otherStroke.frameId === isoDemo.frameId &&
        intruderStroke.frameId === isoDemo.frameId &&
        intruderStroke.bbox.w > 0 &&
        freeCanvasStroke.frameId === null &&
        crossingStroke.frameId === null &&
        isoIntruderBand.ink < 0.002 &&
        isoTargetBand.ink > 0.005 &&
        isoCrossBand.ink > 0.005 &&
        isoCrossEdge.ink > 0.2 &&
        isoEmptyTopBand.ink < 0.002 &&
        isoFooterBand.ink < 0.002,
      M.board06SnapshotIsolation,
    );

    // 11e. Pen drag leaving the board keeps its pointermove points (pointer capture).
    await B("setTool('freedraw')");
    await B(`focus(${JSON.stringify(isoDemo.answerId)})`);
    await frames(wc, 4);
    const dragTargetRect = await B(`rect(${JSON.stringify(isoDemo.answerId)})`);
    const vpRightSceneX = await B('viewportRightSceneX()');
    const outPts = Array.from({ length: 20 }, (_, i) => ({
      x: Math.round(
        dragTargetRect.x +
          dragTargetRect.w * 0.4 +
          ((vp.w + 120 - (dragTargetRect.x + dragTargetRect.w * 0.4)) * i) / 19,
      ),
      y: Math.round(dragTargetRect.y + dragTargetRect.h * 0.5),
    }));
    const dragOutStroke = await drawNewStroke(() => penStroke(wc, outPts, () => 0.65));
    const dragOutInfo = await B(`strokeById(${JSON.stringify(dragOutStroke.id)})`);
    M.board06PenOutside = { vpRightSceneX, dragOutInfo };
    check(
      'pen:drag leaving the board viewport keeps its pointermove points (pointer capture)',
      Boolean(
        dragOutInfo &&
        dragOutInfo.points >= 18 &&
        dragOutInfo.bbox.x + dragOutInfo.bbox.w > vpRightSceneX,
      ),
      M.board06PenOutside,
    );

    // 11f. Pointer capture is taken for a pen stroke and released; a drag that leaves the board
    //      element (but not the window) keeps its points.
    const strokesNow = async () => (await B('strokes()')).length;
    await B('setBoardWidth(900)');
    await frames(wc, 8);
    await B(`focus(${JSON.stringify(isoDemo.answerId)})`);
    await B("setTool('freedraw')");
    await frames(wc, 8);
    const boardRight = await B('boardRight()');
    await B('clearCaptureLog()');
    const leaveStroke = await drawNewStroke(() =>
      penStroke(
        wc,
        Array.from({ length: 20 }, (_, i) => ({
          x: Math.round(boardRight - 300 + (500 * i) / 19),
          y: 640,
        })),
        () => 0.65,
      ),
    );
    const capture = await B('captureLog()');
    const sceneRight = await B(`viewportToSceneX(${boardRight})`);
    M.board06Capture = { boardRight, sceneRight, leaveStroke, capture };
    check(
      'pen: capture is taken and released; a drag leaving the board element keeps its points',
      leaveStroke.points >= 18 &&
        leaveStroke.bbox.x + leaveStroke.bbox.w > sceneRight &&
        capture.filter((c) => c.type === 'got' && c.tag === 'CANVAS').length === 1 &&
        capture.filter((c) => c.type === 'lost').length === 1,
      M.board06Capture,
    );
    await B('setBoardWidth(null)');
    await frames(wc, 8);

    // Other tools still work: panning (hand tool, Space + drag with the pen tool) draws nothing.
    // Start points are picked on the bare canvas: the scroll after a pan depends on timing, so a
    // fixed point can land on an answer widget, where drawing and panning are off by design.
    const bareCanvas = async (w, h) => {
      const area = await B(`bareCanvas(${w}, ${h})`);
      if (!area) throw new Error(`no bare canvas area of ${w}x${h}`);
      return area;
    };
    const pan = {};
    for (const mode of ['hand', 'space']) {
      await B(`setTool('${mode === 'hand' ? 'hand' : 'freedraw'}')`);
      await frames(wc, 4);
      const from = await bareCanvas(140, 60);
      const panPts = Array.from({ length: 12 }, (_, i) => ({
        x: from.x + i * 12,
        y: from.y + i * 4,
      }));
      const scroll0 = await B('scroll()');
      const count0 = await strokesNow();
      const spaceKey = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
      if (mode === 'space')
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyDown',
          text: ' ',
          ...spaceKey,
        });
      await penStroke(wc, panPts, () => 0.6);
      if (mode === 'space')
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...spaceKey });
      await frames(wc, 4);
      const scroll1 = await B('scroll()');
      pan[mode] = {
        dx: Math.round(scroll1.x - scroll0.x),
        dy: Math.round(scroll1.y - scroll0.y),
        newStrokes: (await strokesNow()) - count0,
      };
    }
    await B("setTool('freedraw')");
    const afterPanArea = await bareCanvas(300, 120);
    const afterPan = await drawNewStroke(() => penStroke(wc, wave(afterPanArea, 20), () => 0.6));
    check(
      'pen: hand tool and Space + drag pan the board without drawing; drawing works afterwards',
      ['hand', 'space'].every((m) => pan[m].newStrokes === 0 && pan[m].dx !== 0) &&
        afterPan.points >= 18,
      { pan, afterPanPoints: afterPan.points },
    );

    // 11g. Screenshots of the answer frames with every widget type, filled by the checks above.
    await B("setTool('selection')");
    for (const [name, theme, demos] of [
      ['answer-frames-freehand-number-light', 'light', [freeDemo, numDemo]],
      ['answer-frames-direction-choice-dark', 'dark', [dirDemo, chDemo]],
    ]) {
      nativeTheme.themeSource = theme;
      await B(`focusAll(${JSON.stringify(demos.flatMap((d) => [d.frameId, d.answerId]))})`);
      await wait(150);
      await frames(wc, 10);
      const shot = await wc.capturePage();
      const file = save(outDir, `${name}.png`, shot.toPNG());
      if (evidenceDir) save(evidenceDir, `${name}.png`, shot.toPNG());
      check(`screenshot ${name}`, !shot.isEmpty(), { file });
    }
    nativeTheme.themeSource = 'system';

    // 11h. Verdict overlay (BOARD-07): region alignment at two zooms, strokes pass through,
    //      eraser over a comment does not remove it, element positions unchanged, PNG excludes it.
    const verdictDemo = await B(`addAnswerDemoFrame('freehand')`);
    await B(`focus(${JSON.stringify(verdictDemo.answerId)})`);
    await frames(wc, 5);
    await B("setTool('freedraw')");
    const verdictFrameRect0 = await B(`rect(${JSON.stringify(verdictDemo.answerId)})`);
    await drawNewStroke(() =>
      penStroke(wc, horizontalLine(verdictFrameRect0, 16, 0.2), () => 0.65),
    );
    await frames(wc, 3);
    const positionsBeforeVerdict = JSON.stringify(await B('elementPositions()'));
    const tutorBeforeVerdict = JSON.stringify(await B('tutor()'));
    const snapBeforeVerdict = await js(
      wc,
      `window.boardTest.snapshot(${JSON.stringify(verdictDemo.answerId)})`,
    );
    const verdictRegion = { x: 0.2, y: 0.3, width: 0.4, height: 0.25 };
    const verdictPayload = {
      taskId: 'mt-freehand',
      frameId: verdictDemo.answerId,
      status: 'partial',
      summary: 'Перевір знак у другому рядку.',
      comments: [
        { text: 'Тут має бути мінус', region: verdictRegion },
        { text: 'Загальна логіка правильна' },
      ],
      checkedBy: 'model',
    };
    await B(`showVerdict(${JSON.stringify(verdictPayload)})`);
    await frames(wc, 5);
    const positionsAfterVerdict = JSON.stringify(await B('elementPositions()'));
    const tutorAfterVerdict = JSON.stringify(await B('tutor()'));
    const snapAfterVerdict = await js(
      wc,
      `window.boardTest.snapshot(${JSON.stringify(verdictDemo.answerId)})`,
    );
    const verdictUiZ1 = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    const verdictDeltaZ1 = await B(
      `verdictRegionDelta(${JSON.stringify(verdictDemo.answerId)}, 1, ${JSON.stringify(verdictRegion)})`,
    );
    await B('setZoom(1.5)');
    await frames(wc, 4);
    const verdictDeltaZ15 = await B(
      `verdictRegionDelta(${JSON.stringify(verdictDemo.answerId)}, 1, ${JSON.stringify(verdictRegion)})`,
    );
    await B('setZoom(1)');
    await B(`focus(${JSON.stringify(verdictDemo.answerId)})`);
    await frames(wc, 5);
    const verdictAlignOk = (d) =>
      d && Math.abs(d.dx) <= 2 && Math.abs(d.dy) <= 2 && Math.abs(d.dw) <= 2 && Math.abs(d.dh) <= 2;
    M.board07Verdict = {
      positionsUnchanged: positionsAfterVerdict === positionsBeforeVerdict,
      tutorUnchanged: tutorAfterVerdict === tutorBeforeVerdict,
      pngIdentical: snapAfterVerdict.snapshot.image.data === snapBeforeVerdict.snapshot.image.data,
      verdictUiZ1,
      verdictDeltaZ1,
      verdictDeltaZ15,
    };
    check(
      'verdict overlay: aligns at zoom 1 and 1.5, keeps element positions unchanged, and is excluded from snapshotFrame PNG',
      M.board07Verdict.positionsUnchanged &&
        M.board07Verdict.tutorUnchanged &&
        M.board07Verdict.pngIdentical &&
        verdictUiZ1 &&
        verdictUiZ1.status === 'partial' &&
        verdictUiZ1.panelPointerEvents === 'none' &&
        verdictUiZ1.regions.length === 1 &&
        verdictUiZ1.regions[0].pointerEvents === 'none' &&
        verdictUiZ1.comments.length === 2 &&
        verdictAlignOk(verdictDeltaZ1) &&
        verdictAlignOk(verdictDeltaZ15),
      M.board07Verdict,
    );

    // Draw a stroke right through the verdict region, then drag the eraser over it.
    await B("setTool('freedraw')");
    const verdictRectNow = await B(`rect(${JSON.stringify(verdictDemo.answerId)})`);
    const throughPts = Array.from({ length: 18 }, (_, i) => ({
      x: Math.round(verdictRectNow.x + verdictRectNow.w * (0.1 + (0.7 * i) / 17)),
      y: Math.round(verdictRectNow.y + verdictRectNow.h * 0.42),
    }));
    const throughStroke = await drawNewStroke(() => penStroke(wc, throughPts, () => 0.65));
    await frames(wc, 3);
    const verdictAfterDraw = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    await B("setTool('eraser')");
    await frames(wc, 3);
    await mouseDrag(wc, throughPts, 4);
    await frames(wc, 3);
    const erasedThroughStroke =
      (await B(`strokeById(${JSON.stringify(throughStroke.id)})`)) === null;
    const verdictAfterErase = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    check(
      'verdict overlay: pen strokes pass through it; eraser over a comment removes ink but keeps the verdict',
      throughStroke.points >= 2 &&
        verdictAfterDraw &&
        verdictAfterDraw.stale === true &&
        verdictAfterDraw.comments.length === 2 &&
        erasedThroughStroke &&
        verdictAfterErase &&
        verdictAfterErase.status === 'partial' &&
        verdictAfterErase.regions.length === 1 &&
        verdictAfterErase.comments.length === 2,
      {
        throughStrokeId: throughStroke.id,
        erasedThroughStroke,
        verdictAfterDraw,
        verdictAfterErase,
      },
    );
    // 20 long comments must stay compact (≤ 440×220 px, ≤ 10% of the visible 1280×860 board)
    // and never capture the pen: drawing through and next to the panel must both succeed.
    const longText =
      'Дуже довгий коментар до кроку розвʼязку: перевір, чи правильно перенесено доданки, ' +
      'чи не загублено знак мінус під час розкриття дужок і чи узгоджені одиниці вимірювання у фінальній відповіді.';
    const longVerdict = {
      taskId: 'mt-freehand',
      frameId: verdictDemo.answerId,
      status: 'wrong',
      summary: `${longText} ${longText}`,
      comments: Array.from({ length: 20 }, (_, i) =>
        i < 19
          ? {
              text: `${i + 1}. ${longText}`,
              region: {
                x: 0.05 + (i % 4) * 0.22,
                y: 0.08 + Math.floor(i / 4) * 0.16,
                width: 0.16,
                height: 0.1,
              },
            }
          : { text: `20. ${longText}` },
      ),
      checkedBy: 'model',
    };
    await B(`showVerdict(${JSON.stringify(longVerdict)})`);
    await frames(wc, 5);
    const vpVerdict = await B('viewport()');
    let longUi = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    // If the panel extends past the bottom edge after focusing the frame, pan up slightly so the
    // pen test draws across the visible panel interior.
    if (longUi && longUi.panelRect && longUi.panelRect.y + longUi.panelRect.h > vpVerdict.h - 10) {
      const shiftY = vpVerdict.h - 20 - (longUi.panelRect.y + longUi.panelRect.h);
      await B(`panBy(0, ${Math.round(shiftY)})`);
      await frames(wc, 4);
      longUi = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    }
    const panelAreaShare =
      longUi && longUi.panelRect
        ? (longUi.panelRect.w * longUi.panelRect.h) / (vpVerdict.w * vpVerdict.h)
        : 1;
    await B("setTool('freedraw')");
    const pRect = longUi && longUi.panelRect;
    const panelY = pRect
      ? Math.max(40, Math.min(vpVerdict.h - 40, Math.round(pRect.y + pRect.h * 0.5)))
      : 0;
    const throughPanelPts = pRect
      ? Array.from({ length: 14 }, (_, i) => ({
          x: Math.max(
            20,
            Math.min(vpVerdict.w - 20, Math.round(pRect.x + pRect.w * (0.1 + (0.8 * i) / 13))),
          ),
          y: panelY,
        }))
      : [];
    const sideRight = pRect ? pRect.x + pRect.w + 30 : 0;
    const sideStartX =
      pRect && sideRight + 80 < vpVerdict.w - 20
        ? Math.round(sideRight)
        : Math.max(280, Math.round((pRect ? pRect.x : 400) - 110));
    const nextToPanelPts = Array.from({ length: 12 }, (_, i) => ({
      x: Math.min(vpVerdict.w - 20, sideStartX + i * 7),
      y: panelY,
    }));
    const throughPanelStroke = pRect
      ? await drawNewStroke(() => penStroke(wc, throughPanelPts, () => 0.65))
      : null;
    const nextToPanelStroke = pRect
      ? await drawNewStroke(() => penStroke(wc, nextToPanelPts, () => 0.65))
      : null;
    const longUiAfterDraw = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    M.board07LongVerdict = {
      viewport: vpVerdict,
      panelRect: pRect,
      panelAreaShare: Math.round(panelAreaShare * 10000) / 10000,
      commentsCount: longUi && longUi.comments.length,
      visibleCommentsCount: longUi && longUi.visibleCommentsCount,
      throughPanelPoints: throughPanelStroke && throughPanelStroke.points,
      nextToPanelPoints: nextToPanelStroke && nextToPanelStroke.points,
    };
    check(
      'verdict overlay (20 long comments): ≤ 440×220 px (≤ 10% of board), pointer-events none throughout, pen draws through and next to the panel',
      longUi &&
        longUi.comments.length === 20 &&
        longUi.visibleCommentsCount === 3 &&
        pRect &&
        pRect.w <= 440 &&
        pRect.h <= 220 &&
        panelAreaShare <= 0.1 &&
        longUi.overlayPointerEvents === 'none' &&
        longUi.panelPointerEvents === 'none' &&
        longUi.regions.every((r) => r.pointerEvents === 'none') &&
        longUi.commentPointerEvents.every((p) => p === 'none') &&
        throughPanelStroke &&
        throughPanelStroke.points >= 2 &&
        nextToPanelStroke &&
        nextToPanelStroke.points >= 2 &&
        longUiAfterDraw &&
        longUiAfterDraw.comments.length === 20 &&
        longUiAfterDraw.visibleCommentsCount === 3,
      M.board07LongVerdict,
    );

    await B(`clearVerdict(${JSON.stringify(verdictDemo.answerId)})`);
    await frames(wc, 2);
    const verdictAfterClear = await B(`verdictUi(${JSON.stringify(verdictDemo.answerId)})`);
    check('verdict overlay: clearVerdict removes it from the DOM', verdictAfterClear === null, {
      verdictAfterClear,
    });

    // 11i. Verdict knows the answer changed between submitCheck and showVerdict (BOARD-13).
    const changedDemo = await B(`addAnswerDemoFrame('freehand')`);
    await B(`focus(${JSON.stringify(changedDemo.answerId)})`);
    await frames(wc, 5);
    const changedConfPt = await B(
      `center('[data-answer-frame-id="${changedDemo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
    );
    if (changedConfPt) await click(wc, changedConfPt);
    await frames(wc, 2);
    await B("setTool('freedraw')");
    const changedRect = await B(`rect(${JSON.stringify(changedDemo.answerId)})`);
    await drawNewStroke(() => penStroke(wc, horizontalLine(changedRect, 14, 0.25), () => 0.6));
    await frames(wc, 3);
    const changedSubmitted = await B(`submitCheck(${JSON.stringify(changedDemo.answerId)})`);
    await drawNewStroke(() => penStroke(wc, horizontalLine(changedRect, 14, 0.45), () => 0.6));
    await frames(wc, 3);
    const changedVerdict = {
      taskId: 'mt-freehand',
      frameId: changedDemo.answerId,
      status: 'partial',
      summary: 'Перевір відповідь.',
      comments: [],
      checkedBy: 'model',
    };
    await B(`showVerdict(${JSON.stringify(changedVerdict)})`);
    await frames(wc, 3);
    const changedUi = await B(`verdictUi(${JSON.stringify(changedDemo.answerId)})`);
    await B(`clearVerdict(${JSON.stringify(changedDemo.answerId)})`);
    await frames(wc, 2);
    M.board13VerdictChanged = { changedSubmitted, changedUi };
    check(
      'verdict stale on submit→show: editing freehand between submitCheck and showVerdict shows verdict as stale immediately',
      changedSubmitted === true &&
        changedUi !== null &&
        changedUi.status === 'partial' &&
        changedUi.stale === true,
      M.board13VerdictChanged,
    );

    // 11j. Tool survival, resize stability, and narrow ~530 px layout + auto-scroll (BOARD-14).
    const rectsBeforeResize = await B('sceneFrameRects()');
    await B('setBoardWidth(530)');
    await frames(wc, 6);
    const rectsAfterResize = await B('sceneFrameRects()');
    await B('setBoardWidth(null)');
    await frames(wc, 6);
    check(
      'resize does not move existing elements',
      JSON.stringify(rectsAfterResize) === JSON.stringify(rectsBeforeResize),
      { beforeCount: Object.keys(rectsBeforeResize).length },
    );

    await B("setTool('hand')");
    await frames(wc, 3);
    await B(`addTutorFormula(${JSON.stringify('x + y = z')})`);
    await frames(wc, 4);
    const toolAfterSync = await B('tool()');
    check('a tool chosen by the student survives a tutor sync', toolAfterSync === 'hand', {
      toolAfterSync,
    });

    await B('resetTutorDoc()');
    await B('setBoardWidth(530)');
    await B('setZoom(1)');
    await B('setScroll(0, 0)');
    await frames(wc, 8);
    await B(`addAnswerDemoFrame('freehand')`);
    const narrowDemo = await B(`addAnswerDemoFrame('number')`);
    await frames(wc, 6);
    const narrowScene = await B('sceneFrameRects()');
    const narrowTutor = narrowScene[narrowDemo.frameId];
    const narrowAnswer = narrowScene[narrowDemo.answerId];
    const narrowAnswerVp = await B(`rect(${JSON.stringify(narrowDemo.answerId)})`);
    const narrowScroll = await B('scroll()');
    const narrowZoom = await B('zoom()');
    const narrowVp = await B('viewport()');
    const narrowAlign = await B(`overlayAlignment(${JSON.stringify(narrowDemo.answerId)})`);
    // Resize back to 1280 and trigger another sync: narrow elements must stay frozen.
    await B('setBoardWidth(null)');
    await frames(wc, 6);
    await B(`addTextToFrame(${JSON.stringify(narrowDemo.frameId)}, 'Resize check')`);
    await frames(wc, 4);
    const afterWideSyncScene = await B('sceneFrameRects()');
    const afterWideTutor = afterWideSyncScene[narrowDemo.frameId];
    const afterWideAnswer = afterWideSyncScene[narrowDemo.answerId];
    M.board14Narrow = {
      narrowTutor,
      narrowAnswer,
      narrowAnswerVp,
      narrowScroll,
      narrowZoom,
      narrowVp,
      narrowAlign,
      afterWideTutor,
      afterWideAnswer,
    };
    check(
      'at ~530 px width the new answer frame is stacked below and scrolled into view with aligned overlay; resize does not reflow it',
      Boolean(
        narrowTutor &&
        narrowAnswer &&
        narrowAnswerVp &&
        narrowAnswer.x === narrowTutor.x &&
        narrowAnswer.y > narrowTutor.y + narrowTutor.h &&
        narrowTutor.x + narrowTutor.w <= 530 &&
        narrowAnswer.x + narrowAnswer.w <= 530 &&
        narrowScroll.y < 0 &&
        narrowZoom === 1 &&
        narrowAnswerVp.x >= 0 &&
        narrowAnswerVp.x + narrowAnswerVp.w <= 530 &&
        narrowAnswerVp.y >= 0 &&
        narrowAnswerVp.y + narrowAnswerVp.h <= narrowVp.h &&
        Math.abs(narrowAlign.dx) <= 1 &&
        Math.abs(narrowAlign.dy) <= 1 &&
        narrowAlign.scrolled.length === 0 &&
        afterWideTutor &&
        afterWideAnswer &&
        afterWideTutor.x === narrowTutor.x &&
        afterWideTutor.w === narrowTutor.w &&
        afterWideAnswer.x === narrowAnswer.x &&
        afterWideAnswer.w === narrowAnswer.w,
      ),
      M.board14Narrow,
    );

    // 11k. The properties panel must not cover a new answer frame (BOARD-14). The panel exists in
    // the desktop layout (board wider than the mobile breakpoint); `later` is the case where the
    // frame is placed on a narrow board (mobile layout, no panel) and the window then grows.
    const panelCase = async (label, { width, later }) => {
      await B('resetTutorDoc()');
      await B("setTool('freedraw')");
      await B(`setBoardWidth(${width})`);
      await B('setZoom(1)');
      await B('setScroll(0, 0)');
      await frames(wc, 8);
      const demo = await B(`addAnswerDemoFrame('freehand')`);
      await frames(wc, 8);
      const placed = await B('sceneFrameRects()');
      if (later) {
        await B(`setBoardWidth(${later})`);
        await frames(wc, 10);
      }
      const id = JSON.stringify(demo.answerId);
      const area = await B(`freeArea(${id})`);
      const align = await B(`overlayAlignment(${id})`);
      const before = await B(`snapshot(${id})`);
      const idsBefore = new Set((await B('strokes()')).map((s) => s.id));
      await penStroke(
        wc,
        wave({ x: area.x, y: area.y - 20, w: Math.min(120, area.w), h: 40 }, 24),
        () => 0.5,
      );
      await frames(wc, 4);
      const after = await B(`snapshot(${id})`);
      // New strokes by id: a frame child is inserted below its frame, not at the end.
      const drawn = (await B('strokes()')).filter((s) => !idsBefore.has(s.id));
      const moved = JSON.stringify(await B('sceneFrameRects()')) !== JSON.stringify(placed);
      const result = {
        area,
        align,
        moved,
        strokes: drawn.length,
        strokeFrame: drawn[0]?.frameId,
        answerId: demo.answerId,
        inSnapshot: before.snapshot.image.data !== after.snapshot.image.data,
      };
      M[`board14Panel_${label}`] = result;
      const withPanel = (later ?? width) >= 730;
      check(
        `${label}: the new answer frame is clear of the panel and a pen stroke reaches its snapshot`,
        (withPanel ? area.inset > 100 : area.inset === 0) &&
          area.w >= 200 &&
          area.hits.every((h) => h === 'canvas') &&
          area.frame.x >= area.inset &&
          !moved &&
          result.strokes === 1 &&
          result.strokeFrame === demo.answerId &&
          result.inSnapshot &&
          Math.abs(align.dx) <= 1 &&
          Math.abs(align.dy) <= 1,
        result,
      );
    };
    await panelCase('narrow530', { width: 530 });
    await panelCase('panel800', { width: 800 });
    await panelCase('grown530to1100', { width: 530, later: 1100 });
    // 11l. «Перевір» is under no bar of Excalidraw's UI, also on a low narrow board (the mobile
    // layout with its bottom bar), and a real click there submits the answer.
    for (const [label, width, height] of [
      ['530x540', 530, 540],
      ['1280', null, null],
    ]) {
      await B('resetTutorDoc()');
      await B("setTool('freedraw')");
      await B(`setBoardWidth(${width})`);
      await B(`setBoardHeight(${height})`);
      await B('setZoom(1)');
      await B('setScroll(0, 0)');
      await frames(wc, 8);
      const demo = await B(`addAnswerDemoFrame('freehand')`);
      await frames(wc, 8);
      const id = JSON.stringify(demo.answerId);
      await click(
        wc,
        await B(
          `center('[data-answer-frame-id="${demo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
        ),
      );
      const area = await B(`freeArea(${id})`);
      await penStroke(
        wc,
        wave({ x: area.x, y: area.y - 20, w: Math.min(120, area.w), h: 40 }, 24),
        () => 0.5,
      );
      await frames(wc, 4);
      await B('clearCheckPayloads()');
      const button = await B(`submitButton(${id})`);
      await click(wc, button);
      const payloads = await B('checkPayloads()');
      M[`board14Submit_${label}`] = { button, payloads };
      check(
        `${label}: «Перевір» of a new answer frame is reachable and a click submits it`,
        button.reachable && payloads.length === 1 && payloads[0].frameId === demo.answerId,
        M[`board14Submit_${label}`],
      );
    }
    // 11m. Switching tools never moves the board (BOARD-14): board sizes of a 1280x800 and a
    // 1100x700 window with the chat, and of 800x600 without it; frames placed with the pen or
    // with the hand selected, nothing drawn yet.
    for (const [width, height] of [
      [880, 716],
      [751, 616],
      [776, 516],
    ]) {
      for (const first of ['freedraw', 'hand']) {
        const label = `${width}x${height}_${first}`;
        await B('resetTutorDoc()');
        await B(`setBoardWidth(${width})`);
        await B(`setBoardHeight(${height})`);
        await B(`setTool('${first}')`);
        await B('setZoom(1)');
        await B('setScroll(0, 0)');
        await frames(wc, 8);
        const demo = await B(`addAnswerDemoFrame('freehand')`);
        await frames(wc, 8);
        const scrolls = [await B('scroll()')];
        for (const tool of ['freedraw', 'eraser', 'hand', 'selection', 'freedraw']) {
          await B(`setTool('${tool}')`);
          await frames(wc, 6);
          scrolls.push(await B('scroll()'));
        }
        const area = await B(`freeArea(${JSON.stringify(demo.answerId)})`);
        M[`board14Tools_${label}`] = { scrolls, area };
        check(
          `${label}: pen, eraser, hand, selection, pen leave the board where it is`,
          scrolls.every((s) => s.x === scrolls[0].x && s.y === scrolls[0].y) &&
            area.inset > 100 &&
            area.frame.x >= area.inset &&
            area.hits.every((h) => h === 'canvas'),
          M[`board14Tools_${label}`],
        );
      }
    }
    // 11n. Verdict in view (BOARD-17): on a 920×800 board (1280×800 minus a 360 px chat),
    //      after showVerdict the panel bounding rect lies inside the board bounding rect.
    await B('resetTutorDoc()');
    await B('setBoardWidth(920)');
    await B('setBoardHeight(800)');
    await B('setZoom(1)');
    await B('setScroll(0, 0)');
    await frames(wc, 8);
    const vViewDemo = await B(`addAnswerDemoFrame('freehand')`);
    await frames(wc, 8);
    await B(
      `showVerdict(${JSON.stringify({
        taskId: 'mt-freehand',
        frameId: vViewDemo.answerId,
        status: 'partial',
        summary: 'Перевір знак у другому рядку.',
        comments: [{ text: 'Тут має бути мінус' }, { text: 'Перевір коефіцієнт' }],
        checkedBy: 'model',
      })})`,
    );
    await frames(wc, 8);
    const panelInBoard = await B(`verdictPanelInBoard(${JSON.stringify(vViewDemo.answerId)})`);
    M.board17VerdictInView = panelInBoard;
    check(
      'verdict in view: on 920×800 board the verdict panel lies inside the board rect',
      panelInBoard !== null && panelInBoard.inside === true,
      panelInBoard,
    );
    await B(`clearVerdict(${JSON.stringify(vViewDemo.answerId)})`);

    await B("setTool('freedraw')");
    await B('setBoardWidth(null)');
    await B('setBoardHeight(null)');
    await frames(wc, 6);

    // 11n2. The verdict never covers the next step (BOARD-29).
    await B('resetTutorDoc()');
    await B('setZoom(1)');
    await B('setScroll(0, 0)');
    await frames(wc, 6);
    const room = { zooms: [] };
    const showLong = (id, times) =>
      B(
        `showVerdict(${JSON.stringify({
          taskId: 'mt-freehand',
          frameId: id,
          status: 'partial',
          summary:
            'Перевір знак біля другого доданка: він змінюється, коли розкриваєш дужки. '.repeat(
              times,
            ),
          comments: [{ text: 'Тут загублено мінус.' }, { text: 'А цей крок правильний.' }],
          checkedBy: 'model',
        })})`,
      );
    const roomA = await B(`addAnswerDemoFrame('freehand')`);
    await showLong(roomA.answerId, 2);
    await frames(wc, 6);
    const roomB = await B(`addAnswerDemoFrame('freehand')`);
    await frames(wc, 6);
    room.before = await B(`verdictFold(${JSON.stringify(roomA.answerId)})`);
    // The third step comes before the verdict of the second one, which is a long one.
    await B(`addAnswerDemoFrame('freehand')`);
    await frames(wc, 6);
    const roomFrames = JSON.stringify(await B('elementPositions()'));
    await showLong(roomB.answerId, 12);
    await B(`focus(${JSON.stringify(roomB.answerId)})`);
    await frames(wc, 6);
    for (const zoom of [0.6, 1, 1.5]) {
      await B(`setZoom(${zoom})`);
      await frames(wc, 5);
      room.zooms.push(await B(`verdictFold(${JSON.stringify(roomB.answerId)})`));
    }
    await B('setZoom(1)');
    await B(`focus(${JSON.stringify(roomB.answerId)})`);
    await frames(wc, 5);
    room.folded = await B(`verdictFold(${JSON.stringify(roomB.answerId)})`);
    const foldAt = () =>
      B(`center('[data-verdict-panel-for="${roomB.answerId}"] .tutor-verdict-fold')`);
    await click(wc, await foldAt());
    await frames(wc, 4);
    room.opened = await B(`verdictFold(${JSON.stringify(roomB.answerId)})`);
    await click(wc, await foldAt());
    await frames(wc, 4);
    room.closed = await B(`verdictFold(${JSON.stringify(roomB.answerId)})`);
    room.still = JSON.stringify(await B('elementPositions()')) === roomFrames;
    M.board29 = room;
    check(
      'BOARD-29: a verdict never covers the next step, opens in full by its button, moves nothing',
      room.before.over.length === 0 &&
        !room.before.cut &&
        room.zooms.every((z) => z.over.length === 0 && z.cut && z.button) &&
        room.opened.open &&
        !room.opened.cut &&
        room.opened.height > room.folded.height &&
        room.closed.height === room.folded.height &&
        room.still,
      room,
    );

    // 11n3. A tutor command in the middle of a stroke does not cut it (BOARD-31).
    const uncut = {};
    const midway = {
      none: null,
      frame: () => B(`addAnswerDemoFrame('freehand')`),
      language: () => B('setEnglish(true)'),
    };
    for (const tool of ['freedraw', 'arrow', 'line', 'eraser']) {
      for (const [name, change] of Object.entries(midway)) {
        await B('setEnglish(false)');
        await B('resetTutorDoc()');
        await B('clearStudentLayer()');
        await B('setScroll(0, 0)');
        const demo = await B(`addAnswerDemoFrame('freehand')`);
        await frames(wc, 5);
        const area = await B(`freeArea(${JSON.stringify(demo.answerId)})`);
        const at = { x: area.x, y: area.y - 20, w: Math.min(160, area.w), h: 24 };
        await B("setTool('freedraw')");
        if (tool === 'eraser') await penStroke(wc, wave(at, 12), () => 0.5);
        await click(wc, await B(`center('[data-testid="toolbar-${tool}"]')`));
        await frames(wc, 3);
        let done = false;
        let drawing = null;
        let same = null;
        await penStroke(wc, wave(at, 25), () => 0.5, {
          between: async (i) => {
            if (done || i < 9) return;
            done = true;
            await B('rememberInk()');
            await change?.();
            drawing = await B('drawing()');
            same = await B('sameInk()');
          },
        });
        const [ink, ...more] = await B('studentInk()');
        (uncut[tool] ??= {})[name] = {
          drawing,
          same,
          points: ink?.points ?? 0,
          width: ink?.width ?? 0,
          more: more.length,
          tutor: await B('tutorCount()'),
        };
      }
    }
    await B('setEnglish(false)');
    await B("setTool('freedraw')");
    M.board31 = uncut;
    check(
      'BOARD-31: a tutor command or another language in the middle of a stroke does not cut it',
      Object.entries(uncut).every(
        ([tool, { none, frame, language }]) =>
          // Excalidraw may skip the last moves of an arrow, with a command or without: the exact
          // width is not compared, nor the number of points: a slow machine merges the moves of the pen.
          // A cut one ends before the middle (69 of 128 px). The eraser has nothing to cut, but the
          // ink under it must stay the same objects, too.
          [none, frame, language].every((r) =>
            tool === 'eraser'
              ? r.same && r.width === 0 && r.drawing === null
              : r.same && r.drawing === 'in-scene' && r.width > 90,
          ) &&
          [none, frame, language].every((r) => r.more === 0) &&
          frame.tutor === 2 * none.tutor &&
          language.tutor === none.tutor,
      ),
      uncut,
    );

    // 11o. Answers without a pen (BOARD-16): text alone and arrow alone enable «Перевір» and
    //      appear as non-background pixels in the snapshot PNG.
    for (const markKind of ['text', 'arrow']) {
      await B('resetTutorDoc()');
      await B('setZoom(1)');
      await B('setScroll(0, 0)');
      await frames(wc, 6);
      const demo = await B(`addAnswerDemoFrame('freehand')`);
      await B(`focus(${JSON.stringify(demo.answerId)})`);
      await frames(wc, 5);
      const confPt = await B(
        `center('[data-answer-frame-id="${demo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
      );
      if (confPt) await click(wc, confPt);
      await frames(wc, 3);
      const uiBefore = await B(`answerUi(${JSON.stringify(demo.answerId)})`);
      const created = await B(
        `addStudentAnswerMark(${JSON.stringify(demo.answerId)}, ${JSON.stringify(markKind)})`,
      );
      await frames(wc, 5);
      const uiAfter = await B(`answerUi(${JSON.stringify(demo.answerId)})`);
      const contentIds = await B(`frameContentIds(${JSON.stringify(demo.answerId)})`);
      const snap = await js(wc, `window.boardTest.snapshot(${JSON.stringify(demo.answerId)})`);
      const analysis = await js(
        wc,
        `window.boardTest.analyse(${JSON.stringify(snap.snapshot.image.data)}, ${JSON.stringify(created.rel)})`,
      );
      M[`board16_${markKind}`] = { uiBefore, uiAfter, created, contentIds, analysis };
      check(
        `BOARD-16 freehand: ${markKind} alone enables «Перевір» and appears in snapshot PNG`,
        uiBefore &&
          uiBefore.submitDisabled === true &&
          uiAfter &&
          uiAfter.submitDisabled === false &&
          contentIds.includes(created.id) &&
          analysis.region > 0.005,
        M[`board16_${markKind}`],
      );
    }

    // Transparent rectangle drawn around the frame leaves «Перевір» disabled.
    await B('resetTutorDoc()');
    await B('setZoom(1)');
    await B('setScroll(0, 0)');
    await frames(wc, 6);
    const wrapDemo = await B(`addAnswerDemoFrame('freehand')`);
    await B(`focus(${JSON.stringify(wrapDemo.answerId)})`);
    await frames(wc, 5);
    const wrapConfPt = await B(
      `center('[data-answer-frame-id="${wrapDemo.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
    );
    if (wrapConfPt) await click(wc, wrapConfPt);
    await frames(wc, 3);
    const wrapUiBefore = await B(`answerUi(${JSON.stringify(wrapDemo.answerId)})`);
    const wrapRect = await B(`addTransparentRectAroundFrame(${JSON.stringify(wrapDemo.answerId)})`);
    await frames(wc, 5);
    const wrapUiAfter = await B(`answerUi(${JSON.stringify(wrapDemo.answerId)})`);
    M.board16_transparentWrap = { wrapUiBefore, wrapRect, wrapUiAfter };
    check(
      'BOARD-16 freehand: transparent rectangle around frame leaves «Перевір» disabled',
      wrapUiBefore &&
        wrapUiBefore.submitDisabled === true &&
        wrapUiAfter &&
        wrapUiAfter.submitDisabled === true,
      M.board16_transparentWrap,
    );

    // Wheel and Ctrl+wheel over widget bar and footer scroll and zoom the board without editing number input.
    const sendWheel = async (pt, deltaY, ctrl = false) => {
      wc.sendInputEvent({
        type: 'mouseWheel',
        x: pt.x,
        y: pt.y,
        deltaX: 0,
        deltaY,
        wheelTicksX: 0,
        wheelTicksY: deltaY > 0 ? 1 : -1,
        hasPreciseScrollingDeltas: true,
        canScroll: true,
        modifiers: ctrl ? ['control'] : [],
      });
      await frames(wc, 6);
    };
    for (const [barLabel, barSelector] of [
      ['widget bar', '.tutor-answer-widget'],
      ['footer', '.tutor-answer-footer'],
    ]) {
      await B('resetTutorDoc()');
      await B('setZoom(1)');
      await B('setScroll(0, 0)');
      await frames(wc, 6);
      const wheelDemo = await B(`addAnswerDemoFrame('number')`);
      await B(`focus(${JSON.stringify(wheelDemo.answerId)})`);
      await frames(wc, 6);
      const barPt = await B(
        `center('[data-answer-frame-id="${wheelDemo.answerId}"] ${barSelector}')`,
      );
      const uiBeforeWheel = await B(`answerUi(${JSON.stringify(wheelDemo.answerId)})`);
      const scrollBefore = await B('scroll()');
      const zoomBefore = await B('zoom()');
      if (barPt) {
        await sendWheel(barPt, -120, false);
      }
      const scrollAfter = await B('scroll()');
      const uiAfterScroll = await B(`answerUi(${JSON.stringify(wheelDemo.answerId)})`);
      if (barPt) {
        await sendWheel(barPt, -120, true);
      }
      const zoomAfter = await B('zoom()');
      const uiAfterZoom = await B(`answerUi(${JSON.stringify(wheelDemo.answerId)})`);
      M[`board16_wheel_${barLabel}`] = {
        barPt,
        scrollBefore,
        scrollAfter,
        zoomBefore,
        zoomAfter,
        numberBefore: uiBeforeWheel && uiBeforeWheel.numberValue,
        numberAfterScroll: uiAfterScroll && uiAfterScroll.numberValue,
        numberAfterZoom: uiAfterZoom && uiAfterZoom.numberValue,
      };
      check(
        `BOARD-16 wheel forwarding: wheel scrolls and Ctrl+wheel zooms over ${barLabel}`,
        Boolean(barPt) &&
          (scrollAfter.x !== scrollBefore.x || scrollAfter.y !== scrollBefore.y) &&
          zoomAfter !== zoomBefore &&
          uiBeforeWheel &&
          uiAfterScroll &&
          uiAfterZoom &&
          uiBeforeWheel.numberValue === uiAfterScroll.numberValue &&
          uiBeforeWheel.numberValue === uiAfterZoom.numberValue,
        M[`board16_wheel_${barLabel}`],
      );
    }

    // 11p. BOARD-15: host checkControls mode, hidden menu, non-overlapping top-left slot
    //      at 660 / 760 / 1160 px, and computed --color-primary matching accent in both themes.
    await B('setHostMode(true)');
    await B('resetTutorDoc()');
    await B('setBoardWidth(1160)');
    await B('setBoardHeight(800)');
    await B('setZoom(1)');
    await B('setScroll(0, 0)');
    await B("setTool('freedraw')");
    await frames(wc, 8);
    const b15Demo = await B(`addAnswerDemoFrame('freehand')`);
    await frames(wc, 6);
    const b15Area = await B(`freeArea(${JSON.stringify(b15Demo.answerId)})`);
    await penStroke(
      wc,
      wave({ x: b15Area.x, y: b15Area.y - 20, w: Math.min(120, b15Area.w), h: 40 }, 24),
      () => 0.5,
    );
    await frames(wc, 4);
    const b15StrokeColor = await B('lastStudentStrokeColor()');
    await B('clearCheckPayloads()');
    const b15Audit = await B(`chromeAudit(${JSON.stringify(b15Demo.answerId)})`);
    const b15Status = await B('answerStatus()');
    const b15WithoutConf = await B(`submitCheck(${JSON.stringify(b15Demo.answerId)})`);
    const b15WithConf = await B(
      `submitCheckWithConfidence(${JSON.stringify(b15Demo.answerId)}, 'confident')`,
    );
    const b15Payloads = await B('checkPayloads()');
    M.board15Host = { b15Audit, b15Status, b15WithoutConf, b15WithConf, b15Payloads };
    check(
      'BOARD-15 host mode: no «Перевір»/confidence in frame, submit without confidence returns false, submit with confidence reaches onCheck once, menu hidden',
      b15Audit.frameControls &&
        b15Audit.frameControls.hasSubmit === false &&
        b15Audit.frameControls.hasConfidence === false &&
        b15Audit.frameControls.hasFooter === false &&
        b15Audit.frameControls.hasLabel === true &&
        b15Audit.menuVisible === false &&
        b15Audit.menuFocusable === false &&
        b15Status &&
        b15Status.frameId === b15Demo.answerId &&
        b15Status.ready === true &&
        b15WithoutConf === false &&
        b15WithConf === true &&
        b15Payloads.length === 1 &&
        b15Payloads[0].confidence === 'confident',
      M.board15Host,
    );

    const rectsIntersect = (a, b) => {
      if (!a || !b) return false;
      const eps = 1;
      return (
        a.x < b.right - eps && b.x < a.right - eps && a.y < b.bottom - eps && b.y < a.bottom - eps
      );
    };
    const widthChecks = {};
    const sizes = [
      [660, 700],
      [760, 644],
      [760, 700],
      [1160, 644],
      [1160, 700],
    ];
    const layouts = sizes.flatMap(([w, h]) =>
      ['freedraw', 'rectangle', 'text'].map((t) => [w, h, t]),
    );
    for (const [width, height, tool] of layouts) {
      await B(`setBoardWidth(${width})`);
      await B(`setBoardHeight(${height})`);
      await B(`setTool('${tool}')`);
      await frames(wc, 12);
      const r = await B('chromeRects()');
      const board = r.board[0];
      const hits = (as, bs) => as.some((a) => bs.some((b) => rectsIntersect(a, b)));
      const outside = [...r.slot, ...r.tools, ...r.panel, ...r.footer].filter(
        (e) =>
          e.x < board.x - 1 ||
          e.right > board.right + 1 ||
          e.y < board.y - 1 ||
          e.bottom > board.bottom + 1,
      );
      widthChecks[`${width}x${height} ${tool}`] = {
        slot: r.slot[0] ?? null,
        tools: r.tools.length,
        panel: r.panel[0] ?? null,
        slotTools: hits(r.slot, r.tools) || hits(r.slot, r.toolbar),
        slotPanel: hits(r.slot, r.panel),
        toolsPanel: hits(r.toolbar, r.panel),
        panelFooter: hits(r.panel, r.footer),
        outside,
      };
    }
    M.board15Widths = widthChecks;
    check(
      'BOARD-15 layout: slot, tools, pen panel and footer do not intersect at 660–1160 px, height up to 700',
      Object.values(widthChecks).every(
        (w) =>
          w.slot &&
          w.tools > 0 &&
          !w.slotTools &&
          !w.slotPanel &&
          !w.toolsPanel &&
          !w.panelFooter &&
          w.outside.length === 0,
      ),
      widthChecks,
    );

    // An expanded lesson plan is the host's list, positioned from the slot: it stays under the
    // tool bar, takes the pointer above Excalidraw's UI and does not move the slot itself.
    const openPlan = {};
    for (const width of [760, 1160]) {
      await B(`setBoardWidth(${width})`);
      await B('setBoardHeight(644)');
      await B("setTool('freedraw')");
      await frames(wc, 12);
      const slotBefore = (await B('chromeRects()')).slot[0];
      const onTop = await js(
        wc,
        `(() => {
          const list = document.createElement('div');
          list.id = 'open-plan';
          list.style.cssText = 'position:absolute;top:calc(100% + 8px);left:0;width:320px;height:400px;background:#fff;pointer-events:auto';
          document.querySelector('.tutor-board-top-left-inner').append(list);
          const r = list.getBoundingClientRect();
          return [0.1, 0.5, 0.9].every((f) => document.elementFromPoint(r.x + r.width * f, r.y + r.height * f) === list);
        })()`,
      );
      const r = await B('chromeRects()');
      const list = await js(
        wc,
        `(() => { const r = document.getElementById('open-plan').getBoundingClientRect(); document.getElementById('open-plan').remove(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; })()`,
      );
      openPlan[width] = {
        onTop,
        list,
        overTools: r.tools.some((t) => rectsIntersect(list, t)),
        slotMoved: JSON.stringify(r.slot[0]) !== JSON.stringify(slotBefore),
      };
    }
    M.board15OpenPlan = openPlan;
    check(
      'BOARD-15: an expanded list from the slot stays clear of the tools and takes the pointer',
      Object.values(openPlan).every((p) => p.onTop && !p.overTools && !p.slotMoved),
      openPlan,
    );

    // The pen draws right next to the slot, and a focused frame lands below it.
    const besideSlot = {};
    for (const width of [760, 1160]) {
      await B(`setBoardWidth(${width})`);
      await B('setBoardHeight(700)');
      await B("setTool('freedraw')");
      await frames(wc, 10);
      const slot = (await B('chromeRects()')).slot[0];
      const before = (await B('strokes()')).length;
      const y = (slot.y + slot.bottom) / 2;
      await drawNewStroke(() =>
        penStroke(wc, wave({ x: slot.right + 6, y: y - 10, w: 40, h: 20 }, 16), () => 0.6),
      );
      const drawn = (await B('strokes()')).length - before;
      await B(`focus(${JSON.stringify(b15Demo.answerId)})`);
      await frames(wc, 8);
      const chrome = await B('chromeRects()');
      const frame = await B(`rect(${JSON.stringify(b15Demo.answerId)})`);
      besideSlot[width] = { drawn, slotBottom: chrome.slot[0].bottom, frameTop: frame.y };
    }
    M.board15Beside = besideSlot;
    check(
      'BOARD-15: the pen draws beside the slot and a focused answer frame stays below it',
      Object.values(besideSlot).every((b) => b.drawn === 1 && b.frameTop >= b.slotBottom - 1),
      besideSlot,
    );
    await B('setBoardWidth(1160)');
    await B('setBoardHeight(800)');

    const themePrimary = {};
    for (const [theme, expected] of [
      ['light', '#2d5047'],
      ['dark', '#aaca82'],
    ]) {
      nativeTheme.themeSource = theme;
      await wait(150);
      await frames(wc, 6);
      const own = await B(`computedVar('.tutor-board .excalidraw', '--color-primary')`);
      // A host rule of the shape `@tutor/ui` uses must win over the package palette.
      await B(
        `injectCss(':root .excalidraw.excalidraw { --color-primary: rgb(1, 2, 3); --button-hover-bg: rgb(4, 5, 6); }')`,
      );
      const hosted = await B(`computedVar('.tutor-board .excalidraw', '--color-primary')`);
      await B('injectCss(null)');
      themePrimary[theme] = { own, expected, hosted };
    }
    M.board15ThemePrimary = themePrimary;
    check(
      'BOARD-15 theme: --color-primary is the accent in both themes and a host rule overrides it',
      Object.values(themePrimary).every((t) => t.own === t.expected && t.hosted === 'rgb(1, 2, 3)'),
      themePrimary,
    );

    // No purple chrome: idle, hovered tool, colour picker, context menu, help dialog.
    const purple = {};
    await B('setBoardHeight(null)');
    await B('setBoardWidth(null)');
    await frames(wc, 8);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(150);
      await frames(wc, 6);
      await B("setTool('freedraw')");
      await frames(wc, 4);
      const found = { idle: await B('purpleAudit()') };
      const tool = (await B('chromeRects()')).tools[2];
      wc.sendInputEvent({
        type: 'mouseMove',
        x: Math.round((tool.x + tool.right) / 2),
        y: Math.round((tool.y + tool.bottom) / 2),
      });
      await wait(200);
      found.hover = await B('purpleAudit()');
      await js(
        wc,
        `document.querySelector('.App-menu__left .color-picker__button.active-color, .App-menu__left [aria-haspopup="dialog"]')?.click()`,
      );
      await wait(250);
      found.picker = await B('purpleAudit()');
      await key(wc, 'Escape', 'Escape', 27);
      await wait(150);
      await B("setTool('selection')");
      await frames(wc, 4);
      const spot = { x: 700, y: 560 };
      await click(wc, spot, 'right');
      await wait(250);
      found.contextMenu = await B('purpleAudit()');
      found.contextMenuRects = (await B('chromeRects()')).contextMenu;
      found.contextMenuAt = spot;
      await key(wc, 'Escape', 'Escape', 27);
      await wait(150);
      await key(wc, '?', 'Slash', 191, 8, '?');
      await wait(350);
      found.help = await B('purpleAudit()');
      found.helpOpen = (await B('chromeRects()')).dialog.length;
      // Excalidraw closes the dialog on Escape only while the focus is inside it.
      await js(
        wc,
        `document.querySelector('.excalidraw-modal-container .Modal__content')?.focus()`,
      );
      await key(wc, 'Escape', 'Escape', 27);
      await wait(300);
      found.helpLeft = (await B('chromeRects()')).dialog.length;
      purple[theme] = found;
    }
    M.board15Purple = purple;
    check(
      'BOARD-15: no purple chrome (idle, hover, colour picker, context menu, help) in both themes',
      Object.values(purple).every(
        (t) =>
          t.helpOpen > 0 &&
          t.helpLeft === 0 &&
          t.contextMenuRects.length > 0 &&
          [t.idle, t.hover, t.picker, t.contextMenu, t.help].every((list) => list.length === 0),
      ),
      purple,
    );
    nativeTheme.themeSource = 'light';
    await wait(150);

    // A board below a host header: the query container must not displace Excalidraw's popups.
    await js(wc, `document.getElementById('root').style.margin = '56px 0 0 40px'`);
    await B('setBoardWidth(900)');
    await B('setBoardHeight(644)');
    await frames(wc, 10);
    const offsetSpot = { x: 640, y: 320 };
    await click(wc, offsetSpot, 'right');
    await wait(250);
    const offsetMenu = (await B('chromeRects()')).contextMenu[0] ?? null;
    await key(wc, 'Escape', 'Escape', 27);
    await js(wc, `document.getElementById('root').style.margin = ''`);
    M.board15OffsetMenu = { at: offsetSpot, menu: offsetMenu };
    check(
      'BOARD-15: context menu opens at the pointer on an offset board with the top-left slot',
      offsetMenu !== null &&
        Math.abs(offsetMenu.x - offsetSpot.x) <= 4 &&
        offsetMenu.y <= offsetSpot.y + 4 &&
        offsetMenu.bottom >= offsetSpot.y - 4,
      M.board15OffsetMenu,
    );

    // Default pen colour is the student's blue; a chosen colour survives theme and prop changes.
    await B("setTool('freedraw')");
    const chosen = await B('currentStrokeColor()');
    await B("setStrokeColor('#e03131')");
    nativeTheme.themeSource = 'dark';
    await wait(150);
    await B('setHostMode(false)');
    await frames(wc, 4);
    await B('setHostMode(true)');
    await frames(wc, 6);
    const kept = await B('currentStrokeColor()');
    await B(`setStrokeColor(${JSON.stringify(chosen)})`);
    nativeTheme.themeSource = 'light';
    await wait(150);
    M.board15Colour = { initialStroke: b15StrokeColor, chosen, kept };
    check(
      'BOARD-15: the first pen stroke is student blue and a chosen colour is not overwritten',
      b15StrokeColor?.toLowerCase() === '#2b568f' && kept === '#e03131',
      M.board15Colour,
    );

    // BOARD-18: our six colours, the pen colour of the settings, a panel with only what is needed.
    const b18 = { pen: await B('penPanel()') };
    const b18Stroke = async (dy) => {
      await penStroke(
        wc,
        wave({ x: b15Area.x, y: b15Area.y + dy, w: Math.min(120, b15Area.w), h: 12 }, 16),
        () => 0.5,
      );
      await frames(wc, 4);
      return await B('lastStudentStrokeColor()');
    };
    b18.before = await B('studentColors()');
    await B("setPenColor('purple')");
    await frames(wc, 4);
    b18.afterSetting = await b18Stroke(20);
    b18.active = (await B('penPanel()')).active;
    await click(wc, await B(`center('[data-testid="color-top-pick-#b01515"]')`));
    await frames(wc, 4);
    b18.afterClick = await b18Stroke(36);
    b18.after = await B('studentColors()');
    await B("setTool('rectangle')");
    await frames(wc, 4);
    b18.rectangle = await B('penPanel()');
    // A background chosen for shapes must not fill a closed stroke of the pen.
    await click(wc, await B(`center('[data-testid="color-top-pick-#a5d8ff"]')`));
    await B("setTool('freedraw')");
    await frames(wc, 4);
    const ring = { x: b15Area.x + 40, y: b15Area.y - 30 };
    await penStroke(
      wc,
      Array.from({ length: 33 }, (_, i) => ({
        x: ring.x + 14 * Math.cos((i / 32) * 2 * Math.PI),
        y: ring.y + 14 * Math.sin((i / 32) * 2 * Math.PI),
      })),
      () => 0.5,
    );
    await frames(wc, 4);
    b18.ring = (await B('studentBackgrounds()')).at(-1);
    await B("setTool('rectangle')");
    await frames(wc, 4);
    b18.shapeBackground = (await B('penPanel()')).active;
    await click(wc, await B(`center('[data-testid="color-top-pick-transparent"]')`));
    check(
      'BOARD-18: the pen has six colours, width and opacity; background only for shapes',
      b18.pen.picks.length === 6 &&
        b18.pen.active.length === 1 &&
        !b18.pen.background &&
        !b18.pen.layers &&
        b18.pen.opacity &&
        !b18.pen.scrolls &&
        !b18.pen.cut &&
        b18.rectangle.background &&
        !b18.rectangle.layers,
      b18,
    );
    check(
      'BOARD-18: the setting and a click colour new strokes at once, old ones keep theirs',
      b18.afterSetting === '#8a2fc9' &&
        b18.active[0] === '#8a2fc9' &&
        b18.afterClick === '#b01515' &&
        b18.before.length > 0 &&
        b18.after.length === b18.before.length + 2 &&
        b18.before.every((c, i) => b18.after[i] === c),
      b18,
    );
    check(
      'BOARD-18: a closed pen stroke is not filled, shapes keep their background; colours have names',
      b18.ring?.[0] === 'freedraw' &&
        b18.ring[1] === 'transparent' &&
        b18.shapeBackground.includes('#a5d8ff') &&
        b18.pen.names.join() === 'Чорний,Червоний,Зелений,Синій,Помаранчевий,Фіолетовий',
      b18,
    );
    M.board18 = b18;
    await B("setPenColor('blue')");
    await B("setTool('freedraw')");
    await frames(wc, 4);

    // The model's PNG does not depend on the theme (the «Твоя відповідь» label is HTML).
    const snapExpr = `window.boardTest.snapshot(${JSON.stringify(b15Demo.answerId)})`;
    const snapLight = await js(wc, snapExpr);
    nativeTheme.themeSource = 'dark';
    await wait(150);
    await frames(wc, 6);
    const snapDark = await js(wc, snapExpr);
    check(
      'BOARD-15: the answer frame PNG is byte-identical in light and dark themes',
      snapLight.snapshot.image.data === snapDark.snapshot.image.data,
      { light: snapLight.snapshot.image.data.length, dark: snapDark.snapshot.image.data.length },
    );
    if (evidenceDir)
      save(
        evidenceDir,
        'board15-snapshot.png',
        Buffer.from(snapLight.snapshot.image.data, 'base64'),
      );
    nativeTheme.themeSource = 'light';

    // Screenshots: the lesson screen in host mode (answer frame, verdicts, demand and supply).
    await B('resetTutorDoc()');
    await B('clearStudentLayer()');
    await B('setBoardHeight(700)');
    const lesson = await B(`addAnswerDemoFrame('freehand')`);
    await B(`addCurveTo(${JSON.stringify(lesson.frameId)}, 'demand')`);
    await B(`addCurveTo(${JSON.stringify(lesson.frameId)}, 'supply')`);
    const shoot = async (name) => {
      await frames(wc, 10);
      const shot = await wc.capturePage();
      const box = (await B('chromeRects()')).board[0];
      const png = shot
        .crop({ x: 0, y: 0, width: Math.ceil(box.right), height: Math.ceil(box.bottom) })
        .toPNG();
      save(outDir, `${name}.png`, png);
      if (evidenceDir) save(evidenceDir, `${name}.png`, png);
    };
    // One answer stroke, so the verdicts in the shots belong to something.
    await B(`focus(${JSON.stringify(lesson.answerId)})`);
    await B("setTool('freedraw')");
    await frames(wc, 8);
    const inkRect = await B(`rect(${JSON.stringify(lesson.answerId)})`);
    await drawNewStroke(() =>
      penStroke(
        wc,
        wave({ x: inkRect.x + 20, y: inkRect.y + 30, w: inkRect.w / 2, h: 60 }, 30),
        () => 0.6,
      ),
    );
    for (const width of [760, 1160]) {
      for (const theme of ['light', 'dark']) {
        nativeTheme.themeSource = theme;
        await B(`setBoardWidth(${width})`);
        await B("setTool('freedraw')");
        await wait(1500);
        await B('fit()');
        await B(`clearVerdict(${JSON.stringify(lesson.answerId)})`);
        await shoot(`board15-lesson-${width}-${theme}`);
        await B(`focus(${JSON.stringify(lesson.answerId)})`);
        await shoot(`board15-answer-${width}-${theme}`);
        for (const [status, checkedBy] of [
          ['correct', 'code'],
          ['wrong', 'model'],
        ]) {
          await B(
            `showVerdict(${JSON.stringify({
              taskId: 'mt-freehand',
              frameId: lesson.answerId,
              status,
              summary:
                status === 'correct' ? 'Так, попит зсунувся праворуч.' : 'Перевір напрямок зсуву.',
              comments: [],
              checkedBy,
            })})`,
          );
          await shoot(`board15-verdict-${status}-${width}-${theme}`);
        }
        await B(`clearVerdict(${JSON.stringify(lesson.answerId)})`);
      }
    }

    nativeTheme.themeSource = 'system';

    await B('setHostMode(false)');
    await B('setBoardWidth(null)');
    await B('setBoardHeight(null)');
    await frames(wc, 6);

    // 11s. Diagram of blocks (BOARD-11). It stays on the board, so the save below covers it too.
    const diagramSmall = JSON.stringify(await B("addTutorFrame('Чому зростає ціна')"));
    const smallId = await B(
      `addDiagramTo(${diagramSmall}, ${JSON.stringify([
        'Зростання доходів',
        'Попит',
        'Пропозиція',
        'Рівноважна ціна',
        'Обсяг виробництва',
      ])}, ${JSON.stringify([
        [0, 1, 'збільшує'],
        [1, 3, 'підіймає'],
        [2, 3, 'стримує'],
        [3, 4],
        [4, 2, 'з часом'],
      ])})`,
    );
    const diagramBig = JSON.stringify(await B("addTutorFrame('Двадцять блоків')"));
    const bigId = await B(
      `addDiagramTo(${diagramBig}, ${JSON.stringify(
        Array.from({ length: 20 }, (_, i) => `Блок ${i + 1}`),
      )}, ${JSON.stringify([
        ...Array.from({ length: 14 }, (_, i) => [Math.floor(i / 2), i + 1]),
        [9, 1, 'цикл'],
        [2, 13],
        [15, 16],
        [16, 16, 'повтор'],
      ])})`,
    );
    // The fan of the review of #64: a label between two lines, and capitals.
    const diagramFan = JSON.stringify(await B("addTutorFrame('Бюджет держави')"));
    const fanId = await B(
      `addDiagramTo(${diagramFan}, ${JSON.stringify([
        'Держава',
        'Податки',
        'Видатки',
        'Трансферти',
      ])}, ${JSON.stringify([
        [0, 1, 'збирає'],
        [0, 2, 'фінансує'],
        [0, 3, 'виплачує'],
      ])})`,
    );
    const capitalsId = await B(
      `addDiagramTo(${diagramFan}, ${JSON.stringify([
        'ДОВГОСТРОКОВА РІВНОВАГА',
        'ЗАОЩАДЖЕННЯ ДОМОГОСПОДАРСТВ',
        'Ринок праці',
      ])}, ${JSON.stringify([
        [0, 1, 'ДОВГОСТРОКОВА'],
        [0, 2, 'монополістична'],
        [1, 2, 'ЗАОЩАДЖЕННЯ'],
        [2, 0, 'ФІНАНСУЄ'],
        [1, 1, 'ВІДСОТКИ'],
      ])})`,
    );
    M.diagram = {
      fan: await B(`diagramFit(${JSON.stringify(fanId)})`),
      capitals: await B(`diagramFit(${JSON.stringify(capitalsId)})`),
      small: await B(`diagramFit(${JSON.stringify(smallId)})`),
      big: await B(`diagramFit(${JSON.stringify(bigId)})`),
    };
    check(
      'diagram: 5 and 20 blocks are drawn, locked, and every real label fits its block',
      M.diagram.small.blocks === 5 &&
        M.diagram.big.blocks === 20 &&
        [M.diagram.fan, M.diagram.capitals, M.diagram.small, M.diagram.big].every(
          (d) => d.locked && d.overflow.length === 0,
        ),
      M.diagram,
    );
    for (const [name, frameId] of [
      ['blocks', diagramSmall],
      ['fan', diagramFan],
      ['20-blocks', diagramBig],
    ]) {
      save(
        outDir,
        `board11-${name}-snapshot.png`,
        Buffer.from(
          (await js(wc, `window.boardTest.snapshot(${frameId})`)).snapshot.image.data,
          'base64',
        ),
      );
      if (name === '20-blocks') continue;
      for (const theme of ['light', 'dark']) {
        nativeTheme.themeSource = theme;
        await B('setZoom(1)');
        await B(`focus(${frameId})`);
        await wait(500);
        save(outDir, `board11-${name}-${theme}.png`, (await wc.capturePage()).toPNG());
      }
      nativeTheme.themeSource = 'system';
    }

    // 11t. Mermaid (BOARD-11). The pictures stay on the board, so the save below covers them too.
    const scriptsBefore = await B('scripts()');
    const mermaidSources = {
      flowchart:
        'flowchart TD\n  A[Зростання доходів] -->|збільшує| B(Попит)\n  B --> C{Ціна вища?}\n  C -->|так| D[Пропозиція росте]\n  C -->|ні| B\n  subgraph Ринок\n    B\n    C\n  end\n  classDef hot fill:#ffd8a8\n  class D hot',
      sequence:
        'sequenceDiagram\n  participant П as Покупець\n  participant М as Магазин\n  П->>М: Скільки коштує?\n  М-->>П: 120 ₴\n  loop щотижня\n    П->>М: Купує хліб\n  end\n  Note over П,М: Рівновага',
      gantt:
        'gantt\n  title План курсу\n  dateFormat YYYY-MM-DD\n  axisFormat %d.%m\n  section Теорія\n  Попит і пропозиція :a, 2026-01-05, 7d\n  Еластичність :b, after a, 5d\n  section Практика\n  Задачі :after b, 4d',
      er: 'erDiagram\n  CUSTOMER ||--o{ ORDER : "робить"\n  ORDER ||--|{ LINE : "містить"\n  CUSTOMER {\n    string name "імʼя"\n    int id PK\n  }',
      state:
        'stateDiagram-v2\n  [*] --> Спад\n  Спад --> Пожвавлення: стимули\n  Пожвавлення --> Пік\n  Пік --> Спад: перегрів\n  Пік --> [*]',
      pie: 'pie showData\n  title Структура ВВП\n  "Споживання" : 68\n  "Інвестиції" : 14\n  "Держава" : 18',
    };
    const mermaidFrames = {};
    M.mermaid = {};
    for (const [type, src] of Object.entries(mermaidSources)) {
      const frameId = await B(`addTutorFrame(${JSON.stringify(`Mermaid: ${type}`)})`);
      mermaidFrames[type] = frameId;
      const drawn = await B(`mermaid(${JSON.stringify(frameId)}, ${JSON.stringify(src)})`);
      const shot = (await js(wc, `window.boardTest.snapshot(${JSON.stringify(frameId)})`)).snapshot
        .image.data;
      save(outDir, `board11-mermaid-${type}-snapshot.png`, Buffer.from(shot, 'base64'));
      const seen = await B(`analyse(${JSON.stringify(shot)})`);
      delete drawn.svg;
      M.mermaid[type] = { ...drawn, ink: seen.whole };
    }
    check(
      'mermaid: flowchart, sequence, gantt, er, state and pie are drawn, locked, in the snapshot',
      Object.values(M.mermaid).every((d) => d.id && d.locked && d.ink > 0.005),
      M.mermaid,
    );
    check(
      'mermaid: the pictures have no scripts, links or HTML, the page is left clean',
      Object.values(M.mermaid).every((d) => !d.unsafe && d.clean),
      M.mermaid,
    );
    const scriptsAfter = await B('scripts()');
    M.mermaidScripts = {
      before: scriptsBefore.length,
      added: scriptsAfter.filter((s) => !scriptsBefore.includes(s)),
    };
    check(
      'mermaid: its code is loaded with the first diagram, not before',
      M.mermaidScripts.added.some((s) => s.startsWith('render-')) &&
        M.mermaidScripts.added.some((s) => /flowDiagram/.test(s)) &&
        !scriptsBefore.some((s) => /^render-|Diagram-/.test(s)),
      M.mermaidScripts,
    );
    const hostileFrame = await B("addTutorFrame('Mermaid: недовірений текст')");
    const reject = async (src) => {
      const r = await B(`mermaid(${JSON.stringify(hostileFrame)}, ${JSON.stringify(src)})`);
      delete r.svg;
      return r;
    };
    M.mermaidRejected = {};
    for (const [name, reason, src] of [
      ['not a diagram', 'type', 'Просто текст'],
      ['syntax', 'syntax', 'flowchart TD\n  A[Попит --> B'],
      ['syntax in sequence', 'syntax', 'sequenceDiagram\n  A->>'],
      ['bad date', 'syntax', 'gantt\n  dateFormat YYYY-MM-DD\n  Крок :a, позавчора, 3d'],
      ['no date', 'relative_date', 'gantt\n  dateFormat YYYY-MM-DD\n  Крок :3d'],
      ['no such task', 'relative_date', 'gantt\n  dateFormat YYYY-MM-DD\n  Крок :a, after z, 3d'],
      ['type', 'type', 'mindmap\n  root((Ринок))\n    Попит'],
      ['script', 'external', 'flowchart TD\n  A["<script>alert(1)</script>"]'],
      ['image', 'external', 'flowchart TD\n  A["<img src=x onerror=alert(1)>"]'],
      ['link', 'external', 'flowchart TD\n  A\n  click A "https://example.com"'],
      ['no year', 'relative_date', 'gantt\n  dateFormat MM-DD\n  Крок :a, 03-02, 3d'],
      ['quoted key', 'external', 'flowchart TD\n  A@{ "img": "/pwn.png", "label": "x" }'],
      [
        'brace in text',
        'external',
        'flowchart TD\n  A@{ label: "}", img: "//evil.example/x.png" }',
      ],
      [
        'actor link',
        'external',
        'sequenceDiagram\n  participant A\n  link A: Dash @ /d\n  A->>A: x',
      ],
      ['callback', 'external', 'flowchart TD\n  A\n  click A call alert()'],
      ['formula', 'unsafe', 'flowchart TD\n  A["$$x^2$$"]'],
      [
        'wide',
        'too_large',
        `flowchart LR\n  ${Array.from({ length: 30 }, (_, i) => `A${i}[Довга назва блока]`).join(' --> ')}`,
      ],
      [
        'edges',
        'too_large',
        `flowchart TD\n${Array.from({ length: 130 }, (_, i) => `  A${i % 9} --> B${i % 7}`).join('\n')}`,
      ],
    ]) {
      M.mermaidRejected[name] = { expected: reason, ...(await reject(src)) };
    }
    check(
      'mermaid: bad and hostile texts are typed errors; board and page stay as they were',
      Object.values(M.mermaidRejected).every(
        (r) => r.id === null && r.reason === r.expected && r.unchanged && r.clean && r.message,
      ),
      M.mermaidRejected,
    );
    // Settings inside the text: the picture is the same as without them.
    const plainText = 'flowchart TD\n  A["Попит <b>росте</b>"] --> B[Ціна]';
    const hostileSettings =
      '%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}, "theme": "dark", "themeCSS": "*{fill:red}"}}%%';
    const pictures = [];
    for (const src of [
      plainText,
      `${hostileSettings}\n${plainText}`,
      `---\nconfig:\n  securityLevel: loose\n  htmlLabels: true\n  theme: dark\n---\n${plainText}`,
    ]) {
      const r = await B(`mermaid(${JSON.stringify(hostileFrame)}, ${JSON.stringify(src)})`);
      pictures.push({ ...r, svg: r.svg.replace(/mermaid-\w+-\w+/g, 'ID') });
    }
    M.mermaidSettings = pictures.map(({ svg, ...r }) => ({ ...r, chars: svg.length }));
    check(
      'mermaid: init blocks and frontmatter change nothing',
      pictures.every((p) => p.id && !p.unsafe && p.clean && p.svg === pictures[0].svg),
      M.mermaidSettings,
    );
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await B('setZoom(1)');
      for (const type of ['flowchart', 'gantt']) {
        await B(`focus(${JSON.stringify(mermaidFrames[type])})`);
        await B('wholePixelScroll()');
        await wait(500);
        save(outDir, `board11-mermaid-${type}-${theme}.png`, (await wc.capturePage()).toPNG());
      }
    }
    nativeTheme.themeSource = 'system';
    const mermaidShots = async () => {
      const shots = {};
      for (const [type, frameId] of Object.entries(mermaidFrames)) {
        const s = await js(wc, `window.boardTest.snapshot(${JSON.stringify(frameId)})`);
        shots[type] = s.snapshot.image.data;
      }
      return shots;
    };
    const mermaidBefore = await mermaidShots();

    // 11q. Saving (BOARD-12): save → restart (a real page load) → the same board.
    await B(`addCurveTo(${JSON.stringify(lesson.frameId)}, 'demand', { from: 0, to: 20 })`);
    await B('addStudentVariety()');
    // The curve has moved the answer frame: draw the answer where it is now.
    const strokeInAnswer = async (yFrac) => {
      await B(`focus(${JSON.stringify(lesson.answerId)})`);
      await B("setTool('freedraw')");
      await frames(wc, 8);
      const r = await B(`rect(${JSON.stringify(lesson.answerId)})`);
      return drawNewStroke(() =>
        penStroke(
          wc,
          wave({ x: r.x + r.w * 0.1, y: r.y, w: r.w * 0.8, h: r.h }, 30, yFrac, 0.05),
          (i) => 0.2 + i / 60,
        ),
      );
    };
    const answerInk = await strokeInAnswer(0.15);
    await B(
      `showVerdict(${JSON.stringify({
        taskId: 'mt-freehand',
        frameId: lesson.answerId,
        status: 'wrong',
        summary: 'Перевір напрямок зсуву.',
        comments: [],
        checkedBy: 'model',
      })})`,
    );
    await wait(1500);
    const png = async (id) =>
      (await js(wc, `window.boardTest.snapshot(${JSON.stringify(id)})`)).snapshot.image.data;
    const collect = async () => ({
      layers: await B('layers()'),
      frame: await png(lesson.frameId),
      answer: await png(lesson.answerId),
      scroll: await B('scroll()'),
      verdict: await B(`verdictUi(${JSON.stringify(lesson.answerId)})`),
    });
    const shootBoard = async (name) => {
      await frames(wc, 10);
      save(outDir, `${name}.png`, (await wc.capturePage()).toPNG());
    };
    const beforeRestart = await collect();
    await shootBoard('board12-before');
    const saved = await B('saveForRestart()');
    const unsavedAfterSave = await B('unsaved()');
    save(outDir, 'board12-save.json', saved.json);
    const cspBeforeRestart = await B('cspViolations()');
    const loaded = new Promise((r) => wc.once('did-finish-load', r));
    await win.loadFile(join(distDir, 'index.html'), { query: { restore: '1' } });
    await loaded;
    await waitFor(wc, 'Boolean(window.boardTest && window.boardTest.ready())');
    const info = await B('restoreInfo()');
    const unsavedAfterRestore = await B('unsaved()');
    await frames(wc, 10);
    const afterRestart = await collect();
    await shootBoard('board12-after');
    const mermaidAfter = await mermaidShots();
    M.mermaidRestored = Object.fromEntries(
      Object.keys(mermaidBefore).map((t) => [t, mermaidBefore[t] === mermaidAfter[t]]),
    );
    check(
      'mermaid: every picture is byte-identical after a restart',
      Object.values(M.mermaidRestored).every(Boolean),
      M.mermaidRestored,
    );
    const same = (key) => JSON.stringify(beforeRestart[key]) === JSON.stringify(afterRestart[key]);
    M.board12 = {
      info,
      bytes: Buffer.byteLength(saved.json),
      skipped: saved.skipped,
      elements: beforeRestart.layers.length,
      firstDifference: beforeRestart.layers
        .map((e, i) => [e, afterRestart.layers[i]])
        .find(([a, b]) => a !== b),
    };
    check(
      'save: restore from onReady waits for Excalidraw and gives both layers back in the same order',
      info.startedWhileLoading &&
        saved.skipped.length === 0 &&
        beforeRestart.layers.length > 10 &&
        same('layers'),
      M.board12,
    );
    save(outDir, 'board12-answer-before.png', Buffer.from(beforeRestart.answer, 'base64'));
    save(outDir, 'board12-answer-after.png', Buffer.from(afterRestart.answer, 'base64'));
    check(
      'save: PNG of the tutor frame and of the answer frame are byte-identical after a restart',
      answerInk.frameId === lesson.answerId && same('frame') && same('answer'),
      { frame: beforeRestart.frame.length, answer: beforeRestart.answer.length },
    );
    check(
      'save: view and verdict are back, curves do not play again, nothing is unsaved',
      same('scroll') &&
        same('verdict') &&
        beforeRestart.verdict !== null &&
        info.shiftCalls === 0 &&
        !unsavedAfterSave &&
        !unsavedAfterRestore,
      { scroll: afterRestart.scroll, info, unsavedAfterSave, unsavedAfterRestore },
    );
    for (let i = 0; i < 3; i++) await undo(wc);
    const afterUndo = await B('layers()');
    check(
      'save: undo right after a restore changes nothing',
      JSON.stringify(afterUndo) === JSON.stringify(beforeRestart.layers),
      { elements: afterUndo.length },
    );
    const themes = {};
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(500);
      themes[theme] = {
        seen: (await B('env()')).themeClass,
        samePng: (await png(lesson.answerId)) === beforeRestart.answer,
      };
      await shootBoard(`board12-after-${theme}`);
    }
    nativeTheme.themeSource = 'system';
    check(
      'save: themes work on a restored board and do not change the answer PNG',
      themes.light.seen === 'light' &&
        themes.dark.seen === 'dark' &&
        themes.light.samePng &&
        themes.dark.samePng,
      themes,
    );
    const newInk = await strokeInAnswer(0.35);
    const staleNow = (await B(`verdictUi(${JSON.stringify(lesson.answerId)})`)).stale;
    const unsavedAfterStroke = await B('unsaved()');
    await undo(wc);
    const undone = await B('layers()');
    const nextId = await B(`addTextToFrame(${JSON.stringify(lesson.frameId)}, 'Далі')`);
    const oldIds = JSON.parse(saved.json).tutor.elements.map((e) => e.id);
    check(
      'save: the lesson goes on — a pen stroke with pressure, undo of only that stroke, new tutor ids',
      !newInk.simulatePressure &&
        newInk.pressures.distinct >= 5 &&
        staleNow &&
        unsavedAfterStroke &&
        JSON.stringify(undone) === JSON.stringify(beforeRestart.layers) &&
        !oldIds.includes(nextId),
      { stroke: newInk, staleNow, unsavedAfterStroke, nextId },
    );
    const json = await B('saveJson()');
    const refusals = {
      truncated: await B(`restoreError(${JSON.stringify(json.slice(0, -40))})`),
      newer: await B(
        `restoreError(${JSON.stringify(JSON.stringify({ ...JSON.parse(json), version: 99 }))})`,
      ),
    };
    check(
      'save: a damaged or newer file is a typed error and leaves the board alone',
      refusals.truncated === 'corrupt' &&
        refusals.newer === 'unsupported_version' &&
        (await B('saveJson()')) === json,
      refusals,
    );
    M.boardLife = await B('boardLife()');
    const good = { unsaved: false, save: 'same' };
    const refused = { unsaved: false, save: 'not_ready' };
    check(
      'save: a board that is starting, hidden or unmounted refuses to save; shown again it is whole',
      JSON.stringify(M.boardLife) ===
        JSON.stringify({
          starting: refused,
          restored: good,
          drawn: good,
          hidden: refused,
          shown: good,
          unmounted: refused,
        }),
      M.boardLife,
    );
    M.bigLesson = await B('bigLesson(12, 2000, 100)');
    check(
      'save: a long lesson (12 steps, 2000 strokes) comes back identical',
      M.bigLesson.identical,
      M.bigLesson,
    );

    // 11r. The tool the student picked stays (BOARD-20).
    const line = (a, b, n = 12) =>
      Array.from({ length: n + 1 }, (_, i) => ({
        x: Math.round(a.x + ((b.x - a.x) * i) / n),
        y: Math.round(a.y + ((b.y - a.y) * i) / n),
      }));
    const drags = {
      mouse: (pts) => mouseDrag(wc, pts),
      pen: (pts) => penStroke(wc, pts, () => 0.5),
    };
    const pickers = {
      toolbar: async (tool) => click(wc, await B(`toolButton('${tool}')`)),
      keys: async (tool) => {
        const digit = { selection: '1', arrow: '5', freedraw: '7', eraser: '0' }[tool];
        await key(wc, digit, `Digit${digit}`, digit.charCodeAt(0));
      },
    };
    /** Two arrows, move the first one twice, erase the second one, write again. */
    const toolRound = async (drag, pick) => {
      const tools = [];
      const step = async (want, run) => {
        await run?.();
        await wait(120);
        tools.push(`${want}:${await B('tool()')}`);
      };
      const known = new Set((await B('arrows()')).map((a) => a.id));
      const mine = async () => (await B('arrows()')).filter((a) => !known.has(a.id));
      const area = await bareCanvas(320, 150);
      const at = (x, y) => ({ x: area.x + x, y: area.y + y });
      await step('arrow', () => pick('arrow'));
      await step('arrow', () => drag(line(at(10, 20), at(110, 60))));
      await step('arrow', () => drag(line(at(200, 20), at(300, 60))));
      const drawn = await mine();
      await step('selection', () => pick('selection'));
      for (let i = 0; i < 2 && drawn.length === 2; i++) {
        const { middle } = (await mine()).find((a) => a.id === drawn[0].id);
        await step('selection', () => drag(line(middle, { x: middle.x + 10, y: middle.y + 30 })));
      }
      const moved = (await mine()).find((a) => a.id === drawn[0]?.id);
      await step('eraser', () => pick('eraser'));
      if (drawn[1]) {
        const { middle } = drawn[1];
        await step('eraser', () =>
          drag(line({ x: middle.x, y: middle.y - 25 }, { x: middle.x, y: middle.y + 25 })),
        );
      }
      const left = (await mine()).map((a) => a.id);
      await step('freedraw', () => pick('freedraw'));
      const strokes = (await B('strokes()')).length;
      await step('freedraw', () => drag(line(at(20, 135), at(200, 140))));
      return {
        kept: tools.every((t) => t.split(':')[0] === t.split(':')[1]),
        tools,
        arrows: drawn.length,
        movedStraight:
          moved?.points === 2 &&
          Math.abs(moved.y - drawn[0].y) > 40 &&
          JSON.stringify(moved.size) === JSON.stringify(drawn[0].size),
        erasedOnlyThatOne: left.length === 1 && left[0] === drawn[0]?.id,
        wrote: (await B('strokes()')).length === strokes + 1,
      };
    };
    const roundOk = (r) =>
      r.kept && r.arrows === 2 && r.movedStraight && r.erasedOnlyThatOne && r.wrote;
    M.tools = {};
    // Away from the tutor's frames: a frame cuts off an arrow that starts inside it.
    await B('emptyView()');
    await frames(wc, 4);
    M.tools.mouse = await toolRound(drags.mouse, pickers.toolbar);
    M.tools.pen = await toolRound(drags.pen, pickers.toolbar);
    M.tools.keys = await toolRound(drags.mouse, pickers.keys);
    // The tutor goes on writing meanwhile: text, a moving curve, a check. (A new frame scrolls the
    // view under the scripted pointer, so there is only one, at the start.)
    let turn = true;
    const turnFrame = JSON.stringify(await B("addTutorFrame('Хід тютора')"));
    await wait(800);
    const tutorTurn = (async () => {
      await B(`addCurveTo(${turnFrame}, 'demand', { from: 0, to: 20 })`);
      for (let i = 0; turn; i++) {
        await wait(200);
        await B(`addTextToFrame(${turnFrame}, 'Q = a - bP')`);
        await B(`setPending(${i % 2 === 0})`);
      }
      await B('setPending(false)');
    })();
    try {
      M.tools.duringTurn = await toolRound(drags.mouse, pickers.toolbar);
    } finally {
      turn = false;
      await tutorTurn;
    }
    // After «Перевір»: an answer is written, submitted and gets a verdict.
    const checked = await B(`addAnswerDemoFrame('freehand')`);
    const checkedId = JSON.stringify(checked.answerId);
    await B(`focus(${checkedId})`);
    await frames(wc, 5);
    await click(
      wc,
      await B(
        `center('[data-answer-frame-id="${checked.answerId}"] .tutor-answer-confidence input[value="confident"]')`,
      ),
    );
    await pickers.toolbar('freedraw');
    const checkedRect = await B(`rect(${checkedId})`);
    await drawNewStroke(() => penStroke(wc, horizontalLine(checkedRect, 14, 0.25), () => 0.6));
    await frames(wc, 3);
    M.toolsSubmitted = await B(`submitCheck(${checkedId})`);
    await B(
      `showVerdict(${JSON.stringify({
        taskId: 'mt-freehand',
        frameId: checked.answerId,
        status: 'partial',
        summary: 'Майже.',
        comments: [],
        checkedBy: 'model',
      })})`,
    );
    await wait(800);
    M.toolsVerdict = await B(`verdictUi(${checkedId})`);
    M.tools.afterCheck = await toolRound(drags.mouse, pickers.toolbar);
    check(
      'tools: the round after «Перевір» ran with a submitted answer and a verdict shown',
      M.toolsSubmitted === true && M.toolsVerdict?.status === 'partial',
      { submitted: M.toolsSubmitted, verdict: M.toolsVerdict },
    );
    await js(wc, "window.dispatchEvent(new Event('blur')); document.activeElement?.blur()");
    await js(wc, "window.dispatchEvent(new Event('focus'))");
    M.tools.afterFocus = await toolRound(drags.pen, pickers.toolbar);
    for (const [name, r] of Object.entries(M.tools))
      check(
        `tools (${name}): two arrows, moved without bending, eraser, pen — none resets`,
        roundOk(r),
        r,
      );

    // A key that got stuck, e.g. on a tablet whose preset changed while it was held.
    const seven = { key: '7', code: 'Digit7', windowsVirtualKeyCode: 55 };
    const sendKey = (type, extra = {}) =>
      wc.debugger.sendCommand('Input.dispatchKeyEvent', { type, ...seven, ...extra });
    await sendKey('rawKeyDown');
    const stuck = [];
    for (const tool of ['arrow', 'eraser', 'selection']) {
      await pickers.toolbar(tool);
      for (let i = 0; i < 5; i++) await sendKey('rawKeyDown', { autoRepeat: true });
      await frames(wc, 3);
      stuck.push(`${tool}:${await B('tool()')}`);
    }
    await sendKey('keyUp');
    M.stuckKey = stuck;
    check(
      'tools: a repeating "7" does not throw the student back to the pen',
      stuck.every((t) => t.split(':')[0] === t.split(':')[1]),
      stuck,
    );
    M.eraserButton = {};
    for (const tool of ['arrow', 'freedraw', 'eraser']) {
      await pickers.toolbar(tool);
      const a = await bareCanvas(100, 40);
      M.eraserButton[tool] = await B(
        `eraserButton(${JSON.stringify(a)}, ${JSON.stringify({ x: a.x + 90, y: a.y + 30 })})`,
      );
    }
    check(
      'tools: the eraser button of the pen gives the previous tool back',
      Object.entries(M.eraserButton).every(([t, r]) => r.during === 'eraser' && r.after === t),
      M.eraserButton,
    );

    // BOARD-27: `Escape` on the eraser, also when Excalidraw noted another tool earlier.
    const pressEscape = async () => {
      await key(wc, 'Escape', 'Escape', 27);
      await frames(wc, 3);
      return B('tool()');
    };
    await pickers.toolbar('freedraw');
    await pickers.keys('eraser');
    await frames(wc, 3);
    await pickers.toolbar('arrow');
    await frames(wc, 3);
    await pickers.toolbar('eraser');
    await frames(wc, 3);
    M.eraserEscape = { arrow: await pressEscape() };
    await pickers.toolbar('selection');
    await frames(wc, 3);
    await pickers.keys('eraser');
    await frames(wc, 3);
    M.eraserEscape.selection = await pressEscape();
    check(
      'tools: Escape on the eraser gives back the tool used last',
      Object.entries(M.eraserEscape).every(([want, got]) => want === got),
      M.eraserEscape,
    );

    // BOARD-27: a bound arrow, dragged by its middle, stays bound at both ends.
    const boundArea = await bareCanvas(320, 150);
    const inArea = (x, y) => ({ x: boundArea.x + x, y: boundArea.y + y });
    const beforeBound = new Set((await B('arrows()')).map((a) => a.id));
    await B("setTool('rectangle')");
    await mouseDrag(wc, line(inArea(10, 20), inArea(70, 80)));
    await B("setTool('rectangle')");
    await mouseDrag(wc, line(inArea(240, 20), inArea(300, 80)));
    await pickers.toolbar('arrow');
    await mouseDrag(wc, line(inArea(74, 50), inArea(236, 50)));
    const boundArrow = async () => (await B('arrows()')).find((a) => !beforeBound.has(a.id));
    await pickers.toolbar('selection');
    await frames(wc, 3);
    // First while it is not selected, then, after an undo, while it is.
    M.boundArrow = { first: await boundArrow() };
    const dragMiddle = async (arrow) => {
      if (!arrow) return null;
      const { middle } = arrow;
      await mouseDrag(wc, line(middle, { x: middle.x, y: middle.y + 40 }));
      await frames(wc, 3);
      return boundArrow();
    };
    M.boundArrow.dragged = await dragMiddle(M.boundArrow.first);
    await key(wc, 'z', 'KeyZ', 90, 2);
    await frames(wc, 3);
    M.boundArrow.undone = await boundArrow();
    if (M.boundArrow.undone) await click(wc, M.boundArrow.undone.middle);
    await frames(wc, 3);
    M.boundArrow.draggedSelected = await dragMiddle(await boundArrow());
    const boundRuns = [M.boundArrow.dragged, M.boundArrow.undone, M.boundArrow.draggedSelected];
    check(
      'tools: an arrow between two shapes stays bound when dragged by its middle',
      M.boundArrow.first?.bound.every(Boolean) === true &&
        boundRuns.every(
          (a) => JSON.stringify(a?.bound) === JSON.stringify(M.boundArrow.first.bound),
        ) &&
        boundRuns.map((a) => a.points).join() === '3,2,3',
      M.boundArrow,
    );

    // Stroke widths: Excalidraw's own buttons, with the widths of the board.
    const pickWidth = async (name) => {
      const p = await B(`center('label:has([data-testid="strokeWidth-${name}"])')`);
      if (!p) throw new Error(`no width button ${name}`);
      await click(wc, p);
      return B('strokeWidth()');
    };
    const checkedWidth = async () =>
      (await B('widthButtons()')).filter((w) => w.checked).map((w) => w.name);
    const oldInk = await B('widthSheet([[4, 2, 1]])');
    const oldWidths = () => B(`inkWidths(${JSON.stringify(oldInk)})`);
    const oldBefore = await oldWidths();
    await pickers.toolbar('freedraw');
    await frames(wc, 4);
    const widths = { initial: [await B('strokeWidth()'), await checkedWidth()] };
    for (const name of ['thin', 'extraBold']) widths[name] = await pickWidth(name);
    await pickers.toolbar('arrow');
    await frames(wc, 4);
    widths.arrow = [await B('strokeWidth()'), await checkedWidth()];
    widths.arrowThin = await pickWidth('thin');
    await pickers.toolbar('freedraw');
    await frames(wc, 4);
    widths.penAgain = [await B('strokeWidth()'), await checkedWidth()];
    M.widths = widths;
    check(
      'widths: pen 0.25 | 0.5 | 1, shapes twice that, the chosen level survives a change of tool',
      JSON.stringify(widths) ===
        JSON.stringify({
          initial: [0.5, ['bold']],
          thin: 0.25,
          extraBold: 1,
          arrow: [2, ['extraBold']],
          arrowThin: 0.5,
          penAgain: [0.25, ['thin']],
        }),
      widths,
    );
    const oldAfter = await oldWidths();
    check(
      'widths: strokes drawn before keep the width they were drawn with',
      JSON.stringify(oldAfter) === JSON.stringify(oldBefore) &&
        JSON.stringify([...new Set(oldAfter)]) === '[4,2,1]',
      oldAfter,
    );
    check('no tool hint over the board', !(await B('hintVisible()')), {});
    await pickWidth('bold');
    const sheet = await B('widthSheet([[4, 2, 1], [1, 0.5, 0.25]])');
    save(
      outDir,
      'board20-widths-snapshot.png',
      Buffer.from(
        (await js(wc, `window.boardTest.snapshot(${JSON.stringify(sheet)})`)).snapshot.image.data,
        'base64',
      ),
    );
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await B('setZoom(1)');
      await B(`focus(${JSON.stringify(sheet)})`);
      await wait(500);
      save(outDir, `board20-widths-${theme}.png`, (await wc.capturePage()).toPNG());
    }
    nativeTheme.themeSource = 'system';

    // 12. Offline: zero network, Xiaolai neither shipped nor requested.
    const shipped = existsSync(join(distDir, 'fonts')) ? readdirSync(join(distDir, 'fonts')) : [];
    M.fonts = { shipped, requested: [...new Set(localFonts)] };
    check(
      'Xiaolai (CJK) is not shipped and not requested',
      shipped.length > 0 &&
        !shipped.includes('Xiaolai') &&
        !localFonts.some((f) => f.startsWith('Xiaolai')),
      M.fonts,
    );
    M.consoleErrors = consoleErrors;
    check('no network requests (fully offline)', network.length === 0, network);
    // A CSP-blocked load never reaches onBeforeRequest: count attempts on the page and in the
    // console as well (Excalidraw's esm.sh font fallback is stripped by @tutor/board/vite).
    const csp = [...cspBeforeRestart, ...(await B('cspViolations()'))];
    const cspConsole = consoleErrors.filter((m) => /Content Security Policy|esm\.sh/.test(m));
    M.remoteAttempts = { cspViolations: csp, cspConsoleErrors: cspConsole };
    check(
      'no remote load attempts: 0 CSP violations, 0 esm.sh/CSP console errors',
      csp.length === 0 && cspConsole.length === 0,
      M.remoteAttempts,
    );
    wc.debugger.detach();
    report.ok = report.checks.every((c) => c.pass);
  } catch (err) {
    check('self-test completed', false, String(err && err.stack ? err.stack : err));
  }
  const file = save(outDir, 'selftest.json', report);
  log('report:', file);
  log(
    report.ok ? 'SELF-TEST OK' : 'SELF-TEST FAILED',
    `${report.checks.filter((c) => c.pass).length}/${report.checks.length}`,
  );
  app.exit(report.ok ? 0 : 1);
}

void app.whenReady().then(() => {
  if (!existsSync(join(distDir, 'index.html'))) {
    console.error(
      'selftest/dist/index.html missing: run `node selftest/run.mjs` (it builds first)',
    );
    app.exit(2);
    return;
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  win.webContents.setFrameRate(60);
  // Any attempt to open a window (external link) is refused and recorded as a failure.
  win.webContents.setWindowOpenHandler(({ url }) => {
    log('FAIL window.open', url);
    return { action: 'deny' };
  });
  setTimeout(() => {
    log('SELF-TEST TIMEOUT');
    log(
      'hint: if the page never got an animation frame, the GPU process may not start in this sandbox; rerun with --in-process-gpu (GPU) or --disable-gpu (software)',
    );
    app.exit(2);
  }, 300000).unref();
  win.webContents.once('did-finish-load', () => void runSelfTest(win));
  void win.loadFile(join(distDir, 'index.html'));
});

app.on('window-all-closed', () => app.quit());
