// Electron main process (SHELL-01): one window, sandboxed renderer without Node, offline
// security policy, Chromium switches from config (ADR 0001), typed IPC over the contract
// registry (ADR 0010). Config loader/event bus — SHELL-02; service host — SHELL-03.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { createSkeletonHandlers } from './handlers.js';
import { registerIpcHandlers } from './ipc.js';
import { chromiumSwitches } from './platform-switches.js';
import { devServerOrigin } from './security.js';
import { isSmokeMode, runSmoke, watchContents } from './smoke.js';
import { loadStartupConfig } from './startup-config.js';
import {
  applySessionSecurity,
  createMainWindow,
  hardenWebContents,
  isTrustedIpcSender,
  type ShellPaths,
} from './window.js';

const smoke = isSmokeMode();
// The smoke test never touches the person's real profile or config: the runner passes a
// temporary directory (and deletes it afterwards).
if (smoke) {
  app.setPath(
    'userData',
    process.env['TUTOR_SMOKE_USER_DATA'] ?? mkdtempSync(join(tmpdir(), 'tutor-smoke-')),
  );
}

const startup = loadStartupConfig(join(app.getPath('userData'), 'config.json'));
if (startup.warning) console.warn(`[config] ${startup.warning}`);
const config = startup.config;

// Switches must be set before `ready` (ADR 0001).
for (const [name, value] of chromiumSwitches(
  config.board,
  process.platform,
  app.commandLine.hasSwitch('ozone-platform'),
)) {
  if (value === undefined) app.commandLine.appendSwitch(name);
  else app.commandLine.appendSwitch(name, value);
}
app.enableSandbox();

const paths: ShellPaths = {
  rendererDir: join(__dirname, '../renderer'),
  preload: join(__dirname, '../preload/index.js'),
};
// electron-vite sets ELECTRON_RENDERER_URL only in dev mode.
const devUrl = app.isPackaged ? null : (process.env['ELECTRON_RENDERER_URL'] ?? null);
const policy = { devOrigin: devServerOrigin(devUrl ?? undefined) };

app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;

  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  const open = (): void => {
    const startedAt = Date.now();
    const win = createMainWindow({
      paths,
      devUrl: policy.devOrigin ? devUrl : null,
      hidden: smoke,
    });
    mainWindow = win;
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });
    if (smoke) {
      const watched = watchContents(win.webContents);
      win.once('ready-to-show', () => void runSmoke(win, watched, Date.now(), startedAt));
    }
  };

  void app.whenReady().then(() => {
    applySessionSecurity(session.defaultSession, paths, policy);
    registerIpcHandlers(
      ipcMain,
      createSkeletonHandlers(() => config),
      (event) => isTrustedIpcSender(event, paths, policy),
    );
    open();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) open();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
