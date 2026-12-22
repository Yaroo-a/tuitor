// File logger of the main process (SHELL-03, ADR 0012): `<userData>/logs/main.log` with simple
// size-based rotation (`main.log` -> `main.1.log` -> ... `main.<maxFiles-1>.log`).
//
// Rules:
// - Lines are written synchronously (low volume; a crash right after a line still keeps it).
// - Callers log codes, field paths and ids — never config values, prompts or tokens. As a second
//   line of defence, registered secrets (the per-session board token) are replaced with
//   `[redacted]` and control characters are escaped, so a line can never be forged or split.
// - Logging never throws: a failing disk only loses log lines.
// No `electron` import: unit-tested on plain Node.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

/** What every main-process module gets: one line per call, `[scope]` prefix. */
export interface Logger {
  info(scope: string, message: string): void;
  warn(scope: string, message: string): void;
  error(scope: string, message: string): void;
  /** Registers a value that must never appear in the log (e.g. the board IPC token). */
  addSecret(value: string): void;
  removeSecret(value: string): void;
}

export interface FileLoggerOptions {
  /** Directory for the log files (created with mode 0700). */
  readonly dir: string;
  readonly fileName?: string;
  /** Rotate before a write that would make the file larger than this. Default 1 MiB. */
  readonly maxBytes?: number;
  /** Files kept including the current one. Default 3. */
  readonly maxFiles?: number;
  /** Also print each line (stderr by default; tests pass a collector). `null` disables. */
  readonly mirror?: ((line: string) => void) | null;
  readonly now?: () => Date;
}

export const DEFAULT_LOG_MAX_BYTES = 1024 * 1024;
export const DEFAULT_LOG_MAX_FILES = 3;
const MAX_MESSAGE_CHARS = 4000;
const MIN_SECRET_CHARS = 8;

/** Escapes control characters (no line splitting / terminal escapes) and caps the length. */
export function sanitizeLogText(text: string, max = MAX_MESSAGE_CHARS): string {
  let out = '';
  let i = 0;
  for (; i < text.length && out.length < max; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code <= 0x1f || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += text.charAt(i);
  }
  if (out.length > max) return `${out.slice(0, max)}…`;
  return i < text.length ? `${out}…` : out;
}

export class FileLogger implements Logger {
  readonly file: string;
  readonly #dir: string;
  readonly #baseName: string;
  readonly #maxBytes: number;
  readonly #maxFiles: number;
  readonly #mirror: ((line: string) => void) | null;
  readonly #now: () => Date;
  readonly #secrets = new Set<string>();
  #size = -1;
  #broken = false;

  constructor(options: FileLoggerOptions) {
    this.#dir = options.dir;
    this.#baseName = options.fileName ?? 'main.log';
    this.file = join(this.#dir, this.#baseName);
    this.#maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_LOG_MAX_BYTES);
    this.#maxFiles = Math.max(1, Math.floor(options.maxFiles ?? DEFAULT_LOG_MAX_FILES));
    this.#mirror =
      options.mirror === undefined ? (line) => process.stderr.write(`${line}\n`) : options.mirror;
    this.#now = options.now ?? (() => new Date());
  }

  info(scope: string, message: string): void {
    this.#write('info', scope, message);
  }

  warn(scope: string, message: string): void {
    this.#write('warn', scope, message);
  }

  error(scope: string, message: string): void {
    this.#write('error', scope, message);
  }

  addSecret(value: string): void {
    if (value.length >= MIN_SECRET_CHARS) this.#secrets.add(value);
  }

  removeSecret(value: string): void {
    this.#secrets.delete(value);
  }

  /** Formats one line exactly as it is written (exposed for tests). */
  format(level: LogLevel, scope: string, message: string): string {
    let text = `${this.#now().toISOString()} ${level.toUpperCase()} [${scope}] ${message}`;
    for (const secret of this.#secrets) text = text.split(secret).join('[redacted]');
    return sanitizeLogText(text);
  }

  #write(level: LogLevel, scope: string, message: string): void {
    const line = this.format(level, scope, message);
    try {
      this.#mirror?.(line);
    } catch {
      // A closed stderr must not break logging to the file.
    }
    if (this.#broken) return;
    try {
      this.#ensureDir();
      const bytes = Buffer.byteLength(line) + 1;
      if (this.#size + bytes > this.#maxBytes && this.#size > 0) this.#rotate();
      appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
      this.#size += bytes;
    } catch {
      // Disk full / read-only profile: keep the app running, stop trying.
      this.#broken = true;
    }
  }

  #ensureDir(): void {
    if (this.#size >= 0) return;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    if (existsSync(this.file)) {
      this.#size = statSync(this.file).size;
      try {
        chmodSync(this.file, 0o600);
      } catch {
        // Not supported (Windows ACLs): best effort.
      }
    } else {
      this.#size = 0;
    }
  }

  #rotated(index: number): string {
    const dot = this.#baseName.lastIndexOf('.');
    const stem = dot > 0 ? this.#baseName.slice(0, dot) : this.#baseName;
    const ext = dot > 0 ? this.#baseName.slice(dot) : '';
    return join(this.#dir, `${stem}.${index}${ext}`);
  }

  #rotate(): void {
    const last = this.#maxFiles - 1;
    if (last === 0) {
      rmSync(this.file, { force: true });
    } else {
      rmSync(this.#rotated(last), { force: true });
      for (let i = last - 1; i >= 1; i--) {
        const from = this.#rotated(i);
        if (existsSync(from)) renameSync(from, this.#rotated(i + 1));
      }
      renameSync(this.file, this.#rotated(1));
    }
    this.#size = 0;
  }
}

/** Logger for tests and for code paths that run before the log directory is known. */
export function createMemoryLogger(): Logger & { readonly lines: string[] } {
  const lines: string[] = [];
  const secrets = new Set<string>();
  const push = (level: LogLevel, scope: string, message: string): void => {
    let text = `${level.toUpperCase()} [${scope}] ${message}`;
    for (const secret of secrets) text = text.split(secret).join('[redacted]');
    lines.push(sanitizeLogText(text));
  };
  return {
    lines,
    info: (scope, message) => push('info', scope, message),
    warn: (scope, message) => push('warn', scope, message),
    error: (scope, message) => push('error', scope, message),
    addSecret: (value) => {
      if (value.length >= MIN_SECRET_CHARS) secrets.add(value);
    },
    removeSecret: (value) => {
      secrets.delete(value);
    },
  };
}

const SAFE_ERROR_CODE_RE = /^[A-Z0-9_]{1,40}$/;

/** Message of an unknown thrown value without its stack (stack goes only where asked). */
export function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

const MAX_LOGGED_FRAMES = 8;
/** `at fn (location:line:col)` or `at location:line:col`; groups: function, location. */
const STACK_FRAME_RE = /^\s+at (?:(.+?) \()?([^()]+:\d+:\d+)\)?$/;

/** Function names and file names of the stack, without the header (it repeats the message). */
function stackFrames(error: Error): string[] {
  const { stack, message } = error;
  if (typeof stack !== 'string') return [];
  // A multi-line message could imitate a frame, so everything up to its end is cut off. A message
  // changed after the throw cannot be located: no frames then.
  const at = stack.indexOf(message);
  if (at === -1) return [];
  const frames: string[] = [];
  for (const line of stack.slice(at + message.length).split('\n')) {
    const match = STACK_FRAME_RE.exec(line);
    if (!match) continue;
    const file = (match[2] ?? '').split(/[\\/]/).at(-1) ?? '';
    frames.push(match[1] ? `${match[1]} (${file})` : file);
    if (frames.length === MAX_LOGGED_FRAMES) break;
  }
  return frames;
}

/**
 * Error class name and optional uppercase system error code (e.g. `Error (ECONNREFUSED)`).
 * Drops `message` so tool input, zod dumps, or task secrets never reach logs or stderr. With
 * `frames`, adds where it was thrown: function and file names only, no message, no directories.
 */
export function errorSummary(error: unknown, options: { readonly frames?: boolean } = {}): string {
  if (!(error instanceof Error)) return typeof error;
  const code = 'code' in error ? error.code : undefined;
  const suffix = typeof code === 'string' && SAFE_ERROR_CODE_RE.test(code) ? ` (${code})` : '';
  const frames = options.frames ? stackFrames(error) : [];
  return `${error.name}${suffix}${frames.map((frame) => ` < ${frame}`).join('')}`;
}
