import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Budget } from './budget.js';
import { DocumentError, throwIfAborted } from './errors.js';
import { convertToPdf, findLibreOffice } from './libreoffice.js';
import { extractPdfPages } from './pdf.js';
import { readPresentation } from './pptx.js';
import { cleanText, dehyphenate, hasSearchableText, type CleanedText } from './text.js';
import {
  DEFAULT_LIMITS,
  type DocumentLimits,
  type DocumentWarning,
  type ProcessDocumentOptions,
  type ProcessedDocument,
} from './types.js';

const FORMATS: Record<string, ProcessedDocument['format']> = {
  '.pdf': 'pdf',
  '.pptx': 'pptx',
  '.pptm': 'pptx',
};

/** Whether `processDocument` accepts this file name. */
export function isSupportedDocument(path: string): boolean {
  return Object.hasOwn(FORMATS, extname(path).toLowerCase());
}

function resolveLimits(overrides: Partial<DocumentLimits> | undefined): DocumentLimits {
  const limits: DocumentLimits = { ...DEFAULT_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2 ** 31 - 1) {
      throw new DocumentError('invalid_options', `limit ${name} must be a positive integer`);
    }
  }
  return limits;
}

/** Clean the raw page texts and describe what is missing from them. */
async function buildResult(
  format: ProcessedDocument['format'],
  source: ProcessedDocument['source'],
  raw: readonly (string | null)[],
  warnings: DocumentWarning[],
  budget: Budget,
): Promise<ProcessedDocument> {
  const cleaned: CleanedText[] = [];
  for (const text of raw) {
    await budget.breathe();
    cleaned.push(cleanText(text ?? ''));
  }
  const texts = await dehyphenate(
    cleaned.map((page) => page.text),
    () => budget.breathe(),
  );
  const pages = texts.map((text, index) => ({
    number: index + 1,
    text,
    hasText: hasSearchableText(text),
  }));
  const warnPages = (
    code: DocumentWarning['code'],
    message: string,
    matches: (index: number) => boolean,
  ) => {
    const numbers = pages.filter((_, i) => matches(i)).map((page) => page.number);
    if (numbers.length > 0) warnings.push({ code, message, pages: numbers });
  };
  warnPages('pages_failed', 'some pages could not be read', (i) => raw[i] === null);
  warnPages('unreadable_glyphs', 'some characters have no text mapping', (i) => {
    return cleaned[i]!.unreadable > 0;
  });
  const status = pages.some((page) => page.hasText) ? 'ok' : 'no_text';
  if (status === 'no_text') {
    warnings.push({ code: 'no_text', message: 'no text found (a scan or pictures only)' });
  } else {
    warnPages('pages_without_text', 'some pages have no text', (i) => !pages[i]!.hasText);
  }
  return { format, status, source, pages, warnings };
}

async function readPdf(
  path: string,
  limits: DocumentLimits,
  options: ProcessDocumentOptions,
): Promise<(string | null)[]> {
  const raw = await extractPdfPages(path, limits, options);
  if (raw.length === 0 || raw.every((page) => page === null)) {
    throw new DocumentError('corrupted', 'no page of the PDF could be read');
  }
  return raw;
}

/** Copy next to the target first, so a reader never sees half a file. */
async function publish(from: string, to: string, signal: AbortSignal | undefined): Promise<void> {
  const partial = `${to}.${randomUUID()}.partial`;
  try {
    await copyFile(from, partial);
    throwIfAborted(signal);
    await rename(partial, to);
  } catch (cause) {
    if (cause instanceof DocumentError) throw cause;
    throw new DocumentError('output_failed', 'the converted PDF could not be saved', { cause });
  } finally {
    await rm(partial, { force: true });
  }
}

async function processPresentation(
  path: string,
  limits: DocumentLimits,
  options: ProcessDocumentOptions,
): Promise<ProcessedDocument> {
  const { signal, pdfOutputPath } = options;
  const presentation = await readPresentation(await readFile(path), limits, signal);
  const warnings: DocumentWarning[] = [];
  if (presentation.hiddenSlides > 0) {
    warnings.push({ code: 'hidden_slides_skipped', message: 'hidden slides were skipped' });
  }
  if (presentation.hasMacros) {
    warnings.push({ code: 'macros_ignored', message: 'macros are never run' });
  }
  const textOnly = (warning: DocumentWarning) =>
    buildResult(
      'pptx',
      'slides-xml',
      presentation.slides,
      [...warnings, warning],
      new Budget(signal, limits.timeoutMs),
    );

  const office = await findLibreOffice(options.libreOffice);
  if (!office) {
    return textOnly({
      code: 'libreoffice_missing',
      message: 'install LibreOffice to see the slides; only their text was read',
    });
  }
  const workDir = await mkdtemp(join(options.tmpRoot ?? tmpdir(), 'tutor-ingest-'));
  try {
    const input = join(workDir, 'input.pptx');
    await writeFile(input, presentation.safeCopy());
    const converted = await convertToPdf(office, input, workDir, limits.convertTimeoutMs, signal);
    if ('failure' in converted) {
      return textOnly({
        code: `libreoffice_${converted.failure}`,
        message: 'LibreOffice could not convert the file; only the slide text was read',
      });
    }
    if (presentation.removedLinks) {
      warnings.push({
        code: 'external_links_removed',
        message: 'linked content outside the file was not loaded',
      });
    }
    const raw = await readPdf(converted.pdf, limits, options);
    const budget = new Budget(signal, limits.timeoutMs);
    const result = await buildResult('pptx', 'libreoffice', raw, warnings, budget);
    if (pdfOutputPath !== undefined) {
      await publish(converted.pdf, pdfOutputPath, signal);
      result.pdfPath = pdfOutputPath;
    }
    return result;
  } finally {
    await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Extract the text of a PDF or presentation, page by page. The source file is only read.
 * Expected failures are `DocumentError`s; a file without any text returns `status: 'no_text'`.
 */
export async function processDocument(
  path: string,
  options: ProcessDocumentOptions = {},
): Promise<ProcessedDocument> {
  // Whatever was going on when the caller aborted, the answer is `cancelled`.
  try {
    const result = await processFile(path, options);
    throwIfAborted(options.signal);
    return result;
  } catch (error) {
    throwIfAborted(options.signal);
    throw error;
  }
}

async function processFile(
  path: string,
  options: ProcessDocumentOptions,
): Promise<ProcessedDocument> {
  const limits = resolveLimits(options.limits);
  throwIfAborted(options.signal);
  const format = isSupportedDocument(path) ? FORMATS[extname(path).toLowerCase()] : undefined;
  if (!format) throw new DocumentError('unsupported_type', 'only PDF, PPTX and PPTM are supported');
  if (
    options.pdfOutputPath !== undefined &&
    (extname(options.pdfOutputPath).toLowerCase() !== '.pdf' ||
      resolve(options.pdfOutputPath) === resolve(path))
  ) {
    throw new DocumentError('invalid_options', 'pdfOutputPath must be another .pdf file');
  }

  const info = await stat(path).catch((cause: unknown) => {
    throw new DocumentError('not_found', 'the file cannot be read', { cause });
  });
  if (!info.isFile()) throw new DocumentError('not_found', 'not a regular file');
  if (info.size === 0) throw new DocumentError('empty_file', 'the file is empty');
  if (info.size > limits.maxFileBytes) {
    throw new DocumentError('file_too_large', 'the file is too large');
  }

  if (format === 'pptx') return processPresentation(path, limits, options);
  const raw = await readPdf(path, limits, options);
  return buildResult('pdf', 'pdf', raw, [], new Budget(options.signal, limits.timeoutMs));
}
