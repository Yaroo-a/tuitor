// Electron main of the evidence run: loads the built renderer in a hidden window, moves through
// the shell with real clicks and saves PNGs. Nothing is shown on the desktop.
const { app, BrowserWindow } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const html = process.env.TUTOR_EVIDENCE_HTML;
const out = process.env.TUTOR_EVIDENCE_OUT;
const all = process.env.TUTOR_EVIDENCE_ALL === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const THEMES = { light: 'Світла', dark: 'Темна' };
const SIZES = [
  [1100, 700],
  [1280, 800],
  [1600, 900],
];

async function main() {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      preload: join(__dirname, 'evidence-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      offscreen: { deviceScaleFactor: Number(process.env.TUTOR_EVIDENCE_SCALE) }, // software-rendered frames: capturePage works with no display
    },
  });
  const errors = [];
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message);
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  /** Clicks the first button or menu item with this name that can be clicked. */
  const click = async (name) => {
    await run(`[...document.querySelectorAll('button')]
      .find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() ===
        ${JSON.stringify(name)} && !b.closest('[inert]')).click()`);
    await sleep(400);
  };
  const size = async (width, height) => {
    win.setContentSize(width, height);
    await sleep(700);
  };
  const saved = [];
  const shot = async (name) => {
    const image = await win.webContents.capturePage();
    writeFileSync(join(out, `${name}.png`), image.toPNG());
    saved.push(name);
  };
  const theme = async (name) => {
    await click('Тема');
    await click(THEMES[name]);
  };

  mkdirSync(out, { recursive: true });
  await win.loadFile(html);
  await sleep(2500);

  if (!all) {
    await size(1440, 900);
    await click('Відкрити дошку');
    for (const name of Object.keys(THEMES)) {
      await theme(name);
      await shot(name);
    }
    await click('Сховати чат');
    await shot('dark-chat-collapsed');
  } else {
    for (const name of Object.keys(THEMES)) {
      await theme(name);
      for (const [width, height] of SIZES) {
        await size(width, height);
        const tag = `${name}-${width}x${height}`;
        await shot(`${tag}-2-home`);
        await click('Перший курс');
        await shot(`${tag}-3-course`);
        await click('Я');
        await shot(`${tag}-4-menu`);
        await click('Налаштування');
        await shot(`${tag}-5-settings`);
        await click('Головна');
        await click('Відкрити дошку');
        await shot(`${tag}-1-lesson`);
        await click('Перший курс');
        await click('Мої курси');
      }
    }
    await size(1100, 700);
    await click('Почати урок');
    await run(`document.querySelector('textarea[aria-label="Повідомлення"]').focus()`);
    await win.webContents.insertText('А попит теж зсувається?');
    await click('Надіслати');
    await sleep(500);
    for (const name of Object.keys(THEMES)) {
      await theme(name);
      await shot(`${name}-1100x700-9-chat`);
    }
    await click('Тема');
    await shot('dark-1100x700-6-theme-menu');
    await click('Тема');
    await click('Сховати чат');
    await shot('dark-1100x700-7-chat-collapsed');
    await click('Показати чат');
    // A narrow window: the conversation opens over the board.
    await size(640, 560);
    await shot('dark-640x560-8-narrow');
    await click('Показати чат');
    await shot('dark-640x560-8-narrow-chat');
    await win.loadFile(html, { hash: 'no-courses' });
    win.webContents.reload();
    await sleep(2500);
    for (const [name, width, height] of [
      ['light', 1600, 900],
      ['dark', 1100, 700],
    ]) {
      await size(width, height);
      await theme(name);
      await shot(`${name}-${width}x${height}-10-no-courses`);
    }
  }
  console.log('EVIDENCE', JSON.stringify({ out, saved, errors }));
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
