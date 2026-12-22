// Electron main of the evidence run: loads the built renderer in a hidden window, optionally
// collapses the chat with the real hotkey, and saves a PNG. Nothing is shown on the desktop.
const { app, BrowserWindow } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const html = process.env.TUTOR_EVIDENCE_HTML;
const out = process.env.TUTOR_EVIDENCE_OUT;
const collapse = process.env.TUTOR_EVIDENCE_COLLAPSE === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      preload: join(__dirname, 'evidence-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      offscreen: true, // software-rendered frames: capturePage works with no display
    },
  });
  const errors = [];
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message);
  });
  win.setContentSize(1440, 900);
  await win.loadFile(html);
  await sleep(2500);
  if (collapse) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '\\', modifiers: ['control'] });
    await sleep(800);
  }
  const state = await win.webContents.executeJavaScript(
    `({theme: document.documentElement.dataset.theme,
       chatOpen: document.querySelector('[data-testid=chat-area]')?.dataset.open,
       board: document.querySelector('[data-testid=board-area]')?.getBoundingClientRect().width,
       chat: document.querySelector('[data-testid=chat-area]')?.getBoundingClientRect().width,
       win: innerWidth})`,
  );
  const image = await win.webContents.capturePage();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, image.toPNG());
  console.log('EVIDENCE', JSON.stringify({ out, state, errors }));
  app.quit();
});
