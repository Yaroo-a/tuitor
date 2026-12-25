// Synthetic documents for the tests: nothing here comes from real course materials.
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { storedEntry, writeZip, type ZipEntry } from './zip.js';

const hex = (value: number) => value.toString(16).padStart(4, '0');

/** Character codes are the Unicode code points, so one `ToUnicode` map covers every font. */
const TO_UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
7 beginbfrange
<0020> <007E> <0020>
<00A0> <00FF> <00A0>
<0300> <03FF> <0300>
<0400> <04FF> <0400>
<2010> <2027> <2010>
<E000> <E0FF> <E000>
<FB00> <FB06> <FB00>
endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;

export interface PdfOptions {
  /** Adds an `/Encrypt` dictionary that no password opens. */
  encrypted?: boolean;
  /** Adds a document-level JavaScript action. */
  javascript?: string;
  /** Adds a page whose compressed content stream unpacks to this many spaces. */
  inflatedPageBytes?: number;
}

/** A PDF with one page per item: its lines of text, or `null` for a picture-only page. */
export function makePdf(pages: (string[] | null)[], options: PdfOptions = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const stream = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;

  add(''); // 1: catalog
  add(''); // 2: page tree
  add(
    '<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>',
  );
  add(
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>',
  );
  add(stream(TO_UNICODE));

  const kids: number[] = [];
  for (const lines of pages) {
    const content =
      lines === null
        ? '0.5 g 50 50 500 700 re f'
        : [
            'BT /F1 12 Tf 14 TL 50 750 Td',
            ...lines.map(
              (line) => `<${[...line].map((c) => hex(c.codePointAt(0)!)).join('')}> Tj T*`,
            ),
            'ET',
          ].join('\n');
    const contentId = add(stream(content));
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
  }
  const action =
    options.javascript === undefined
      ? ''
      : ` /OpenAction << /S /JavaScript /JS (${options.javascript}) >>`;
  if (options.inflatedPageBytes !== undefined) {
    const packed = deflateSync(Buffer.alloc(options.inflatedPageBytes, ' ')).toString('latin1');
    const contentId = add(
      `<< /Length ${packed.length} /Filter /FlateDecode >>\nstream\n${packed}\nendstream`,
    );
    kids.push(
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] /Contents ${contentId} 0 R >>`),
    );
  }
  objects[0] = `<< /Type /Catalog /Pages 2 0 R${action} >>`;
  objects[1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let security = '';
  if (options.encrypted) {
    const id = add(
      `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`,
    );
    security = ` /Encrypt ${id} 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`;
  }

  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, index) => {
    const offset = out.length;
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${security} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export function deflatedEntry(name: string, content: Buffer): ZipEntry {
  return {
    name,
    method: 8,
    crc: crc32(content),
    size: content.length,
    body: deflateRawSync(content),
  };
}

const NS = [
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
].join(' ');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export interface SlideFixture {
  /** File number: `ppt/slides/slide<file>.xml`. */
  file: number;
  /** Paragraphs, each a list of runs. */
  paragraphs: string[][];
  hidden?: boolean;
  /** Extra `<Relationship>` elements of the slide. */
  rels?: string;
}

/** A package with the parts the text reader needs; `slides` are listed in show order. */
export function makePptx(slides: SlideFixture[], extra: ZipEntry[] = []): Buffer {
  const xml = (name: string, body: string) => deflatedEntry(name, Buffer.from(body));
  const relationships = (body: string) =>
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  const entries: ZipEntry[] = [
    storedEntry('[Content_Types].xml', Buffer.from('<Types/>')),
    xml(
      'ppt/presentation.xml',
      `<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId99"/></p:sldMasterIdLst><p:sldIdLst>${slides
        .map((s, i) => `<p:sldId id="${256 + i}" r:id="rId${s.file}"/>`)
        .join('')}</p:sldIdLst></p:presentation>`,
    ),
    xml(
      'ppt/_rels/presentation.xml.rels',
      // Listed by file number, so neither names nor relationship order give the show order.
      relationships(
        [...slides]
          .sort((a, b) => a.file - b.file)
          .map(
            (s) =>
              `<Relationship Id="rId${s.file}" Type="${REL}/slide" Target="slides/slide${s.file}.xml"/>`,
          )
          .join(''),
      ),
    ),
  ];
  // A slide may be listed more than once; its parts are written once.
  for (const slide of new Set(slides)) {
    const paragraphs = slide.paragraphs
      .map((runs) => `<a:p>${runs.map((t) => `<a:r><a:t>${t}</a:t></a:r>`).join('')}</a:p>`)
      .join('');
    entries.push(
      xml(
        `ppt/slides/slide${slide.file}.xml`,
        `<p:sld ${NS}${slide.hidden ? ' show="0"' : ''}><p:cSld><p:spTree><p:sp><p:txBody>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      ),
    );
    if (slide.rels) {
      entries.push(xml(`ppt/slides/_rels/slide${slide.file}.xml.rels`, relationships(slide.rels)));
    }
  }
  return writeZip([...entries, ...extra]);
}
