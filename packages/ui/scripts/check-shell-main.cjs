// Electron main of the layout check: measures the built renderer in a hidden window at the
// smallest supported size (jsdom has no layout), the bundled font and the pixel art on the real
// pixels. Prints what is broken; nothing is shown.
const { app, BrowserWindow } = require('electron');
const { join } = require('node:path');

const html = process.env.TUTOR_EVIDENCE_HTML;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIDTH = 1100;
const HEIGHT = 700;
/** Course titles of about 30 and about 90 characters. */
const TITLES = [
  'Мікроекономіка для початківців',
  'Мікроекономіка та теорія галузевих ринків: поглиблений курс для другого року навчання',
];

/** Runs in the page: what is wrong with the header of the lesson screen. */
function measureHeader(title) {
  const problems = [];
  const header = document.querySelector('header');
  const nav = header.querySelector('nav');
  const shown = (el) => el.getBoundingClientRect().width > 0;
  const parts = [...header.querySelectorAll('nav > *, select, label, button:not(nav button)')]
    .filter(shown)
    .map((el) => ({ el, name: el.textContent.slice(0, 20), box: el.getBoundingClientRect() }));
  for (const [i, a] of parts.entries()) {
    if (a.box.right > header.getBoundingClientRect().right + 1) {
      problems.push(`«${a.name}» leaves the header`);
    }
    for (const b of parts.slice(i + 1)) {
      const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (x > 1 && y > 1) problems.push(`«${a.name}» overlaps «${b.name}»`);
    }
  }
  const back = nav.querySelector('button');
  const box = back.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (!back.contains(hit)) problems.push('a click on the way back does not reach it');
  if (box.width < 80) problems.push(`the way back is ${box.width}px wide`);
  const current = nav.querySelector('[aria-current]');
  if (current.scrollWidth > current.clientWidth + 1) problems.push('«Урок» is cut');
  if (back.textContent !== title) problems.push('the full title is not in the way back');
  if (back.title !== title) problems.push('the way back has no tooltip with the title');
  if (header.querySelector('select').title !== title) problems.push('the select has no tooltip');
  return problems;
}

/** Runs in the page: WCAG contrast of the text of a button against its background. */
function contrast(name) {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name);
  const canvas = document.createElement('canvas').getContext('2d');
  const luminance = (color) => {
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const style = getComputedStyle(button);
  const [hi, lo] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** Runs in the page: the font of the app is the bundled file and it is what the text uses. */
async function measureFont() {
  await document.fonts.ready;
  const face = [...document.fonts].find((f) => f.family.includes('Tutor Manrope'));
  if (face?.status !== 'loaded') return [`the bundled font is ${face?.status}`];
  const canvas = document.createElement('canvas').getContext('2d');
  const width = (font) => {
    canvas.font = `500 40px ${font}`;
    return canvas.measureText('Ґанок, їжак, єнот і податок 1234').width;
  };
  const same = width("'Tutor Manrope', monospace") === width('monospace');
  return same ? ['the bundled font is not used for Cyrillic'] : [];
}

/**
 * Runs in the page: every piece of pixel art in view, with its pixels. `only` leaves one of them
 * on the page: text and cards stand on the landscape, and each piece has its own grid.
 */
async function findArt(only) {
  const inView = (box) => box.width > 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight;
  const art = [];
  document.body.style.visibility = only === undefined ? '' : 'hidden';
  for (const el of document.querySelectorAll('.tt-pet, .tt-art')) {
    el.style.visibility = '';
    if (el.closest('[inert]')) continue;
    const box = el.getBoundingClientRect();
    const kind = el.classList.contains('tt-pet')
      ? 'pet'
      : el.closest('.tt-landscape')
        ? 'ground'
        : 'plant';
    // The clouds are the second picture of the landscape, on the same grid.
    if (kind === 'ground' ? el.previousElementSibling : !inView(box)) continue;
    if (art.length === only) {
      el.style.visibility = 'visible';
      for (let up = el.parentElement; up; up = up.parentElement) {
        up.style.borderRadius = '0';
        up.style.maskImage = 'none';
      }
    }
    // A picture is cut by its card or by the window.
    const parent = el.parentElement.getBoundingClientRect();
    const [top, right, bottom, left] =
      kind === 'plant'
        ? [parent.top, parent.right, parent.bottom, parent.left]
        : [0, innerWidth, innerHeight, 0];
    let image = el;
    let [columns, rows] = [el.width, el.height];
    if (kind === 'pet') {
      image = new Image();
      image.src = getComputedStyle(el).backgroundImage.slice(5, -2);
      await image.decode();
      rows = image.naturalHeight;
      columns = Math.round((box.width / box.height) * rows);
    }
    const canvas = document.createElement('canvas');
    canvas.width = columns;
    canvas.height = rows;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = [...context.getImageData(0, 0, columns, rows).data];
    const place = { x: box.x, y: box.y, width: box.width };
    art.push({ kind, ...place, top, right, bottom, left, columns, rows, data });
  }
  return art;
}

/** What is wrong with a piece of pixel art in a capture (BGRA, physical pixels). */
function checkArt(art, bitmap, { width }, scale) {
  const size = (art.width * scale) / art.columns;
  const k = Math.round(size);
  if (Math.abs(size - k) > 0.02) return `${art.kind}: an art pixel is ${size} physical ones`;
  const at = (x, y) => bitmap.readUInt32LE((y * width + x) * 4);
  // Chromium snaps a box to the nearest physical pixel.
  let best = Infinity;
  for (const dx of [0, -1, 1]) {
    for (const dy of [0, -1, 1]) {
      const left = Math.round(art.x * scale) + dx;
      const top = Math.round(art.y * scale) + dy;
      let wrong = 0;
      for (let row = 0; row < art.rows; row++) {
        for (let column = 0; column < art.columns; column++) {
          const x = left + column * k;
          const y = top + row * k;
          // The edge of a card falls between physical pixels and is smoothed.
          if (x < Math.max(0, art.left * scale + 1) || y < Math.max(0, art.top * scale)) continue;
          if (x + k > art.right * scale - 1 || y + k > art.bottom * scale) continue;
          const pixel = (row * art.columns + column) * 4;
          if (art.data[pixel + 3] < 255) continue;
          const first = at(x, y);
          let uniform = true;
          for (let i = 0; i < k * k; i++) {
            if (at(x + (i % k), y + Math.floor(i / k)) !== first) uniform = false;
          }
          const [r, g, b] = art.data.slice(pixel, pixel + 3);
          const near = [b, g, r].every((c, i) => Math.abs(((first >>> (8 * i)) & 255) - c) <= 2);
          if (!near) uniform = false;
          if (!uniform) wrong++;
        }
      }
      best = Math.min(best, wrong);
    }
  }
  return best === 0 ? null : `${art.kind}: ${best} art pixels are blurred or uneven`;
}

async function main() {
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    webPreferences: {
      preload: join(__dirname, 'evidence-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      offscreen: { deviceScaleFactor: Number(process.env.TUTOR_EVIDENCE_SCALE) },
    },
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  const press = async (keyCode) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(500);
  };
  const problems = [];

  for (const title of TITLES) {
    await win.loadFile(html, { hash: encodeURIComponent(title) });
    // A change of the hash alone does not reload the page.
    win.webContents.reload();
    win.setContentSize(WIDTH, HEIGHT);
    await sleep(2500);
    await run(`[...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Відкрити дошку').click()`);
    await sleep(300);
    const found = await run(`(${measureHeader})(${JSON.stringify(title)})`);
    problems.push(...found.map((p) => `[${title.length} chars] ${p}`));
  }

  for (const [from, to] of [
    ['Сховати чат', 'Показати чат'],
    ['Показати чат', 'Сховати чат'],
  ]) {
    await run(`document.querySelector('[aria-label="${from}"]').focus()`);
    await press('Enter');
    const focused = await run(`document.activeElement.getAttribute('aria-label')`);
    if (focused !== to) problems.push(`Enter on «${from}» leaves the focus on ${focused}`);
  }

  for (const theme of ['Світла', 'Темна']) {
    await run(`document.querySelector('[aria-label="Тема"]').click()`);
    await sleep(300);
    await run(`[...document.querySelectorAll('[role=menuitemradio]')]
      .find((b) => b.textContent.endsWith('${theme}')).click()`);
    await sleep(500);
    const ratio = await run(`(${contrast})('Почати урок')`);
    if (ratio < 4.5) problems.push(`«Почати урок» contrast ${ratio.toFixed(2)} (${theme})`);
  }

  problems.push(...(await run(`(${measureFont})()`)));

  const checked = { pet: 0, plant: 0, ground: 0 };
  // The course of the lesson, then the home screen.
  for (let step = 0; step < 2; step++) {
    await run(`document.querySelector('nav button').click()`);
    await sleep(300);
  }
  for (const [width, height] of [
    [WIDTH, HEIGHT],
    [1366, 790],
    [1600, 900],
  ]) {
    win.setContentSize(width, height);
    await sleep(900);
    const scale = await run('devicePixelRatio');
    if (scale !== Number(process.env.TUTOR_EVIDENCE_SCALE)) problems.push(`scale is ${scale}`);
    const pixels = { width: Math.round(width * scale), height: Math.round(height * scale) };
    for (const [index, art] of (await run(`(${findArt})()`)).entries()) {
      checked[art.kind]++;
      await run(`(${findArt})(${index})`);
      await sleep(250);
      const image = await win.webContents.capturePage();
      const bitmap = image.toBitmap({ scaleFactor: image.getScaleFactors()[0] });
      if (bitmap.length !== pixels.width * pixels.height * 4) {
        problems.push(`the capture is ${bitmap.length / 4} pixels at scale ${scale}`);
        break;
      }
      const problem = checkArt(art, bitmap, pixels, scale);
      if (problem) problems.push(`[${width}x${height} at ${scale}] ${problem}`);
    }
    await run(`(${findArt})()`);
  }
  for (const [kind, count] of Object.entries(checked)) {
    if (count === 0) problems.push(`no ${kind} was checked`);
  }
  console.log('ART', JSON.stringify(checked));

  console.log('CHECK', JSON.stringify(problems));
  app.quit();
}

app
  .whenReady()
  .then(main)
  .catch((error) => {
    // Without this a failed step would leave the hidden window open.
    console.error(error);
    app.exit(1);
  });
