// Is the provider's CLI installed? Checked without a shell and without starting the agent:
// an absolute `command` must be an executable file; a bare name is looked up only in absolute
// directories of the `PATH` the agent itself will get (relative entries like `.`, ``, `bin` are
// ignored), with `PATHEXT` on Windows.
//
// On Windows, `.cmd`/`.bat` shims cannot be executed with `shell: false`, so detection rejects
// them with `unsupported_shim`; config must point to a real `.exe` binary or `node <entry>`.
// For Claude Code run via `node`, the ACP adapter entry (`args[0]`) must be an absolute path to
// an existing file.
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { isAbsolutePath, type ProviderCommandConfig, type ProviderId } from '@tutor/contracts';

export type CliDetection =
  | { readonly status: 'found'; readonly path: string }
  | {
      readonly status: 'missing';
      /** What was not found: the executable itself or Claude's adapter entry script. */
      readonly what: 'command' | 'adapter';
      /** The configured command or adapter path (from app config, safe to show). */
      readonly target: string;
      /** Human-readable explanation for the onboarding UI. */
      readonly message: string;
    }
  | {
      readonly status: 'unsupported_shim';
      /** The resolved Windows `.cmd`/`.bat` shim path. */
      readonly path: string;
      /** The configured command (from app config, safe to show). */
      readonly target: string;
      /** Human-readable explanation for the onboarding UI. */
      readonly message: string;
    }
  | {
      readonly status: 'invalid';
      /** What is invalid: Claude's adapter entry must be absolute when running via `node`. */
      readonly what: 'adapter';
      /** The configured adapter entry (from app config, safe to show). */
      readonly target: string;
      /** Human-readable explanation for the onboarding UI. */
      readonly message: string;
    };

const PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  antigravity: 'Antigravity CLI',
  'claude-code': 'Claude Code ACP adapter',
  codex: 'Codex ACP adapter',
};

const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_ABS_RE = /^\\\\[^\\/]+[\\/][^\\/]+/;
const WINDOWS_SHIM_EXT_RE = /\.(?:cmd|bat)$/i;
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/** Injectable filesystem checks for CLI detection (on `win32` only `isFile` is called). */
export interface DetectFs {
  isFile(path: string): Promise<boolean>;
  isExecutable(path: string): Promise<boolean>;
}

export interface DetectOptions {
  /** Environment the agent will be spawned with (its `PATH` / `PATHEXT` are used). */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  /** Filesystem adapter for pure cross-platform unit tests. Defaults to `node:fs/promises`. */
  readonly fs?: DetectFs;
}

const DEFAULT_DETECT_FS: DetectFs = {
  async isFile(path) {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  },
  async isExecutable(path) {
    try {
      if (!(await stat(path)).isFile()) return false;
      await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
};

function isAbsoluteForPlatform(value: string, platform: NodeJS.Platform): boolean {
  if (value.length === 0 || value.includes('\0')) return false;
  if (platform === 'win32') {
    return WINDOWS_DRIVE_ABS_RE.test(value) || WINDOWS_UNC_ABS_RE.test(value);
  }
  return value.startsWith('/');
}

async function isExecutableFile(
  path: string,
  platform: NodeJS.Platform,
  fs: DetectFs,
): Promise<boolean> {
  if (platform === 'win32') return fs.isFile(path);
  return fs.isExecutable(path);
}

function envValue(env: DetectOptions['env'], name: string, isWindows: boolean): string | undefined {
  const exact = env[name];
  if (exact !== undefined) return exact;
  if (!isWindows) return undefined;
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

function parsePathExt(raw: string | undefined): string[] {
  const source = raw ?? DEFAULT_PATHEXT;
  const seen = new Set<string>(['']);
  const exts = [''];
  for (const entry of source.split(';')) {
    const ext = entry.trim();
    if (ext.length === 0 || !ext.startsWith('.') || /[\\/]/.test(ext)) continue;
    const key = ext.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    exts.push(ext);
  }
  return exts;
}

/** Returns true for Windows `.cmd`/`.bat` shim paths (case-insensitive). */
export function isWindowsShim(path: string): boolean {
  return WINDOWS_SHIM_EXT_RE.test(path);
}

function isNodeExecutable(path: string, platform: NodeJS.Platform): boolean {
  const base = (platform === 'win32' ? win32.basename(path) : posix.basename(path)).toLowerCase();
  return base === 'node' || (platform === 'win32' && base === 'node.exe');
}

/**
 * Pure candidate path generator for `command`: uses only absolute directories from `PATH`
 * (ignoring entries like `.`, ``, `bin`, drive-relative `C:bin`, or root-relative `\bin`) and
 * applies `PATHEXT` order on `win32`.
 */
export function executableCandidates(
  command: string,
  options: Pick<DetectOptions, 'env' | 'platform'>,
): string[] {
  const platform = options.platform ?? process.platform;
  if (isAbsolutePath(command)) {
    return isAbsoluteForPlatform(command, platform) ? [command] : [];
  }
  if (command.length === 0 || /[\\/]/.test(command)) return [];
  const isWindows = platform === 'win32';
  const pathValue = envValue(options.env, 'PATH', isWindows) ?? '';
  const dirs = pathValue
    .split(isWindows ? ';' : ':')
    .filter((d) => isAbsoluteForPlatform(d, platform));
  const exts = isWindows ? parsePathExt(envValue(options.env, 'PATHEXT', true)) : [''];
  const joinPath = (dir: string, file: string): string =>
    isWindows ? win32.join(dir, file) : posix.join(dir, file);
  const candidates: string[] = [];
  for (const dir of dirs) {
    for (const ext of exts) {
      candidates.push(joinPath(dir, command + ext));
    }
  }
  return candidates;
}

/** Resolves `command` to an executable file path, or `null` when it cannot be found. */
export async function resolveExecutable(
  command: string,
  options: DetectOptions,
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_DETECT_FS;
  for (const candidate of executableCandidates(command, options)) {
    if (await isExecutableFile(candidate, platform, fs)) return candidate;
  }
  return null;
}

/** Checks the configured command (and Claude's adapter entry) without spawning anything. */
export async function detectCli(
  providerId: ProviderId,
  command: ProviderCommandConfig,
  options: DetectOptions,
): Promise<CliDetection> {
  const label = PROVIDER_LABELS[providerId];
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_DETECT_FS;
  const resolved = await resolveExecutable(command.command, options);
  if (resolved === null) {
    return {
      status: 'missing',
      what: 'command',
      target: command.command,
      message: isAbsolutePath(command.command)
        ? `${label}: "${command.command}" does not exist or is not executable. Check the provider command in settings.`
        : `${label}: "${command.command}" was not found in PATH. Install it or set an absolute path to it in the provider settings.`,
    };
  }
  if (platform === 'win32' && isWindowsShim(resolved)) {
    return {
      status: 'unsupported_shim',
      path: resolved,
      target: command.command,
      message: `${label}: "${resolved}" is a Windows .cmd/.bat shim and cannot run with shell: false. Point the provider command in settings to a real .exe binary or to "node" with the adapter entry script.`,
    };
  }
  if (providerId === 'claude-code' && isNodeExecutable(resolved, platform)) {
    const entry = command.args[0];
    if (entry === undefined || !isAbsoluteForPlatform(entry, platform)) {
      return {
        status: 'invalid',
        what: 'adapter',
        target: entry ?? '',
        message: `${label}: adapterEntry must be an absolute path when running via "${command.command}". Set adapterEntry to dist/index.js of @agentclientprotocol/claude-agent-acp in the provider settings.`,
      };
    }
    if (!(await fs.isFile(entry))) {
      return {
        status: 'missing',
        what: 'adapter',
        target: entry,
        message: `${label}: entry script "${entry}" was not found. Install @agentclientprotocol/claude-agent-acp and set adapterEntry to its dist/index.js in the provider settings.`,
      };
    }
  }
  return { status: 'found', path: resolved };
}
