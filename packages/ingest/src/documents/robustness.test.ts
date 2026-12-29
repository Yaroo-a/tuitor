// Hostile input: everything here must stay linear, cancellable and bounded.
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Budget } from './budget.js';
import { convertToPdf } from './libreoffice.js';
import { processDocument } from './process.js';
import { deflatedEntry, makePdf, makePptx } from './test-fixtures.js';
import { cleanText, dehyphenate } from './text.js';
import { scanXml } from './xml.js';
import { storedEntry, unpackEntry, writeZip, type ZipEntry } from './zip.js';

const FAKE = fileURLToPath(new URL('./fake-libreoffice.test-helper.mjs', import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ingest-hostile-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function file(name: string, content: Buffer | string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

async function fake(mode: 'ok' | 'hang', log = 'soffice.json') {
  const pdf = await file('fake-output.pdf', makePdf([['rendered']]));
  return {
    log: join(dir, log),
    office: { command: process.execPath, args: [FAKE, mode, pdf, join(dir, log)] },
  };
}

/** A deck whose only slide part is exactly `xml`. */
function deckWithSlide(xml: string): Buffer {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
  return writeZip([
    deflatedEntry(
      'ppt/presentation.xml',
      Buffer.from('<p><sldIdLst><sldId id="1" r:id="rId1"/></sldIdLst></p>'),
    ),
    deflatedEntry(
      'ppt/_rels/presentation.xml.rels',
      Buffer.from(
        `<Relationships><Relationship Id="rId1" Type="${rel}" Target="slides/slide1.xml"/></Relationships>`,
      ),
    ),
    deflatedEntry('ppt/slides/slide1.xml', Buffer.from(xml)),
  ]);
}

async function time(work: () => unknown): Promise<number> {
  const start = performance.now();
  await work();
  return performance.now() - start;
}

/** Linear work grows about 4x here and quadratic work 16x; the slack absorbs CI noise. */
async function expectLinear(n: number, work: (n: number) => unknown): Promise<void> {
  const small = await time(() => work(n));
  const large = await time(() => work(4 * n));
  expect(large).toBeLessThan(8 * small + 500);
}

const textOnly = { libreOffice: null };

describe('linear time', () => {
  it.each(['<!--', '<![CDATA[', '<?', '<', '<a x="', '<a '])(
    'rejects a flood of unterminated %s',
    async (opening) => {
      await expectLinear(12_500, async (n) => {
        const path = await file(`${n}.pptx`, deckWithSlide(opening.repeat(n)));
        await expect(processDocument(path, textOnly)).rejects.toMatchObject({ code: 'corrupted' });
      });
    },
    30_000,
  );

  it('dehyphenates a very long word', async () => {
    await expectLinear(25_000, (n) => dehyphenate(['a'.repeat(n)], () => Promise.resolve()));
  }, 60_000);

  it('cuts a flood of combining marks before normalizing', async () => {
    const flood = (n: number) => `a${'\u0301\u0316'.repeat(n)}`;
    await expectLinear(8_000, (n) => cleanText(flood(n)));
    expect(cleanText(flood(100)).text.length).toBeLessThanOrEqual(31);
  }, 60_000);

  it('handles long part names', async () => {
    const extra = Array.from({ length: 40 }, (_, i) =>
      storedEntry(`${'vbaProject'.repeat(6000)}${i}`, Buffer.alloc(0)),
    );
    const path = await file('names.pptx', makePptx([{ file: 1, paragraphs: [['a']] }], extra));
    expect(await time(() => processDocument(path, textOnly))).toBeLessThan(3000);
  }, 60_000);

  it('reads a slide listed many times only once', async () => {
    const slide = { file: 1, paragraphs: Array.from({ length: 10_000 }, () => ['']) };
    const path = await file('once.pptx', makePptx([slide]));
    const many = await file('many.pptx', makePptx(Array.from({ length: 600 }, () => slide)));
    const once = await time(() => processDocument(path, textOnly));
    expect(await time(() => processDocument(many, textOnly))).toBeLessThan(20 * once + 1000);
  }, 60_000);
});

describe('time budget of the slide reader', () => {
  const xml = '<a:t>x </a:t>'.repeat(600_000);
  const ignore = () => {};

  it('lets the event loop run, so that it can be cancelled', async () => {
    const controller = new AbortController();
    // Fires only if the scanner gives the event loop a turn before it is done.
    setImmediate(() => controller.abort());
    await expect(scanXml(xml, new Budget(controller.signal, 60_000), ignore)).rejects.toMatchObject(
      { code: 'cancelled' },
    );
  });

  it('has a time limit', async () => {
    const path = await file('big.pptx', deckWithSlide(xml));
    await expect(
      processDocument(path, { ...textOnly, limits: { timeoutMs: 20 } }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });
});

describe('cancelling a conversion', () => {
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) await Promise.resolve();
  };

  it('is not lost between the check and the start of the process', async () => {
    const { office, log } = await fake('ok');
    const controller = new AbortController();
    const input = await file('input.pptx', 'x');
    const running = convertToPdf(office, input, dir, 30_000, controller.signal);
    const outcome = expect(running).rejects.toMatchObject({ code: 'cancelled' });
    // Microtasks run before any file operation can finish: the conversion is still preparing.
    await ticks(20);
    controller.abort();
    await outcome;
    expect(await readdir(dir)).not.toContain(log.slice(dir.length + 1));
  });

  it('answers at once while waiting for its turn', async () => {
    const first = await fake('hang', 'first.json');
    const second = await fake('ok', 'second.json');
    const input = await file('input.pptx', 'x');
    const running = new AbortController();
    const hung = convertToPdf(first.office, input, join(dir, 'a'), 60_000, running.signal);
    const hungOutcome = expect(hung).rejects.toMatchObject({ code: 'cancelled' });
    const waiting = new AbortController();
    const queued = convertToPdf(second.office, input, join(dir, 'b'), 60_000, waiting.signal);
    waiting.abort();
    await expect(queued).rejects.toMatchObject({ code: 'cancelled' });
    running.abort();
    await hungOutcome;
    expect(await readdir(dir)).not.toContain('second.json');
  }, 10_000);
});

describe('bounded resources', () => {
  it('stops inflating at the limit instead of after it', async () => {
    const whole = deflateRawSync(Buffer.alloc(8 * 1024 * 1024));
    // Cut short: only reading past the limit would reach the damaged end.
    const entry: ZipEntry = {
      name: 'bomb',
      method: 8,
      crc: 0,
      size: 100,
      body: whole.subarray(0, whole.length - 4),
    };
    await expect(unpackEntry(entry, 1024, new Budget(undefined, 60_000))).rejects.toMatchObject({
      code: 'unpacked_too_large',
    });
  });

  it('stops a PDF whose small stream unpacks to a lot of memory', async () => {
    const path = await file('bomb.pdf', makePdf([], { inflatedPageBytes: 256 * 1024 * 1024 }));
    await expect(processDocument(path, { limits: { maxMemoryMb: 200 } })).rejects.toMatchObject({
      code: 'out_of_memory',
    });
  }, 60_000);
});

describe('saving the converted PDF', () => {
  const deck = () => file('talk.pptx', makePptx([{ file: 1, paragraphs: [['a']] }]));

  it('uses a temporary name of its own', async () => {
    const pdfOutputPath = join(dir, 'talk.pdf');
    await mkdir(`${pdfOutputPath}.partial`);
    const { office } = await fake('ok');
    await expect(
      processDocument(await deck(), { libreOffice: office, pdfOutputPath }),
    ).resolves.toMatchObject({ pdfPath: pdfOutputPath });
  });

  it('leaves nothing behind when it cannot be saved', async () => {
    const pdfOutputPath = join(dir, 'taken.pdf');
    await mkdir(join(pdfOutputPath, 'occupied'), { recursive: true });
    const { office } = await fake('ok');
    await expect(
      processDocument(await deck(), { libreOffice: office, pdfOutputPath }),
    ).rejects.toMatchObject({ code: 'output_failed' });
    expect((await readdir(dir)).filter((name) => name.endsWith('.partial'))).toEqual([]);
  });
});
