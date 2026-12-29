// @live — runs the real LibreOffice: `TUTOR_LIVE=1 pnpm --filter @tutor/ingest test`.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { Budget } from './budget.js';
import { findLibreOffice } from './libreoffice.js';
import { processDocument } from './process.js';
import { readZip, unpackEntry } from './zip.js';

const run = promisify(execFile);

/** A flat ODF deck: three visible slides and a hidden one, with a linked picture. */
function deck(imageUrl: string): string {
  const slide = (text: string, style: string, extra = '') =>
    `<draw:page draw:master-page-name="m" draw:style-name="${style}"><draw:frame svg:width="20cm" svg:height="3cm" svg:x="2cm" svg:y="2cm"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>${extra}</draw:page>`;
  const picture = `<draw:frame svg:width="5cm" svg:height="5cm" svg:x="2cm" svg:y="8cm"><draw:image xlink:href="${imageUrl}" xlink:type="simple"/></draw:frame>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation">
<office:automatic-styles><style:style style:name="v" style:family="drawing-page"/><style:style style:name="h" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style></office:automatic-styles>
<office:master-styles><style:master-page style:name="m"/></office:master-styles>
<office:body><office:presentation>${slide('Мультиплікатор видатків', 'v', picture)}${slide('Прихований', 'h')}${slide('Попит і пропозиція', 'v')}${slide('Efficient firm', 'v')}</office:presentation></office:body>
</office:document>`;
}

describe.skipIf(!process.env['TUTOR_LIVE'])('real LibreOffice @live', () => {
  it('converts a deck offline, with the same slide numbering in both branches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ingest-live-'));
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const { port } = server.address() as { port: number };
      const office = (await findLibreOffice(undefined))!;
      const source = join(dir, 'deck.fodp');
      await writeFile(source, deck(`http://127.0.0.1:${port}/picture.png`));
      await run(office.command, [
        `-env:UserInstallation=${pathToFileURL(join(dir, 'setup-profile')).href}`,
        '--headless',
        '--convert-to',
        'pptx:Impress MS PowerPoint 2007 XML',
        '--outdir',
        dir,
        source,
      ]);
      requests = 0;
      const pptx = join(dir, 'deck.pptx');
      const parts = readZip(await readFile(pptx), 1000);
      const rels = await Promise.all(
        [...parts.values()]
          .filter((entry) => entry.name.endsWith('.rels'))
          .map(async (entry) =>
            String(await unpackEntry(entry, 1_000_000, new Budget(undefined, 60_000))),
          ),
      );
      const linked = rels.join('').includes(`127.0.0.1:${port}`);

      const converted = await processDocument(pptx, { tmpRoot: dir });
      const textOnly = await processDocument(pptx, { libreOffice: null });

      expect(converted.source).toBe('libreoffice');
      expect(converted.pages.map((p) => p.text)).toEqual(textOnly.pages.map((p) => p.text));
      expect(converted.pages).toHaveLength(3);
      expect(converted.pages[0]!.text).toContain('Мультиплікатор видатків');
      expect(requests).toBe(0);
      expect(converted.warnings.map((w) => w.code).includes('external_links_removed')).toBe(linked);
      console.log({ linkedPictureInPptx: linked, warnings: converted.warnings.map((w) => w.code) });
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 120_000);
});
