// Electron wiring of the security policy (`security.ts`) and the single main window.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, net, screen, type Session, type WebContents } from 'electron';
import {
  CONTENT_SECURITY_POLICY,
  contentSecurityPolicyForUrl,
  createDevCspNonceSource,
  isAppUrl,
  isDevServerUrl,
  isInsideDir,
  isPermissionRequestAllowed,
  isRequestAllowed,
  type DevCspNonceSource,
  type RequestPolicy,
} from './security.js';
import { isWaylandWindow, openingSizeForTextScale, windowSize } from './window-size.js';

export type ShellPaths = {
  /** Built renderer directory (`out/renderer`); the only `file:` tree the renderer may read. */
  readonly rendererDir: string;
  readonly preload: string;
};

/**
 * Session-wide rules, applied once after `ready`:
 * - every non-local request is cancelled (`webRequest`), the dev server is allowed in dev only;
 * - `file:` is served by our handler: only files inside `rendererDir`, each with the CSP header;
 * - dev server responses get the dev-only CSP header with a per-load nonce (no `unsafe-inline`
 *   in `script-src`);
 * - permission requests are denied except clipboard writes from the app's own top-level page.
 */
export function applySessionSecurity(
  session: Session,
  paths: ShellPaths,
  policy: RequestPolicy,
  devNonces: DevCspNonceSource = createDevCspNonceSource(),
): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isRequestAllowed(details.url, policy) });
  });

  session.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
      if (key.toLowerCase() !== 'content-security-policy') {
        responseHeaders[key] = value;
      }
    }
    const nonce = isDevServerUrl(details.url, policy)
      ? devNonces.nextForRequest(details.webContentsId, details.resourceType)
      : undefined;
    responseHeaders['Content-Security-Policy'] = [
      contentSecurityPolicyForUrl(details.url, policy, nonce),
    ];
    callback({ responseHeaders });
  });

  session.protocol.handle('file', async (request) => {
    let file: string;
    try {
      file = fileURLToPath(request.url);
    } catch {
      return new Response('Bad file URL', { status: 400 });
    }
    if (!isInsideDir(file, paths.rendererDir)) {
      return new Response('Forbidden', { status: 403 });
    }
    const response = await net.fetch(request.url, { bypassCustomProtocolHandlers: true });
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    return new Response(response.body, { status: response.status, headers });
  });

  // Allowlisted permission AND requested by the app's own top-level page (origin check).
  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(
      isPermissionRequestAllowed(
        permission,
        {
          requestingUrl: details.requestingUrl || wc.getURL(),
          isMainFrame: details.isMainFrame,
        },
        paths.rendererDir,
        policy,
      ),
    );
  });
  session.setPermissionCheckHandler((wc, permission, _origin, details) =>
    isPermissionRequestAllowed(
      permission,
      {
        requestingUrl: details.requestingUrl || wc?.getURL(),
        isMainFrame: details.isMainFrame,
      },
      paths.rendererDir,
      policy,
    ),
  );
}

/**
 * Per-web-contents rules (applied to every contents via `web-contents-created`):
 * no new windows, no navigation away from the loaded page, no `<webview>`.
 */
export function hardenWebContents(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

/** IPC sender check: the top frame of a window whose page is the app itself. */
export function isTrustedIpcSender(
  event: unknown,
  paths: ShellPaths,
  policy: RequestPolicy,
): boolean {
  const frame = (event as Electron.IpcMainInvokeEvent | null)?.senderFrame;
  if (!frame || frame.parent !== null) return false;
  return isAppUrl(frame.url, paths.rendererDir, policy);
}

/** Delay after `did-finish-load` before the window is shown without `ready-to-show`. */
export const SHOW_FALLBACK_MS = 1500;

export type MainWindowOptions = {
  readonly paths: ShellPaths;
  /** Dev server URL (electron-vite dev), otherwise the built `index.html` is loaded. */
  readonly devUrl: string | null;
  /**
   * Smoke test: never shown and rendered offscreen, so nothing appears on the desktop. A hidden
   * on-screen window gets `ready-to-show` only sometimes on Wayland (measured on Hyprland);
   * offscreen paints reliably (ADR 0001 uses the same for its autotest).
   */
  readonly hidden: boolean;
  /** Told once how much the text size of the system enlarges the page; 1 when it is unknown. */
  readonly onTextScale: (scale: unknown) => void;
};

/**
 * Electron has no API for the system text scale. Before a Wayland window is shown its pages have
 * a device pixel ratio equal to the text scale (the screen scale is added when the compositor
 * places the window), measured with Electron 45 (ADR 0022).
 */
async function measureTextScale(win: BrowserWindow): Promise<number | null> {
  const ratio: unknown = await win.webContents.executeJavaScript('window.devicePixelRatio');
  return win.isDestroyed() || win.isVisible() || typeof ratio !== 'number' ? null : ratio;
}

function fitToTextScale(win: BrowserWindow, textScale: number | null): void {
  if (win.isDestroyed() || win.isVisible() || textScale === null) return;
  const size = openingSizeForTextScale(screen.getPrimaryDisplay().workAreaSize, textScale);
  win.setSize(size.width, size.height);
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const wayland = isWaylandWindow(
    process.platform,
    app.commandLine.getSwitchValue('ozone-platform'),
    process.env,
  );
  const win = new BrowserWindow({
    ...windowSize(screen.getPrimaryDisplay().workAreaSize, wayland),
    show: false,
    webPreferences: {
      preload: options.paths.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      offscreen: options.hidden,
    },
  });

  if (!options.hidden) {
    // `ready-to-show` avoids a white flash. It may not come for a hidden window on Wayland
    // (see `hidden`), so the window is shown anyway shortly after the page has loaded.
    const show = (): void => {
      options.onTextScale(null); // too late to measure; ignored if it was measured
      if (!win.isDestroyed() && !win.isVisible()) win.show();
    };
    let measured: Promise<number | null> | null = null;
    const measure = (): Promise<number | null> => {
      measured ??= measureTextScale(win).catch(() => null);
      void measured.then(options.onTextScale);
      return measured;
    };
    // The timer below still shows the window if the page never answers.
    win.once('ready-to-show', () => {
      if (!wayland) show();
      else
        void measure()
          .then((scale) => fitToTextScale(win, scale))
          .then(show, show);
    });
    win.webContents.once('did-finish-load', () => {
      if (wayland) void measure();
      setTimeout(show, SHOW_FALLBACK_MS);
    });
  }

  if (options.devUrl) void win.loadURL(options.devUrl);
  else void win.loadFile(join(options.paths.rendererDir, 'index.html'));
  return win;
}
