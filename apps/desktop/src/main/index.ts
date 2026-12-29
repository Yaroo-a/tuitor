// Electron main process: one window, sandboxed renderer without Node, offline security policy,
// Chromium switches from config (ADR 0001), config store, typed event bus and IPC (ADR 0010/0011),
// the service host (SHELL-03, ADR 0012): file log, storage, board channel for the MCP server
// process, the ACP session, graceful shutdown; and the lesson host on top of it (ADR 0015).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentProvider, createToolAllowlistHandler } from '@tutor/agent-bridge';
import { M1_TOOL_NAMES } from '@tutor/mcp-server';
import { app, BrowserWindow, dialog, ipcMain, Menu, session } from 'electron';
import { BoardCommandBroker, DEFAULT_BOARD_COMMAND_TIMEOUT_MS } from './board-command-broker.js';
import { createBoardLog } from './board-log.js';
import { BoardIpcServer, createBrokerCommandHandler } from './board-ipc-server.js';
import { ConfigStore } from './config-store.js';
import { createCourseHandlers } from './course-handlers.js';
import { CourseService } from './courses/course-service.js';
import type { GrantKind } from './courses/grants.js';
import type { SourceAdapters } from './courses/source-adapter.js';
import { emitConfigLoadFailed, EventBus } from './event-bus.js';
import { ExternalTools } from './external-tools.js';
import { createAppHandlers, lessonHostDeps, serviceHostAgentDeps } from './handlers.js';
import { registerDropGrantHandler, registerIpcHandlers, sendPush } from './ipc.js';
import { LessonHost } from './lesson-host.js';
import { BoardFlush } from './lessons/board-flush.js';
import { createLessonBoardHandlers } from './lessons/handlers.js';
import { LastSave } from './lessons/last-save.js';
import { LessonBoards } from './lessons/lesson-boards.js';
import { createLessonRows } from './lessons/lesson-rows.js';
import { errorSummary, FileLogger } from './logger.js';
import { chromiumSwitches } from './platform-switches.js';
import { createDevCspNonceSource, devServerOrigin } from './security.js';
import { createAgentEventPusher, createAgentTurnPusher, ServiceHost } from './service-host.js';
import { isSmokeMode, runSmoke, watchContents } from './smoke.js';
import { openStorage, type StorageHandle } from './storage.js';
import { createToolsHandlers } from './tools-handlers.js';
import { WindowTextScale, createWindowHandlers } from './window-handlers.js';
import {
  applySessionSecurity,
  createMainWindow,
  hardenWebContents,
  isTrustedIpcSender,
  type ShellPaths,
} from './window.js';

/** Upper bound for graceful shutdown on quit; the process exits afterwards regardless. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

const smoke = isSmokeMode();
// The smoke test never touches the person's real profile or config: the runner passes a
// temporary directory (and deletes it afterwards).
if (smoke) {
  app.setPath(
    'userData',
    process.env['TUTOR_SMOKE_USER_DATA'] ?? mkdtempSync(join(tmpdir(), 'tutor-smoke-')),
  );
}

const userDataDir = app.getPath('userData');
const logger = new FileLogger({ dir: join(userDataDir, 'logs') });
const logAs = (scope: string) => (line: string) => logger.error(scope, line);
logger.info('main', `start: electron ${process.versions.electron}, ${process.platform}`);

const configStore = new ConfigStore(join(userDataDir, 'config.json'), {
  logError: logAs('config'),
  systemLocale: () => app.getPreferredSystemLanguages()[0],
});
// A broken config.json is logged here (code + field paths, no values) and replaced with
// defaults in memory. Emit `config_load_failed` once after creating the event bus (ADR 0013);
// the renderer may not exist or be subscribed yet, so `config:get` is the reliable path.
const config = configStore.load().config;

const eventBus = new EventBus({ logError: logAs('event-bus') });
emitConfigLoadFailed(eventBus, configStore.getLoadError()?.code ?? null);
const boardCommands = new BoardCommandBroker({
  defaultTimeoutMs: DEFAULT_BOARD_COMMAND_TIMEOUT_MS,
  logError: logAs('board-command'),
});
const devCspNonces = createDevCspNonceSource();
let mainWindow: BrowserWindow | null = null;
const rendererTarget = () =>
  mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;

// Set while the database is open (the service host closes it on quit).
let storage: StorageHandle | null = null;

const boardChannel: BoardIpcServer = new BoardIpcServer({
  logger,
  handleCommand: (command) => lessons.handleBoardCommand(command),
  handleTool: (toolName, input) => lessons.handleTool(toolName, input),
});

// Built next to this file by electron.vite.config.ts: `mcp-server.js` (run by the agent CLI
// through this same Electron binary in Node mode), `db/migrations/*.sql`, `lesson/templates/*.json`
// and `lesson/prompts/*.md`.
const host: ServiceHost = new ServiceHost({
  userDataDir,
  getConfig: () => configStore.getConfig(),
  logger,
  openStorage: () => {
    const opened = openStorage({
      userDataDir,
      migrationsDir: join(__dirname, 'db', 'migrations'),
      config: configStore.getConfig(),
      logger,
    });
    storage = opened;
    return opened;
  },
  boardChannel,
  mcpLaunch: {
    command: process.execPath,
    args: [join(__dirname, 'mcp-server.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  },
  createProvider: (cfg, cwd) =>
    createAgentProvider({
      selected: cfg.provider,
      providers: cfg.providers,
      cwd,
      onDiagnostic: (message) => logger.warn('agent', message),
    }),
  createPermissionHandler: (serverName) => createToolAllowlistHandler(serverName, M1_TOOL_NAMES),
  pushAgentEvent: createAgentEventPusher(rendererTarget),
  pushAgentTurn: createAgentTurnPusher(rendererTarget),
});

const lessonBoards = new LessonBoards({
  userDataDir,
  getConfig: () => configStore.getConfig(),
  rows: () => (storage?.db.open ? createLessonRows(storage.db) : null),
  logger,
});
const boardFlush = new BoardFlush(logger);
const lastSave = new LastSave({ boards: lessonBoards, flush: boardFlush, getPage: rendererTarget });

const lessons = new LessonHost({
  host,
  getConfig: () => configStore.getConfig(),
  getTutorLanguage: () => configStore.getLanguages().tutor,
  templatesDir: join(__dirname, 'lesson', 'templates'),
  promptsDir: join(__dirname, 'lesson', 'prompts'),
  drawOnBoard: createBrokerCommandHandler(boardCommands, rendererTarget, logger),
  emitEvent: (event) => void eventBus.emit(event),
  onStarted: (lesson) => lessonBoards.lessonStarted(lesson),
  onEnded: (lessonId) => lessonBoards.lessonEnded(lessonId),
  logger,
});

/** The system dialog of `source:pick`, on the app window. */
async function pickPaths(kind: GrantKind): Promise<readonly string[]> {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
  });
  return result.canceled ? [] : result.filePaths;
}

// INGEST-02…06 register their adapters here.
const sourceAdapters: SourceAdapters = {};

const courses = new CourseService({
  config: configStore,
  db: () => (storage?.db.open ? storage.db : null),
  pickPaths,
  adapters: sourceAdapters,
  pushState: (state) => {
    const target = rendererTarget();
    if (target) sendPush(target, 'source:state', state);
  },
  emitEvent: (event) => void eventBus.emit(event),
  logger,
});

const externalTools = new ExternalTools({ getConfig: () => configStore.getConfig(), logger });
const textScale = new WindowTextScale();
const boardLog = createBoardLog({ logger });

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

// No "File Edit View Window" bar on Linux and Windows (SHELL-25). Its shortcuts go with it (reload,
// page zoom, developer tools, Ctrl+W); copy, paste and undo are handled by the page itself. On
// macOS they need the system menu, so Electron's own stays. Before `ready`, or it is built first.
if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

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
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  let quitState: 'running' | 'stopping' | 'done' = 'running';
  let signalled = false;

  const open = (): void => {
    const startedAt = Date.now();
    textScale.startMeasuring();
    const win = createMainWindow({
      paths,
      devUrl: policy.devOrigin ? devUrl : null,
      hidden: smoke,
      onTextScale: (scale) => textScale.measured(scale),
    });
    mainWindow = win;
    win.webContents.on('console-message', ({ message, frame }) =>
      boardLog(message, isTrustedIpcSender({ senderFrame: frame }, paths, policy)),
    );
    const webContentsId = win.webContents.id;
    const detachBus = eventBus.attachPushTarget(win.webContents);
    // The board lives in the page, so a lesson ends with it: no CLI keeps running without it.
    const endLesson = (): void => {
      void lessons.stop();
      boardCommands.dispose();
    };
    // A committed page load: a reload (navigation elsewhere is blocked before the commit). The
    // first load of the window finds no lesson.
    win.webContents.on('did-navigate', () => {
      lastSave.pageChanged();
      endLesson();
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      logger.error('window', `renderer gone: ${details.reason}`);
      lastSave.pageChanged();
      endLesson();
    });
    lastSave.guardClose(win, () => quitState !== 'running');
    win.on('closed', () => {
      detachBus();
      lastSave.pageChanged();
      devCspNonces.delete(webContentsId);
      if (mainWindow === win) mainWindow = null;
      endLesson();
    });
    if (smoke) {
      const watched = watchContents(win.webContents);
      win.once(
        'ready-to-show',
        () =>
          void runSmoke(win, watched, Date.now(), startedAt, () => host.status(), {
            logFile: logger.file,
            setTextScale: (scale) => {
              textScale.startMeasuring();
              textScale.measured(scale);
            },
          }),
      );
    }
  };

  void app.whenReady().then(async () => {
    applySessionSecurity(session.defaultSession, paths, policy, devCspNonces);
    registerIpcHandlers(
      ipcMain,
      createAppHandlers({
        configStore,
        boardCommands,
        ...serviceHostAgentDeps(host, lessons),
        ...lessonHostDeps(lessons),
        lessonBoards: createLessonBoardHandlers(lessonBoards, boardFlush),
        courses: createCourseHandlers(courses, (courseId) => lessons.hasLesson(courseId)),
        tools: createToolsHandlers(externalTools),
        window: createWindowHandlers(textScale),
      }),
      (event) => isTrustedIpcSender(event, paths, policy),
      { logError: logAs('ipc') },
    );
    registerDropGrantHandler(
      ipcMain,
      (dropped) => courses.grantDropped(dropped),
      (event) => isTrustedIpcSender(event, paths, policy),
    );
    await host.start();
    lessonBoards.appStarted();
    courses.start();
    open();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) open();
    });
  });

  // Graceful shutdown: hold the quit until the page has saved its board (bounded by the flush),
  // the CLI tree is gone and the DB is closed (bounded by SHUTDOWN_TIMEOUT_MS), then quit for real.
  app.on('before-quit', (event) => {
    if (quitState === 'done') return;
    event.preventDefault();
    if (quitState === 'stopping') return;
    quitState = 'stopping';
    void lastSave.run().then((result) => {
      // The system does not ask twice, so a signal is not held.
      if (!signalled && lastSave.holds(result)) quitState = 'running';
      else shutDown();
    });
  });

  const shutDown = (): void => {
    boardCommands.dispose();
    externalTools.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        logger.error('main', `shutdown did not finish in ${SHUTDOWN_TIMEOUT_MS} ms`);
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);
    });
    void Promise.race([
      // The sync stops first: nothing may write when the database closes.
      courses
        .stop()
        .then(() => lessons.stop())
        .then(() => host.shutdown())
        .catch((error: unknown) => {
          logger.error('main', `shutdown failed: ${errorSummary(error)}`);
        }),
      timeout,
    ]).finally(() => {
      clearTimeout(timer);
      quitState = 'done';
      logger.info('main', 'exit');
      app.quit();
    });
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      signalled = true;
      app.quit();
    });
  }

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
