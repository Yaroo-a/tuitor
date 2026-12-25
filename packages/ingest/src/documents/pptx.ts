// Reading of a .pptx/.pptm package: slide text in show order, and a copy that is safe to hand to
// LibreOffice. XML is scanned tag by tag; no DTDs or custom entities are ever expanded.
import { posix } from 'node:path';
import { DocumentError, throwIfAborted } from './errors.js';
import type { DocumentLimits } from './types.js';
import { readZip, storedEntry, unpackEntry, verifyZip, writeZip, type ZipEntry } from './zip.js';

const PRESENTATION = 'ppt/presentation.xml';
const MAX_XML_BYTES = 32 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name] ?? all;
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

const escapeAttribute = (value: string) => value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([^\s/<>!?]+)((?:\s+[^\s=/<>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<[^<>]*>|([^<]+)/g;

interface Tag {
  /** Local name without the namespace prefix. */
  name: string;
  /** Raw attribute list. */
  attributes: string;
  closing: boolean;
  selfClosing: boolean;
}

function scanXml(xml: string, onTag: (tag: Tag) => void, onText?: (text: string) => void): void {
  for (const match of xml.matchAll(TOKEN)) {
    const [, cdata, slash, qualified, attributes, selfSlash, text] = match;
    if (qualified !== undefined) {
      onTag({
        name: qualified.slice(qualified.indexOf(':') + 1),
        attributes: attributes ?? '',
        closing: slash === '/',
        selfClosing: selfSlash === '/',
      });
    } else if (text !== undefined) {
      onText?.(decodeEntities(text));
    } else if (cdata !== undefined) {
      onText?.(cdata);
    }
  }
}

/** Attributes by qualified name (`r:id` and `id` are different things). */
function attributesOf(tag: Tag): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, key, double, single] of tag.attributes.matchAll(
    /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  )) {
    out.set(key!, decodeEntities(double ?? single ?? ''));
  }
  return out;
}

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

function parseRelationships(xml: string): Relationship[] {
  const out: Relationship[] = [];
  scanXml(xml, (tag) => {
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
  // An encrypted OOXML package is an OLE compound file, not a zip.
  if (data.length >= 4 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw new DocumentError('encrypted', 'the presentation is password protected');
  }
  const entries = readZip(data, limits.maxZipEntries);
  await verifyZip(entries, limits.maxUnpackedBytes, signal);

  const part = async (name: string): Promise<string | undefined> => {
    const entry = entries.get(name);
    return entry && decodeXml(await unpackEntry(entry, MAX_XML_BYTES));
  };
  const relationships = async (name: string): Promise<Map<string, Relationship>> => {
    const dir = posix.dirname(name);
    const xml = await part(posix.join(dir, '_rels', `${posix.basename(name)}.rels`));
    return new Map(
      parseRelationships(xml ?? '')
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
  scanXml(presentation, (tag) => {
    if (tag.name !== 'sldId' || tag.closing) return;
    for (const [key, value] of attributesOf(tag)) {
      if (key.endsWith(':id')) slideIds.push(value);
    }
  });
  if (slideIds.length > limits.maxPages) {
    throw new DocumentError('too_many_pages', 'the presentation has too many slides');
  }

  const main = await relationships(PRESENTATION);
  const slides: string[] = [];
  let hiddenSlides = 0;
  let chars = 0;
  for (const id of slideIds) {
    throwIfAborted(signal);
    const name = main.get(id)?.target;
    const xml = name === undefined ? undefined : await part(name);
    if (name === undefined || xml === undefined) {
      throw new DocumentError('corrupted', 'damaged presentation: a slide is missing');
    }
    const slide = slideText(xml);
    if (slide.hidden) {
      hiddenSlides += 1;
      continue;
    }
    const texts = [slide.text];
    // SmartArt keeps its words in a separate part.
    for (const rel of (await relationships(name)).values()) {
      if (!rel.type.endsWith('/diagramData')) continue;
      texts.push(slideText((await part(rel.target)) ?? '').text);
    }
    const text = texts.join('\n');
    chars += text.length;
    if (chars > limits.maxTextChars) {
      throw new DocumentError('text_too_large', 'the presentation holds too much text');
    }
    slides.push(text);
  }

  // Every relationship part is rewritten from what we parsed, so LibreOffice sees no other link.
  const replaced = new Map<string, ZipEntry>();
  let removedLinks = false;
  let hasMacros = false;
  for (const name of entries.keys()) {
    throwIfAborted(signal);
    if (/vbaProject[^/]*\.bin$/i.test(name)) {
      hasMacros = true;
      replaced.set(name, storedEntry(name, Buffer.alloc(0)));
    } else if (/\.rels$/i.test(name)) {
      const rels = parseRelationships((await part(name))!).map((r) => {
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

/** Words of one slide (or diagram) part: `<t>` runs, one line per paragraph. */
function slideText(xml: string): { text: string; hidden: boolean } {
  const out: string[] = [];
  let hidden = false;
  let inText = false;
  // `mc:Fallback` repeats the content of `mc:Choice`.
  let fallback = 0;
  scanXml(
    xml,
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
