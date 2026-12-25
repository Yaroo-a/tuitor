// Reading, validating, and atomically saving `<library>/<course>/concepts.json` (LEARN-01).
// Error messages never contain absolute paths.
import { randomBytes } from 'node:crypto';
import { open, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { ConceptsFile } from '@tutor/contracts';
import { buildConceptGraph, type ConceptGraph } from './graph.js';
import {
  ConceptGraphError,
  formatValidationIssues,
  isConceptGraphError,
  type ValidationIssue,
} from './types.js';

/** Default maximum allowed size for `concepts.json` (5 MiB). */
export const DEFAULT_MAX_CONCEPTS_FILE_BYTES = 5 * 1024 * 1024;

const READ_CHUNK_BYTES = 64 * 1024;
const MAX_VALIDATION_ISSUES = 50;

function mapZodIssues(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): readonly ValidationIssue[] {
  return issues.slice(0, MAX_VALIDATION_ISSUES).map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

export interface LoadConceptsFileOptions {
  /** Expected course id; when provided and different, loading fails with `course_mismatch`. */
  readonly expectedCourseId?: string | undefined;
  /** Maximum file size in bytes. Defaults to `DEFAULT_MAX_CONCEPTS_FILE_BYTES` (5 MiB). */
  readonly maxBytes?: number | undefined;
}

export interface SaveConceptsFileOptions {
  /** Expected course id; when provided and different, saving throws `course_mismatch`. */
  readonly expectedCourseId?: string | undefined;
  /** Maximum serialized size in bytes. Defaults to `DEFAULT_MAX_CONCEPTS_FILE_BYTES` (5 MiB). */
  readonly maxBytes?: number | undefined;
}

export type LoadConceptsFileResult =
  | {
      readonly ok: true;
      readonly file: ConceptsFile;
      readonly graph: ConceptGraph;
    }
  | {
      readonly ok: false;
      readonly error: ConceptGraphError;
    };

function safeFileLabel(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'));
  return base === '' || base === '.' || base === '..' ? 'concepts.json' : base;
}

function resolveMaxBytes(maxBytes: number | undefined): number {
  const resolved = maxBytes ?? DEFAULT_MAX_CONCEPTS_FILE_BYTES;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new RangeError('maxBytes must be a non-negative integer');
  }
  return resolved;
}

function errnoCode(cause: unknown): string | undefined {
  if (typeof cause === 'object' && cause !== null && 'code' in cause) {
    const code = cause.code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isConceptGraph(value: ConceptsFile | ConceptGraph): value is ConceptGraph {
  return 'toConceptsFile' in value && typeof value.toConceptsFile === 'function';
}

function failure(error: ConceptGraphError): LoadConceptsFileResult {
  return { ok: false, error };
}

/**
 * Loads, size-limits, parses, validates, and builds a `ConceptGraph` from `filePath`.
 * Returns a discriminated union; error messages never include absolute paths.
 */
export async function loadConceptsFile(
  filePath: string,
  options: LoadConceptsFileOptions = {},
): Promise<LoadConceptsFileResult> {
  const label = safeFileLabel(filePath);
  const maxBytes = resolveMaxBytes(options.maxBytes);

  let handle: FileHandle | undefined;
  let text: string;
  try {
    try {
      handle = await open(filePath, 'r');
    } catch (cause) {
      const code = errnoCode(cause);
      if (code === 'ENOENT') {
        return failure(
          new ConceptGraphError('not_found', `Concepts file "${label}" does not exist.`),
        );
      }
      return failure(
        new ConceptGraphError(
          'read_failed',
          code !== undefined
            ? `Cannot read concepts file "${label}" (${code}).`
            : `Cannot read concepts file "${label}".`,
        ),
      );
    }

    const stat = await handle.stat();
    if (!stat.isFile()) {
      return failure(
        new ConceptGraphError('read_failed', `Concepts file "${label}" is not a file.`),
      );
    }
    if (stat.size > maxBytes) {
      return failure(
        new ConceptGraphError(
          'too_large',
          `Concepts file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
        ),
      );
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
        return failure(
          new ConceptGraphError(
            'too_large',
            `Concepts file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
          ),
        );
      }
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    text = Buffer.concat(chunks, totalBytes).toString('utf8');
  } catch (cause) {
    const code = errnoCode(cause);
    return failure(
      new ConceptGraphError(
        'read_failed',
        code !== undefined
          ? `Cannot read concepts file "${label}" (${code}).`
          : `Cannot read concepts file "${label}".`,
      ),
    );
  } finally {
    if (handle !== undefined) {
      await handle.close();
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failure(
      new ConceptGraphError('invalid_json', `Concepts file "${label}" is not valid JSON.`),
    );
  }

  const validation = ConceptsFile.safeParse(parsed);
  if (!validation.success) {
    const issues = mapZodIssues(validation.error.issues);
    return failure(
      new ConceptGraphError(
        'invalid_schema',
        `Concepts file "${label}" failed validation: ${formatValidationIssues(issues)}`,
        { issues },
      ),
    );
  }

  const file = validation.data;
  if (options.expectedCourseId !== undefined && file.courseId !== options.expectedCourseId) {
    return failure(
      new ConceptGraphError(
        'course_mismatch',
        `Concepts file "${label}" belongs to course "${file.courseId}", expected "${options.expectedCourseId}".`,
        {
          expectedCourseId: options.expectedCourseId,
          actualCourseId: file.courseId,
        },
      ),
    );
  }

  let graph: ConceptGraph;
  try {
    graph = buildConceptGraph(file);
  } catch (cause) {
    if (isConceptGraphError(cause)) {
      return failure(cause);
    }
    throw cause;
  }

  return { ok: true, file, graph };
}

/**
 * Validates and atomically writes `concepts.json` (temp file in the same directory + fsync +
 * rename, with best-effort temp cleanup on failure). Returns the validated `ConceptsFile`.
 */
export async function saveConceptsFile(
  filePath: string,
  data: ConceptsFile | ConceptGraph,
  options: SaveConceptsFileOptions = {},
): Promise<ConceptsFile> {
  const label = safeFileLabel(filePath);
  const maxBytes = resolveMaxBytes(options.maxBytes);
  const raw = isConceptGraph(data) ? data.toConceptsFile() : data;

  const validation = ConceptsFile.safeParse(raw);
  if (!validation.success) {
    const issues = mapZodIssues(validation.error.issues);
    throw new ConceptGraphError(
      'invalid_schema',
      `Concepts file "${label}" failed validation: ${formatValidationIssues(issues)}`,
      { issues },
    );
  }

  const file = validation.data;
  if (options.expectedCourseId !== undefined && file.courseId !== options.expectedCourseId) {
    throw new ConceptGraphError(
      'course_mismatch',
      `Concepts file "${label}" belongs to course "${file.courseId}", expected "${options.expectedCourseId}".`,
      {
        expectedCourseId: options.expectedCourseId,
        actualCourseId: file.courseId,
      },
    );
  }

  // Ensures cycles cannot be persisted to disk.
  buildConceptGraph(file);

  const payload = `${JSON.stringify(file, null, 2)}\n`;
  if (Buffer.byteLength(payload, 'utf8') > maxBytes) {
    throw new ConceptGraphError(
      'too_large',
      `Concepts file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
    );
  }

  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.${label}.${randomBytes(8).toString('hex')}.tmp`);
  let tempCreated = false;
  let handle: FileHandle | undefined;

  try {
    handle = await open(tempPath, 'wx', 0o644);
    tempCreated = true;
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, filePath);
    tempCreated = false;
    return file;
  } catch (cause) {
    const code = errnoCode(cause);
    throw new ConceptGraphError(
      'write_failed',
      code !== undefined
        ? `Cannot save concepts file "${label}" (${code}).`
        : `Cannot save concepts file "${label}".`,
    );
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
