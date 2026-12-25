// Electron main of the layout check: measures the built renderer in a hidden window at the
// smallest supported size (jsdom has no layout). Prints what is broken; nothing is shown.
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
  const parts = [...header.querySelectorAll('nav li, select, label, button:not(nav button)')]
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
  const home = nav.querySelector('button');
  const box = home.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (!home.contains(hit)) problems.push('a click on «Tutor AI» does not reach it');
  const crumbs = [...nav.querySelectorAll('button, [aria-current]')];
  const course = crumbs[1];
  const current = nav.querySelector('[aria-current]');
  if (course.getBoundingClientRect().width < 80) {
    problems.push(`course crumb is ${course.getBoundingClientRect().width}px wide`);
  }
  if (current.scrollWidth > current.clientWidth + 1 || !current.clientWidth) {
    const li = current.closest('li').getBoundingClientRect().width;
    if (li < current.scrollWidth) problems.push(`«Урок» is cut to ${li}px`);
  }
  if (course.textContent !== title) problems.push('the full title is not in the crumb text');
  if (course.title !== title) problems.push('the course crumb has no tooltip with the title');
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

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    webPreferences: {
      preload: join(__dirname, 'evidence-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      offscreen: true,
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

  console.log('CHECK', JSON.stringify(problems));
  app.quit();
});
