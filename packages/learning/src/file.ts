// Reading, validating, and atomically saving `<library>/<course>/concepts.json` (LEARN-01).
// Error messages never contain absolute paths.
import { ConceptsFile } from '@tutor/contracts';
import {
  mapZodIssues,
  readFileBounded,
  resolveMaxBytes,
  safeFileLabel,
  writeFileAtomicBytes,
} from './file-io.internal.js';
import { buildConceptGraph, type ConceptGraph } from './graph.js';
import { ConceptGraphError, formatValidationIssues, isConceptGraphError } from './types.js';

/** Default maximum allowed size for `concepts.json` (5 MiB). */
export const DEFAULT_MAX_CONCEPTS_FILE_BYTES = 5 * 1024 * 1024;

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
  const label = safeFileLabel(filePath, 'concepts.json');
  const maxBytes = resolveMaxBytes(options.maxBytes, DEFAULT_MAX_CONCEPTS_FILE_BYTES);

  const readResult = await readFileBounded(filePath, maxBytes);
  if (!readResult.ok) {
    if (readResult.reason === 'not_found') {
      return failure(
        new ConceptGraphError('not_found', `Concepts file "${label}" does not exist.`),
      );
    }
    if (readResult.reason === 'not_file') {
      return failure(
        new ConceptGraphError('read_failed', `Concepts file "${label}" is not a file.`),
      );
    }
    if (readResult.reason === 'too_large') {
      return failure(
        new ConceptGraphError(
          'too_large',
          `Concepts file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
        ),
      );
    }
    return failure(
      new ConceptGraphError(
        'read_failed',
        readResult.code !== undefined
          ? `Cannot read concepts file "${label}" (${readResult.code}).`
          : `Cannot read concepts file "${label}".`,
      ),
    );
  }
  const text = readResult.bytes.toString('utf8');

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
  const label = safeFileLabel(filePath, 'concepts.json');
  const maxBytes = resolveMaxBytes(options.maxBytes, DEFAULT_MAX_CONCEPTS_FILE_BYTES);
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

  const payload = Buffer.from(`${JSON.stringify(file, null, 2)}\n`, 'utf8');
  if (payload.length > maxBytes) {
    throw new ConceptGraphError(
      'too_large',
      `Concepts file "${label}" exceeds maximum size of ${String(maxBytes)} bytes.`,
    );
  }

  const writeResult = await writeFileAtomicBytes(filePath, payload, 'concepts.json');
  if (!writeResult.ok) {
    throw new ConceptGraphError(
      'write_failed',
      writeResult.code !== undefined
        ? `Cannot save concepts file "${label}" (${writeResult.code}).`
        : `Cannot save concepts file "${label}".`,
    );
  }
  return file;
}
