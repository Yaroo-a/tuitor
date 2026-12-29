// Links out of the texts of a Moodle course. The HTML is untrusted: it is read as characters, once
// from start to end, never run, rendered or kept. What comes out is plain text and addresses.
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  laquo: '«',
  raquo: '»',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '…',
  // Only an address written to be hard to read has these.
  equals: '=',
  quest: '?',
  colon: ':',
  sol: '/',
  num: '#',
  percnt: '%',
  commat: '@',
  period: '.',
  lowbar: '_',
  semi: ';',
};

export function decodeEntities(html: string): string {
  return html.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,6}));/gi,
    (whole, dec, hex, name) => {
      if (name !== undefined) return NAMED[String(name).toLowerCase()] ?? whole;
      const code = dec === undefined ? parseInt(String(hex), 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

const MAX_TITLE_CHARS = 200;
/** Text, attributes and addresses are taken in pieces, so that no step is long. */
const PIECE_CHARS = 32_768;
const PIECE_ATTRIBUTES = 500;
const MAX_VALUE_CHARS = 4096;

/** One line of visible text. */
const oneLine = (text: string): string =>
  Array.from(text.replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, ' ').trim())
    .slice(0, MAX_TITLE_CHARS)
    .join('')
    .trim();

const TAG_NAME_RE = /<(\/?)([a-z][^\s/>]*)/iy;
const ATTRIBUTE_RE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
const TAG_END_RE = /[\s/]*>/y;
/** Their content is not text of the page. */
const RAW = new Set(['script', 'style', 'template', 'textarea', 'noscript', 'title']);
export const PLAIN_URL_RE = /\bhttps?:\/\/[^\s<>"'`«»“”|\\^{}]+/gi;

export interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: ReadonlyMap<string, string>;
  readonly end: number;
}

/** The value of an attribute; a huge one is none. */
export const valueOf = (raw: string | undefined): string | undefined =>
  raw === undefined || raw.length > MAX_VALUE_CHARS ? undefined : decodeEntities(raw);

/** The tag at `start`: `null` when `<` is only text, `undefined` when the tag never ends. */
function* readTag(html: string, start: number): Generator<undefined, Tag | null | undefined> {
  TAG_NAME_RE.lastIndex = start;
  const open = TAG_NAME_RE.exec(html);
  if (!open) return null;
  const attributes = new Map<string, string>();
  let at = TAG_NAME_RE.lastIndex;
  for (let count = 1; ; count += 1) {
    if (count % PIECE_ATTRIBUTES === 0) yield undefined;
    TAG_END_RE.lastIndex = at;
    if (TAG_END_RE.test(html)) {
      const [, slash, name] = open;
      return {
        name: name!.toLowerCase(),
        closing: slash === '/',
        attributes,
        end: TAG_END_RE.lastIndex,
      };
    }
    ATTRIBUTE_RE.lastIndex = at;
    const found = ATTRIBUTE_RE.exec(html);
    if (!found) return undefined;
    const name = found[1]!.toLowerCase();
    // As in a browser, the first of two equal attributes counts.
    if (!attributes.has(name)) attributes.set(name, found[2] ?? found[3] ?? found[4] ?? '');
    at = ATTRIBUTE_RE.lastIndex;
  }
}

/** Without the punctuation of the sentence around it. A `)` stays when the address opened it. */
export function trimSentence(url: string): string {
  let end = url.length;
  let extra = 0;
  for (const char of url) extra += char === ')' ? 1 : char === '(' ? -1 : 0;
  for (; end > 0; end -= 1) {
    const last = url[end - 1]!;
    if (last === ')' && extra > 0) extra -= 1;
    else if (!'.,;:!?…]*'.includes(last)) break;
  }
  return url.slice(0, end);
}

export interface TextLink {
  /** As written in the text, not checked. */
  readonly href: string;
  /** Text of the link; empty when it has none. */
  readonly title: string;
}

/** A piece of text with its entities, a tag, or nothing: a place to pause. */
export type HtmlPart = { readonly text: string } | { readonly tag: Tag } | undefined;

/** Text and tags of a page in order, without comments and what a page does not show as text. */
export function* htmlParts(html: string): Generator<HtmlPart, void> {
  let at = 0;
  // Of a text that ran into a `<` that is no tag.
  let text = '';
  while (at < html.length) {
    const next = html.indexOf('<', at);
    const start = next === -1 ? html.length : next;
    if (start - at > PIECE_CHARS) {
      // Between two words when there are any: an address has no spaces and is far shorter.
      const piece = html.slice(at, at + PIECE_CHARS);
      const space = Math.max(piece.lastIndexOf(' '), piece.lastIndexOf('\n'));
      const end = space > 0 ? space : PIECE_CHARS;
      yield { text: text + piece.slice(0, end) };
      text = '';
      at += end;
      continue;
    }
    text += html.slice(at, start);
    const comment = html.startsWith('<!--', start);
    const tag = comment || start === html.length ? null : yield* readTag(html, start);
    if (tag === null && !comment && start < html.length && !/[!?/]/.test(html[start + 1] ?? '')) {
      text += '<';
      at = start + 1;
      if (text.length > PIECE_CHARS) {
        yield { text };
        text = '';
      }
      yield undefined;
      continue;
    }

    yield { text };
    text = '';

    if (tag === undefined) break;
    if (tag === null) {
      const close = comment ? html.indexOf('-->', start + 4) : html.indexOf('>', start);
      if (close === -1) break;
      at = close + (comment ? 3 : 1);
      yield undefined;
      continue;
    }
    at = tag.end;
    if (RAW.has(tag.name) && !tag.closing) {
      const close = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      at = found.index;
      yield undefined;
    } else yield { tag };
  }
}

/**
 * Links, embedded players and plain addresses of a text, in order. Gives `undefined` at every step
 * without one, so that the caller can pause.
 */
export function* htmlLinks(html: string): Generator<TextLink | undefined, void> {
  let anchor: { href: string; text: string } | undefined;
  const finish = (): TextLink | undefined => {
    const link = anchor && { href: anchor.href, title: oneLine(anchor.text) };
    anchor = undefined;
    return link;
  };
  for (const part of htmlParts(html)) {
    if (part && 'text' in part) {
      if (!anchor) {
        for (const [url] of decodeEntities(part.text).matchAll(PLAIN_URL_RE)) {
          yield url.length > MAX_VALUE_CHARS ? undefined : { href: trimSentence(url), title: '' };
        }
      } else if (anchor.text.length < 4 * MAX_TITLE_CHARS) {
        anchor.text += decodeEntities(part.text.slice(0, MAX_VALUE_CHARS));
      }
    } else if (part?.tag.name === 'a') {
      const { closing, attributes } = part.tag;
      yield finish();
      const href = closing ? undefined : valueOf(attributes.get('href'));
      if (href !== undefined) anchor = { href, text: '' };
    } else if (part?.tag.name === 'iframe' && !part.tag.closing) {
      const src = valueOf(part.tag.attributes.get('src'));
      const title = oneLine(valueOf(part.tag.attributes.get('title')) ?? '');
      yield src === undefined ? undefined : { href: src, title };
    } else if (part && anchor) {
      // `<br>`, `<p>` and the like part the words of a title.
      anchor.text += ' ';
    }
    yield undefined;
  }
  yield finish();
}
