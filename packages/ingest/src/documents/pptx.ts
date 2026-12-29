// Reading of a .pptx/.pptm package: slide text in show order, and a copy that is safe to hand to
// LibreOffice.
import { posix } from 'node:path';
import { Budget } from './budget.js';
import { DocumentError } from './errors.js';
import type { DocumentLimits } from './types.js';
import { attributesOf, scanXml } from './xml.js';
import { readZip, storedEntry, unpackEntry, verifyZip, writeZip, type ZipEntry } from './zip.js';

const PRESENTATION = 'ppt/presentation.xml';
const MAX_XML_BYTES = 32 * 1024 * 1024;

const escapeAttribute = (value: string) => value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function decodeXml(bytes: Buffer): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const utf16be = bytes[0] === 0xfe && bytes[1] === 0xff;
  const xml = utf16
    ? bytes.toString('utf16le', 2)
    : utf16be
      ? Buffer.from(bytes.subarray(2)).swap16().toString('utf16le')
      : bytes.toString('utf8').replace(/^\uFEFF/, '');
  if (xml.includes('\0') || xml.includes('<!DOCTYPE')) {
    throw new DocumentError('corrupted', 'damaged presentation: unsupported XML');
  }
  return xml;
}

interface Relationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

async function parseRelationships(xml: string, budget: Budget): Promise<Relationship[]> {
  const out: Relationship[] = [];
  await scanXml(xml, budget, (tag) => {
    if (tag.name !== 'Relationship' || tag.closing) return;
    const attributes = attributesOf(tag);
    out.push({
      id: attributes.get('Id') ?? '',
      type: attributes.get('Type') ?? '',
      target: attributes.get('Target') ?? '',
      external: attributes.get('TargetMode')?.toLowerCase() === 'external',
    });
  });
  return out;
}

export interface Presentation {
  /** Text of the visible slides, in show order. */
  slides: string[];
  hiddenSlides: number;
  hasMacros: boolean;
  /** Whether linked content had to be cut out of `safeCopy`. */
  removedLinks: boolean;
  /** The package without macros and without links to anything outside of it. */
  safeCopy: () => Buffer;
}

export async function readPresentation(
  data: Buffer,
  limits: DocumentLimits,
  signal?: AbortSignal,
): Promise<Presentation> {
  const budget = new Budget(signal, limits.timeoutMs);
  // An encrypted OOXML package is an OLE compound file, not a zip.
  if (data.length >= 4 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw new DocumentError('encrypted', 'the presentation is password protected');
  }
  const entries = readZip(data, limits.maxZipEntries);
  await verifyZip(entries, limits.maxUnpackedBytes, budget);

  const part = async (name: string): Promise<string | undefined> => {
    const entry = entries.get(name);
    return entry && decodeXml(await unpackEntry(entry, MAX_XML_BYTES, budget));
  };
  const relationships = async (name: string): Promise<Map<string, Relationship>> => {
    const dir = posix.dirname(name);
    const xml = await part(posix.join(dir, '_rels', `${posix.basename(name)}.rels`));
    return new Map(
      (await parseRelationships(xml ?? '', budget))
        .filter((r) => !r.external)
        .map((r) => [
          r.id,
          {
            ...r,
            target: r.target.startsWith('/') ? r.target.slice(1) : posix.join(dir, r.target),
          },
        ]),
    );
  };

  const presentation = await part(PRESENTATION);
  if (presentation === undefined) {
    throw new DocumentError('corrupted', 'damaged presentation: not a PowerPoint package');
  }
  const slideIds: string[] = [];
  await scanXml(presentation, budget, (tag) => {
    if (tag.name !== 'sldId' || tag.closing) return;
    for (const [key, value] of attributesOf(tag)) {
      if (key.endsWith(':id')) slideIds.push(value);
    }
  });
  if (slideIds.length > limits.maxPages) {
    throw new DocumentError('too_many_pages', 'the presentation has too many slides');
  }

  const main = await relationships(PRESENTATION);
  // A part may be referenced any number of times; it is read once.
  const read = new Map<string, Promise<SlideText | undefined>>();
  const wordsOf = (name: string) => {
    let words = read.get(name);
    if (!words) {
      words = part(name).then((xml) => (xml === undefined ? undefined : slideText(xml, budget)));
      read.set(name, words);
    }
    return words;
  };
  const wholeSlide = async (name: string): Promise<SlideText | undefined> => {
    const slide = await wordsOf(name);
    if (!slide || slide.hidden) return slide;
    const texts = [slide.text];
    // SmartArt keeps its words in a separate part.
    const diagrams = new Set(
      [...(await relationships(name)).values()]
        .filter((rel) => rel.type.endsWith('/diagramData'))
        .map((rel) => rel.target),
    );
    for (const target of diagrams) {
      await budget.breathe();
      texts.push((await wordsOf(target))?.text ?? '');
    }
    return { text: texts.join('\n'), hidden: false };
  };

  const done = new Map<string, SlideText>();
  const slides: string[] = [];
  let hiddenSlides = 0;
  let chars = 0;
  for (const id of slideIds) {
    await budget.breathe();
    const name = main.get(id)?.target;
    const slide = name === undefined ? undefined : (done.get(name) ?? (await wholeSlide(name)));
    if (name === undefined || !slide) {
      throw new DocumentError('corrupted', 'damaged presentation: a slide is missing');
    }
    done.set(name, slide);
    if (slide.hidden) {
      hiddenSlides += 1;
      continue;
    }
    chars += slide.text.length;
    if (chars > limits.maxTextChars) {
      throw new DocumentError('text_too_large', 'the presentation holds too much text');
    }
    slides.push(slide.text);
  }

  // Every relationship part is rewritten from what we parsed, so LibreOffice sees no other link.
  const replaced = new Map<string, ZipEntry>();
  let removedLinks = false;
  let hasMacros = false;
  for (const name of entries.keys()) {
    await budget.breathe();
    const base = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
    if (base.includes('vbaproject') && base.endsWith('.bin')) {
      hasMacros = true;
      replaced.set(name, storedEntry(name, Buffer.alloc(0)));
    } else if (/\.rels$/i.test(name)) {
      const rels = (await parseRelationships((await part(name))!, budget)).map((r) => {
        // Hyperlinks are only followed on a click; anything else would be fetched or read.
        const cut = r.external && !r.type.endsWith('/hyperlink');
        if (cut) removedLinks = true;
        const mode = r.external ? ' TargetMode="External"' : '';
        return `<Relationship Id="${escapeAttribute(r.id)}" Type="${escapeAttribute(r.type)}" Target="${escapeAttribute(cut ? 'about:blank' : r.target)}"${mode}/>`;
      });
      replaced.set(
        name,
        storedEntry(
          name,
          Buffer.from(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`,
          ),
        ),
      );
    }
  }

  return {
    slides,
    hiddenSlides,
    hasMacros,
    removedLinks,
    safeCopy: () =>
      writeZip([...entries.values()].map((entry) => replaced.get(entry.name) ?? entry)),
  };
}

interface SlideText {
  text: string;
  hidden: boolean;
}

/** Words of one slide (or diagram) part: `<t>` runs, one line per paragraph. */
async function slideText(xml: string, budget: Budget): Promise<SlideText> {
  const out: string[] = [];
  let hidden = false;
  let inText = false;
  // `mc:Fallback` repeats the content of `mc:Choice`.
  let fallback = 0;
  await scanXml(
    xml,
    budget,
    (tag) => {
      if (tag.name === 'Fallback' && !tag.selfClosing) fallback += tag.closing ? -1 : 1;
      if (fallback > 0) return;
      if (tag.name === 'sld' && !tag.closing) {
        const show = attributesOf(tag).get('show');
        hidden = show === '0' || show === 'false';
      }
      if (tag.name === 't') inText = !tag.closing && !tag.selfClosing;
      if (tag.name === 'br' || (tag.name === 'p' && tag.closing)) out.push('\n');
      if (tag.name === 'tab') out.push(' ');
    },
    (text) => {
      if (inText && fallback === 0) out.push(text);
    },
  );
  return { text: out.join(''), hidden };
}
