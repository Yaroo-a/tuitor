import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DocumentErrorCode } from './errors.js';
import { Budget } from './budget.js';
import { findLibreOffice } from './libreoffice.js';
import { processDocument } from './process.js';
import { deflatedEntry, makePdf, makePptx, type SlideFixture } from './test-fixtures.js';
import type { ProcessDocumentOptions } from './types.js';
import { readZip, storedEntry, unpackEntry, writeZip } from './zip.js';

const FAKE = fileURLToPath(new URL('./fake-libreoffice.test-helper.mjs', import.meta.url));
const HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

let dir: string;
let tmpRoot: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ingest-pptx-test-'));
  tmpRoot = await mkdtemp(join(dir, 'tmp-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function file(name: string, content: Buffer | string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

/** Show order 3, 1, 10 differs from the file numbering. */
const SLIDES: SlideFixture[] = [
  { file: 3, paragraphs: [['Перший: ', 'мульти', 'плікатор'], ['AT&amp;T &#x2014; ok']] },
  { file: 1, paragraphs: [['Другий']] },
  { file: 10, paragraphs: [['Третій']] },
];
const TEXTS = ['Перший: мультиплікатор\nAT&T — ok', 'Другий', 'Третій'];

async function fake(mode: 'ok' | 'error' | 'silent' | 'hang', pages = [['rendered']]) {
  const pdf = await file('fake-output.pdf', makePdf(pages));
  const log = join(dir, 'soffice.json');
  return {
    log,
    libreOffice: { command: process.execPath, args: [FAKE, mode, pdf, log] },
  };
}

interface FakeLog {
  args: string[];
  input: string;
  settings: string;
  hasSecret: boolean;
}
const readLog = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as FakeLog;

const failsWith = (path: string, code: DocumentErrorCode, options?: ProcessDocumentOptions) =>
  expect(processDocument(path, options)).rejects.toMatchObject({ name: 'DocumentError', code });

describe('presentation without LibreOffice', () => {
  it('reads the slide text in show order and hints to install it', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    const result = await processDocument(path, { libreOffice: null });
    expect(result.source).toBe('slides-xml');
    expect(result.status).toBe('ok');
    expect(result.pages.map((p) => [p.number, p.text])).toEqual(TEXTS.map((t, i) => [i + 1, t]));
    expect(result.warnings.map((w) => w.code)).toEqual(['libreoffice_missing']);
  });

  it('treats a configured path that does not exist as missing', async () => {
    const path = await file('talk.pptm', makePptx(SLIDES));
    const result = await processDocument(path, { libreOffice: join(dir, 'nope', 'soffice') });
    expect(result.warnings.map((w) => w.code)).toEqual(['libreoffice_missing']);
  });

  it('skips hidden slides and marks picture-only decks', async () => {
    const path = await file(
      'pictures.pptx',
      makePptx([
        { file: 1, paragraphs: [] },
        { file: 2, paragraphs: [['secret']], hidden: true },
      ]),
    );
    const result = await processDocument(path, { libreOffice: null });
    expect(result.status).toBe('no_text');
    expect(result.pages).toEqual([{ number: 1, text: '', hasText: false }]);
    expect(result.warnings.map((w) => w.code)).toEqual([
      'hidden_slides_skipped',
      'libreoffice_missing',
      'no_text',
    ]);
  });
});

describe('presentation through LibreOffice', () => {
  it('takes the pages from the converted PDF and keeps it where asked', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    const before = await readFile(path);
    const { libreOffice, log } = await fake('ok', [['один'], ['два'], ['три']]);
    const pdfOutputPath = join(dir, 'talk.pdf');
    process.env['TUTOR_TEST_SECRET'] = 'x';

    const result = await processDocument(path, { libreOffice, pdfOutputPath, tmpRoot }).finally(
      () => delete process.env['TUTOR_TEST_SECRET'],
    );

    expect(result).toMatchObject({ source: 'libreoffice', status: 'ok', warnings: [] });
    expect(result.pages.map((p) => p.text)).toEqual(['один', 'два', 'три']);
    expect(result.pdfPath).toBe(pdfOutputPath);
    expect((await readFile(pdfOutputPath)).subarray(0, 5).toString()).toBe('%PDF-');

    const run = await readLog(log);
    expect(run.args).toContain('--headless');
    expect(run.args[0]).toMatch(/^-env:UserInstallation=file:\/\//);
    expect(run.settings).toContain('DisableMacrosExecution');
    expect(run.settings).toContain('BlockUntrustedRefererLinks');
    expect(run.hasSecret).toBe(false);
    expect(await readdir(tmpRoot)).toEqual([]);
    expect(await readFile(path)).toEqual(before);
  });

  it('hands over a copy without macros and without links out of the file', async () => {
    const rels =
      `<Relationship Id="rId1" Type="${IMAGE}" Target="file:///etc/passwd" TargetMode="External"/>` +
      `<Relationship Id="rId2" Type='${IMAGE}' Target='http://host.invalid/a.png' TargetMode='&#69;xternal'/>` +
      `<Relationship Id="rId3" Type="${HYPERLINK}" Target="https://host.invalid/" TargetMode="External"/>`;
    const path = await file(
      'linked.pptm',
      makePptx(
        [{ file: 1, paragraphs: [['text']], rels }],
        [storedEntry('ppt/vbaProject.bin', Buffer.from('MACRO'))],
      ),
    );
    const { libreOffice, log } = await fake('ok');

    const result = await processDocument(path, { libreOffice, tmpRoot });

    expect(result.warnings.map((w) => w.code)).toEqual([
      'macros_ignored',
      'external_links_removed',
    ]);
    const copy = readZip(Buffer.from((await readLog(log)).input, 'base64'), 100);
    const part = async (name: string) =>
      (await unpackEntry(copy.get(name)!, 10_000, new Budget(undefined, 60_000))).toString();
    const written = await part('ppt/slides/_rels/slide1.xml.rels');
    expect(written).not.toContain('passwd');
    expect(written).not.toContain('a.png');
    expect(written).toContain('https://host.invalid/');
    expect(await part('ppt/vbaProject.bin')).toBe('');
  });

  it.each(['error', 'silent'] as const)('falls back to the slide text (%s)', async (mode) => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    const { libreOffice } = await fake(mode);
    const pdfOutputPath = join(dir, 'talk.pdf');
    const result = await processDocument(path, { libreOffice, pdfOutputPath, tmpRoot });
    expect(result.source).toBe('slides-xml');
    expect(result.pages.map((p) => p.text)).toEqual(TEXTS);
    expect(result.warnings.map((w) => w.code)).toEqual(['libreoffice_failed']);
    expect(result.pdfPath).toBeUndefined();
    await expect(readFile(pdfOutputPath)).rejects.toThrow();
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const waitFor = async (check: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 200; i += 1) {
      if (await check()) return true;
      await new Promise((done) => setTimeout(done, 50));
    }
    return false;
  };

  it('kills a hung conversion with its children after the timeout', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    const { libreOffice, log } = await fake('hang');
    const result = await processDocument(path, {
      libreOffice,
      tmpRoot,
      limits: { convertTimeoutMs: 2000 },
    });
    expect(result.warnings.map((w) => w.code)).toEqual(['libreoffice_timeout']);
    const pid = Number(await readFile(`${log}.pid`, 'utf8'));
    expect(await waitFor(() => !alive(pid))).toBe(true);
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  it('cancels a running conversion and cleans up', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    const { libreOffice, log } = await fake('hang');
    const controller = new AbortController();
    const running = failsWith(path, 'cancelled', {
      libreOffice,
      tmpRoot,
      signal: controller.signal,
    });
    expect(await waitFor(() => readFile(`${log}.pid`).then(Boolean, () => false))).toBe(true);
    controller.abort();
    await running;
    expect(await readdir(tmpRoot)).toEqual([]);
  });

  it('refuses to write the converted PDF over the source', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    await failsWith(path, 'invalid_options', { pdfOutputPath: path });
  });
});

describe('untrusted presentations', () => {
  const options = { libreOffice: null };

  it('stops a zip bomb, whatever its header claims', async () => {
    const bomb = deflatedEntry('ppt/media/bomb.bin', Buffer.alloc(8 * 1024 * 1024));
    const honest = await file('bomb.pptx', makePptx(SLIDES, [bomb]));
    const lying = await file('lying.pptx', makePptx(SLIDES, [{ ...bomb, size: 100 }]));
    const limits = { maxUnpackedBytes: 1024 * 1024 };
    await failsWith(honest, 'unpacked_too_large', { ...options, limits });
    await failsWith(lying, 'unpacked_too_large', { ...options, limits });
  });

  it('enforces slide and part limits', async () => {
    const path = await file('talk.pptx', makePptx(SLIDES));
    await failsWith(path, 'too_many_pages', { ...options, limits: { maxPages: 2 } });
    await failsWith(path, 'unpacked_too_large', { ...options, limits: { maxZipEntries: 2 } });
  });

  it('reports bad packages with typed errors', async () => {
    const good = makePptx(SLIDES);
    const ole = Buffer.from('d0cf11e0a1b11ae1'.padEnd(64, '0'), 'hex');
    await failsWith(await file('locked.pptx', ole), 'encrypted', options);
    await failsWith(await file('noise.pptx', 'not a zip'), 'corrupted', options);
    await failsWith(await file('cut.pptx', good.subarray(0, 100)), 'corrupted', options);
    const other = writeZip([storedEntry('word/document.xml', Buffer.from('<w/>'))]);
    await failsWith(await file('word.pptx', other), 'corrupted', options);
    const damaged = Buffer.from(good);
    damaged.fill(0xff, good.indexOf('ppt/presentation.xml') + 20, good.indexOf('ppt/_rels'));
    await failsWith(await file('damaged.pptx', damaged), 'corrupted', options);
  });

  it('never uses entry names as paths', async () => {
    const path = await file(
      'slip.pptx',
      makePptx(SLIDES, [storedEntry('../../escape.txt', Buffer.from('x'))]),
    );
    const { libreOffice } = await fake('ok');
    await processDocument(path, { libreOffice, tmpRoot });
    expect(await readdir(tmpRoot)).toEqual([]);
    expect(await readdir(dir)).not.toContain('escape.txt');
  });
});

describe('findLibreOffice', () => {
  it('uses the configured file or searches PATH', async () => {
    const name = process.platform === 'win32' ? 'soffice.exe' : 'soffice';
    const path = join(dir, name);
    await writeFile(path, '', { mode: 0o755 });
    expect(await findLibreOffice(path, {})).toEqual({ command: path });
    expect(await findLibreOffice(undefined, { PATH: dir })).toEqual({ command: path });
    expect(await findLibreOffice(undefined, { PATH: '.' })).toBeUndefined();
    expect(await findLibreOffice(null, { PATH: dir })).toBeUndefined();
  });
});
