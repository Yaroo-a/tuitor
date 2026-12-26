// Shared bounded-read, atomic-write, and validation helpers for learning file modules.
// Internal only — not re-exported from `index.ts`.
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { open, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { ValidationIssue } from './types.js';

const READ_CHUNK_BYTES = 64 * 1024;
const MAX_VALIDATION_ISSUES = 50;

export type ReadFileResult =
  | { readonly ok: true; readonly bytes: Buffer }
  | {
      readonly ok: false;
      readonly reason: 'not_found' | 'not_file' | 'too_large' | 'read_failed';
      readonly code?: string | undefined;
    };

export type WriteFileResult =
  { readonly ok: true } | { readonly ok: false; readonly code?: string | undefined };

export function mapZodIssues(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): readonly ValidationIssue[] {
  return issues.slice(0, MAX_VALIDATION_ISSUES).map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

export function safeFileLabel(filePath: string, fallback: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'));
  return base === '' || base === '.' || base === '..' ? fallback : base;
}

export function resolveMaxBytes(maxBytes: number | undefined, defaultMaxBytes: number): number {
  const resolved = maxBytes ?? defaultMaxBytes;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new RangeError('maxBytes must be a non-negative integer');
  }
  return resolved;
}

export function errnoCode(cause: unknown): string | undefined {
  if (typeof cause === 'object' && cause !== null && 'code' in cause) {
    const code = cause.code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function readFailure(
  reason: 'not_found' | 'not_file' | 'too_large' | 'read_failed',
  code?: string,
): ReadFileResult {
  return code !== undefined ? { ok: false, reason, code } : { ok: false, reason };
}

function writeFailure(code?: string): WriteFileResult {
  return code !== undefined ? { ok: false, code } : { ok: false };
}

export async function readFileBounded(filePath: string, maxBytes: number): Promise<ReadFileResult> {
  let handle: FileHandle | undefined;
  try {
    try {
      handle = await open(filePath, 'r');
    } catch (cause) {
      const code = errnoCode(cause);
      if (code === 'ENOENT') {
        return readFailure('not_found');
      }
      return readFailure('read_failed', code);
    }

    const stat = await handle.stat();
    if (!stat.isFile()) {
      return readFailure('not_file');
    }
    if (stat.size > maxBytes) {
      return readFailure('too_large');
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const remaining = maxBytes + 1 - totalBytes;
      const toRead = Math.min(READ_CHUNK_BYTES, remaining);
      const buffer = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        return readFailure('too_large');
      }
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    return { ok: true, bytes: Buffer.concat(chunks, totalBytes) };
  } catch (cause) {
    return readFailure('read_failed', errnoCode(cause));
  } finally {
    if (handle !== undefined) {
      await handle.close();
    }
  }
}

export function readFileBoundedSync(filePath: string, maxBytes: number): ReadFileResult {
  let fd: number | undefined;
  try {
    try {
      fd = openSync(filePath, 'r');
    } catch (cause) {
      const code = errnoCode(cause);
      if (code === 'ENOENT') {
        return readFailure('not_found');
      }
      return readFailure('read_failed', code);
    }

    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      return readFailure('not_file');
    }
    if (stat.size > maxBytes) {
      return readFailure('too_large');
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const remaining = maxBytes + 1 - totalBytes;
      const toRead = Math.min(READ_CHUNK_BYTES, remaining);
      const buffer = Buffer.allocUnsafe(toRead);
      const bytesRead = readSync(fd, buffer, 0, toRead, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        return readFailure('too_large');
      }
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    return { ok: true, bytes: Buffer.concat(chunks, totalBytes) };
  } catch (cause) {
    return readFailure('read_failed', errnoCode(cause));
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

export async function writeFileAtomicBytes(
  filePath: string,
  payload: Buffer,
  fallbackLabel: string,
): Promise<WriteFileResult> {
  const label = safeFileLabel(filePath, fallbackLabel);
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${label}.${randomBytes(8).toString('hex')}.tmp`);
  let tempCreated = false;
  let handle: FileHandle | undefined;

  try {
    handle = await open(tempPath, 'wx', 0o644);
    tempCreated = true;
    await handle.writeFile(payload);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, filePath);
    tempCreated = false;
    return { ok: true };
  } catch (cause) {
    return writeFailure(errnoCode(cause));
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // Ignore close error during cleanup.
      }
    }
    if (tempCreated) {
      try {
        await unlink(tempPath);
      } catch {
        // Best-effort temp cleanup after a failed write or rename.
      }
    }
  }
}

export function writeFileAtomicBytesSync(
  filePath: string,
  payload: Buffer,
  fallbackLabel: string,
): WriteFileResult {
  const label = safeFileLabel(filePath, fallbackLabel);
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${label}.${randomBytes(8).toString('hex')}.tmp`);
  let tempCreated = false;
  let fd: number | undefined;

  try {
    fd = openSync(tempPath, 'wx', 0o644);
    tempCreated = true;
    let offset = 0;
    while (offset < payload.length) {
      offset += writeSync(fd, payload, offset, payload.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tempPath, filePath);
    tempCreated = false;
    return { ok: true };
  } catch (cause) {
    return writeFailure(errnoCode(cause));
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error during cleanup.
      }
    }
    if (tempCreated) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Best-effort temp cleanup after a failed write or rename.
      }
    }
  }
}

export function writeFileExclusiveAtomicBytesSync(
  filePath: string,
  payload: Buffer,
  fallbackLabel: string,
): WriteFileResult {
  const label = safeFileLabel(filePath, fallbackLabel);
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${label}.${randomBytes(8).toString('hex')}.tmp`);
  let tempCreated = false;
  let fd: number | undefined;

  try {
    fd = openSync(tempPath, 'wx', 0o644);
    tempCreated = true;
    let offset = 0;
    while (offset < payload.length) {
      offset += writeSync(fd, payload, offset, payload.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    linkSync(tempPath, filePath);
    return { ok: true };
  } catch (cause) {
    return writeFailure(errnoCode(cause));
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error during cleanup.
      }
    }
    if (tempCreated) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Best-effort temp cleanup after a failed write or link.
      }
    }
  }
}

export function removeFileSync(filePath: string): WriteFileResult {
  try {
    unlinkSync(filePath);
    return { ok: true };
  } catch (cause) {
    const code = errnoCode(cause);
    if (code === 'ENOENT') {
      return { ok: true };
    }
    return writeFailure(code);
  }
}
