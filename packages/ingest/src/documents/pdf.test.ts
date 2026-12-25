import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentErrorCode } from './errors.js';
import { processDocument } from './process.js';
import { makePdf } from './test-fixtures.js';
import type { ProcessDocumentOptions } from './types.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ingest-pdf-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function file(name: string, content: Buffer | string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

const failsWith = (path: string, code: DocumentErrorCode, options?: ProcessDocumentOptions) =>
  expect(processDocument(path, options)).rejects.toMatchObject({ name: 'DocumentError', code });

describe('PDF text', () => {
  it('returns Cyrillic text page by page, numbered from 1', async () => {
    const path = await file(
      'lecture.pdf',
      makePdf([['Мультиплікатор видатків', 'Попит і пропозиція'], ['Gross domestic product']]),
    );
    const before = await readFile(path);
    const { mtimeMs } = await stat(path);

    const result = await processDocument(path);

    expect(result).toEqual({
      format: 'pdf',
      status: 'ok',
      source: 'pdf',
      warnings: [],
      pages: [
        { number: 1, text: 'Мультиплікатор видатків\nПопит і пропозиція', hasText: true },
        { number: 2, text: 'Gross domestic product', hasText: true },
      ],
    });
    expect(await readFile(path)).toEqual(before);
    expect((await stat(path)).mtimeMs).toBe(mtimeMs);
  });

  it('makes ligatures, decomposed letters and broken words searchable', async () => {
    const path = await file(
      'messy.pdf',
      makePdf([
        ['e\uFB03cient \uFB01rm', 'краі\u0308на муль-', 'типлікатор соціально-', 'економічний'],
        ['соціально-економічний'],
      ]),
    );
    const [first] = (await processDocument(path)).pages;
    expect(first!.text).toContain('efficient firm');
    expect(first!.text).toContain('країна мультиплікатор');
    expect(first!.text).toContain('соціально-економічний');
    expect(first!.text).toBe(first!.text.normalize('NFC'));
  });

  it('marks a scan as having no text instead of treating it as processed', async () => {
    const result = await processDocument(await file('scan.pdf', makePdf([null, null])));
    expect(result.status).toBe('no_text');
    expect(result.pages.map((p) => p.hasText)).toEqual([false, false]);
    expect(result.warnings.map((w) => w.code)).toEqual(['no_text']);
  });

  it('lists the pages without text of a partly scanned file', async () => {
    const path = await file('mixed.pdf', makePdf([['Intro'], null, ['12']]));
    const result = await processDocument(path);
    expect(result.status).toBe('ok');
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'pages_without_text', pages: [2, 3] }),
    ]);
  });

  it('drops glyphs that have no text mapping and says so', async () => {
    const path = await file('glyphs.pdf', makePdf([['ok\uE001\uE002']]));
    const result = await processDocument(path);
    expect(result.pages[0]!.text).toBe('ok');
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'unreadable_glyphs', pages: [1] }),
    ]);
  });

  it('reads a PDF with JavaScript without running it', async () => {
    const path = await file(
      'js.pdf',
      makePdf([['Text']], { javascript: 'app.alert\\(1\\); while\\(1\\){}' }),
    );
    await expect(processDocument(path)).resolves.toMatchObject({ status: 'ok' });
  });

  it('reports bad files with typed errors', async () => {
    const good = makePdf([['text']]);
    await failsWith(await file('locked.pdf', makePdf([['x']], { encrypted: true })), 'encrypted');
    await failsWith(await file('noise.pdf', 'this is not a PDF'), 'corrupted');
    await failsWith(await file('cut.pdf', good.subarray(0, 40)), 'corrupted');
    await failsWith(await file('empty.pdf', ''), 'empty_file');
    await failsWith(await file('notes.key', 'x'), 'unsupported_type');
    await failsWith(join(dir, 'missing.pdf'), 'not_found');
  });

  it('enforces the limits', async () => {
    const path = await file('three.pdf', makePdf([['a'], ['b'], ['c']]));
    await failsWith(path, 'too_many_pages', { limits: { maxPages: 2 } });
    await failsWith(path, 'file_too_large', { limits: { maxFileBytes: 10 } });
    await failsWith(path, 'text_too_large', { limits: { maxTextChars: 2 } });
    await failsWith(path, 'timeout', { limits: { timeoutMs: 1 } });
    await failsWith(path, 'invalid_options', { limits: { timeoutMs: 0 } });
  });

  it('can be cancelled before and during the work', async () => {
    const path = await file('long.pdf', makePdf(Array.from({ length: 300 }, () => ['page'])));
    await failsWith(path, 'cancelled', { signal: AbortSignal.abort() });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 5);
    await failsWith(path, 'cancelled', { signal: controller.signal });
  });
});
