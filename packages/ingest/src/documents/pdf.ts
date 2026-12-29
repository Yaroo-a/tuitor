import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { DocumentError, throwIfAborted, type DocumentErrorCode } from './errors.js';
import { PDF_WORKER_SOURCE } from './pdf-worker-source.js';
import type { DocumentLimits } from './types.js';

const MEMORY_SAMPLE_MS = 10;

type WorkerReply =
  | { type: 'ready' }
  | { type: 'page'; text: string | null }
  | { type: 'done' }
  | { type: 'error'; code: DocumentErrorCode };

const MESSAGES: Partial<Record<DocumentErrorCode, string>> = {
  encrypted: 'the PDF is password protected',
  corrupted: 'the PDF is damaged or is not a PDF',
  unavailable: 'the PDF or its reader could not be opened',
  too_many_pages: 'the PDF has too many pages',
  text_too_large: 'the PDF holds too much text',
};

/**
 * Raw text of every page in order; `null` marks a page that failed to parse. Local assets only:
 * pdf.js gets file paths for its worker, cMaps and fonts, never a URL.
 */
export function extractPdfPages(
  file: string,
  limits: DocumentLimits,
  options: { signal?: AbortSignal | undefined; pdfjsRoot?: string | undefined },
): Promise<(string | null)[]> {
  const { signal } = options;
  throwIfAborted(signal);
  const root =
    options.pdfjsRoot ?? dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const url = (name: string) => pathToFileURL(join(root, 'legacy', 'build', name)).href;

  // pdf.js insists on a trailing forward slash, also on Windows.
  const assets = (name: string) => `${join(root, name)}/`;

  return new Promise((resolve, reject) => {
    const worker = new Worker(PDF_WORKER_SOURCE, {
      eval: true,
      // Keep pdf.js console noise (which may quote the document) out of our output.
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: limits.workerHeapMb },
      workerData: {
        file,
        libUrl: url('pdf.mjs'),
        workerUrl: url('pdf.worker.mjs'),
        cMapDir: assets('cmaps'),
        fontDir: assets('standard_fonts'),
        maxPages: limits.maxPages,
        maxTextChars: limits.maxTextChars,
      },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const pages: (string | null)[] = [];
    // The thread's buffers are invisible to `resourceLimits`; this thread stays free to watch them.
    const ceiling = process.memoryUsage.rss() + limits.maxMemoryMb * 1024 * 1024;
    const watch = setInterval(() => {
      if (process.memoryUsage.rss() > ceiling) {
        fail('out_of_memory', 'the PDF needs too much memory');
      }
    }, MEMORY_SAMPLE_MS);
    let settled = false;
    let ready = false;
    const broken = (): DocumentErrorCode => (ready ? 'corrupted' : 'unavailable');

    const finish = (error?: DocumentError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener('abort', onAbort);
      void worker.terminate().then(
        () => (error ? reject(error) : resolve(pages)),
        () => (error ? reject(error) : resolve(pages)),
      );
    };
    const fail = (code: DocumentErrorCode, message = MESSAGES[code] ?? code, cause?: unknown) =>
      finish(new DocumentError(code, message, { cause }));
    const onAbort = (): void => fail('cancelled', 'processing was cancelled');
    const timer = setTimeout(
      () => fail('timeout', 'reading the PDF took too long'),
      limits.timeoutMs,
    );
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.on('message', (reply: WorkerReply) => {
      if (reply.type === 'ready') ready = true;
      else if (reply.type === 'page') pages.push(reply.text);
      else if (reply.type === 'done') finish();
      else fail(reply.code);
    });
    worker.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') {
        fail('out_of_memory', 'the PDF needs too much memory', error);
      } else {
        fail(broken(), undefined, error);
      }
    });
    worker.on('exit', () => fail(broken()));
  });
}
