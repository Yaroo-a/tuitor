// Security policy of the shell (SHELL-01). Pure functions only: no `electron` import, so the
// rules are unit-tested without Electron. `window.ts` / `index.ts` wire them to Electron.
//
// - The renderer is fully offline: only `file:` (the built renderer, served through our
//   `file:` handler) and, in dev mode only, the electron-vite dev server origin.
// - The CSP has no http(s) source: Excalidraw's esm.sh font fallback (ADR 0005) can never load.
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Content-Security-Policy of the renderer. Mirrors `packages/board/selftest/index.html`:
 * local fonts/images plus `data:`/`blob:` (Excalidraw), no remote sources at all.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export type RequestPolicy = {
  /** Origin of the electron-vite dev server (`http://localhost:5173`), dev mode only. */
  readonly devOrigin: string | null;
};

/** Schemes that never leave the machine and carry no remote content. */
const LOCAL_SCHEMES = new Set(['file:', 'data:', 'blob:', 'devtools:']);

/** Parses `ELECTRON_RENDERER_URL`; only plain http on a loopback host is accepted. */
export function devServerOrigin(rendererUrl: string | undefined): string | null {
  if (!rendererUrl) return null;
  let url: URL;
  try {
    url = new URL(rendererUrl);
  } catch {
    return null;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'http:' || !loopback) return null;
  return url.origin;
}

/**
 * Whether a request from any web contents may proceed. Everything that is not local is
 * cancelled, except the dev server (http + its HMR websocket) when `devOrigin` is set.
 */
export function isRequestAllowed(rawUrl: string, policy: RequestPolicy): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (LOCAL_SCHEMES.has(url.protocol)) return true;
  if (!policy.devOrigin) return false;
  const dev = new URL(policy.devOrigin);
  if (url.host !== dev.host) return false;
  return url.protocol === 'http:' || url.protocol === 'ws:';
}

/** Whether `rawUrl` is the app's own page (IPC sender check, navigation). */
export function isAppUrl(rawUrl: string, rendererDir: string, policy: RequestPolicy): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'file:') {
    // fileURLToPath throws on URLs that are not absolute for this OS (e.g. no drive on Windows).
    try {
      return isInsideDir(fileURLToPath(url), rendererDir);
    } catch {
      return false;
    }
  }
  return policy.devOrigin !== null && url.origin === policy.devOrigin;
}

/** True when `file` is `dir` itself or lies under it (no `..` escapes). */
export function isInsideDir(file: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Permissions the renderer may get. Only clipboard writes (copy from the board); no
 * microphone/camera (no voice in the product), no geolocation, notifications, etc.
 */
export function isPermissionAllowed(permission: string): boolean {
  return permission === 'clipboard-sanitized-write';
}
