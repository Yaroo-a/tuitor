// Security policy of the shell (SHELL-01). Pure functions only: no `electron` import, so the
// rules are unit-tested without Electron. `window.ts` / `index.ts` wire them to Electron.
//
// - The renderer is fully offline: only `file:` (the built renderer, served through our
//   `file:` handler) and, in dev mode only, the electron-vite dev server origin.
// - The CSP has no http(s) source: Excalidraw's esm.sh font fallback (ADR 0005) can never load.
import { randomBytes } from 'node:crypto';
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

const CSP_NONCE_RE = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;

/** Generates a cryptographically random CSP script nonce (16 bytes, base64). */
export function generateCspNonce(): string {
  return randomBytes(16).toString('base64');
}

export type DevCspNonceSource = {
  /** Returns a fresh nonce on each `mainFrame` load and reuses it for that load's subresources. */
  nextForRequest(webContentsId: number | undefined, resourceType: string): string;
  /** Drops cached nonce state when a WebContents closes. */
  delete(webContentsId: number): void;
};

/** Tracks per-page-load CSP nonces keyed by `webContentsId` (dev server responses only). */
export function createDevCspNonceSource(
  generate: () => string = generateCspNonce,
): DevCspNonceSource {
  const byWebContents = new Map<number, string>();
  return {
    nextForRequest(webContentsId, resourceType) {
      if (webContentsId === undefined) return generate();
      if (resourceType === 'mainFrame') {
        const nonce = generate();
        byWebContents.set(webContentsId, nonce);
        return nonce;
      }
      const existing = byWebContents.get(webContentsId);
      if (existing !== undefined) return existing;
      const nonce = generate();
      byWebContents.set(webContentsId, nonce);
      return nonce;
    },
    delete(webContentsId) {
      byWebContents.delete(webContentsId);
    },
  };
}

/**
 * Dev-only CSP header for the loopback electron-vite dev server (SHELL-02, ADR 0011).
 * `script-src` never allows `'unsafe-inline'`:
 * - when `scriptNonce` is supplied, `script-src` includes `'nonce-<scriptNonce>'` alongside
 *   the exact loopback `devOrigin`;
 * - otherwise `script-src` allows only `'self'` and the exact loopback `devOrigin`.
 * Remote `http:`/`https:`/`ws:`/`wss:` and wildcards remain forbidden even in dev so Excalidraw's
 * `esm.sh` font fallback can never load.
 */
export function buildDevContentSecurityPolicy(devOrigin: string, scriptNonce?: string): string {
  const origin = devServerOrigin(devOrigin);
  if (!origin) {
    throw new Error('dev CSP requires a loopback http origin');
  }
  const wsOrigin = origin.replace(/^http:/, 'ws:');
  let scriptSrc: string;
  if (scriptNonce !== undefined) {
    if (!CSP_NONCE_RE.test(scriptNonce)) {
      throw new Error('invalid CSP script nonce');
    }
    scriptSrc = `script-src 'self' ${origin} 'nonce-${scriptNonce}'`;
  } else {
    scriptSrc = `script-src 'self' ${origin}`;
  }
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    `connect-src 'self' data: blob: ${origin} ${wsOrigin}`,
    "worker-src 'self' blob:",
    "media-src 'self' data: blob:",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** True when `rawUrl` matches the configured loopback dev server origin. */
export function isDevServerUrl(rawUrl: string, policy: RequestPolicy): boolean {
  if (!policy.devOrigin) return false;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  return url.origin === policy.devOrigin;
}

/**
 * Returns the dev-only CSP for responses served from the configured loopback `devOrigin`, and
 * the strict production `CONTENT_SECURITY_POLICY` for everything else (`file:`, etc.).
 */
export function contentSecurityPolicyForUrl(
  rawUrl: string,
  policy: RequestPolicy,
  scriptNonce?: string,
): string {
  if (!isDevServerUrl(rawUrl, policy) || !policy.devOrigin) return CONTENT_SECURITY_POLICY;
  return buildDevContentSecurityPolicy(policy.devOrigin, scriptNonce);
}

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

/** What Electron tells the permission request/check handlers about the requester. */
export type PermissionRequester = {
  /** URL of the requesting frame (`details.requestingUrl`), or the page URL as a fallback. */
  readonly requestingUrl: string | undefined;
  /** False for sub-frames; undefined when Electron does not say. */
  readonly isMainFrame: boolean | undefined;
};

/**
 * Permission decision with an origin check: the permission must be on the allowlist AND be asked
 * for by the app's own top-level page (built `index.html` or the dev server in dev). Anything
 * else (a sub-frame, `data:`/`blob:` documents, a foreign page) is denied.
 */
export function isPermissionRequestAllowed(
  permission: string,
  requester: PermissionRequester,
  rendererDir: string,
  policy: RequestPolicy,
): boolean {
  if (!isPermissionAllowed(permission)) return false;
  if (requester.isMainFrame === false) return false;
  if (requester.requestingUrl === undefined || requester.requestingUrl === '') return false;
  return isAppUrl(requester.requestingUrl, rendererDir, policy);
}
