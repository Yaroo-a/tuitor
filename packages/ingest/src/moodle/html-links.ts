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
};

function decode(html: string): string {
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
const PLAIN_URL_RE = /\bhttps?:\/\/[^\s<>"'`«»“”|\\^{}]+/gi;

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: ReadonlyMap<string, string>;
  readonly end: number;
}

/** The tag at `start`: `null` when `<` is only text, `undefined` when the tag never ends. */
function readTag(html: string, start: number): Tag | null | undefined {
  TAG_NAME_RE.lastIndex = start;
  const open = TAG_NAME_RE.exec(html);
  if (!open) return null;
  const attributes = new Map<string, string>();
  let at = TAG_NAME_RE.lastIndex;
  for (;;) {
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
function trimSentence(url: string): string {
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
  let at = 0;
  // Of a text that ran into a `<` that is no tag.
  let text = '';
  while (at < html.length) {
    const next = html.indexOf('<', at);
    const start = next === -1 ? html.length : next;
    text += html.slice(at, start);
    const comment = html.startsWith('<!--', start);
    const tag = comment || start === html.length ? null : readTag(html, start);
    if (tag === null && !comment && start < html.length && !/[!?/]/.test(html[start + 1] ?? '')) {
      text += '<';
      at = start + 1;
      yield undefined;
      continue;
    }

    const plain = decode(text);
    text = '';
    if (anchor) {
      if (anchor.text.length < 4 * MAX_TITLE_CHARS) anchor.text += plain;
    } else {
      for (const [url] of plain.matchAll(PLAIN_URL_RE))
        yield { href: trimSentence(url), title: '' };
    }

    if (tag === undefined) break;
    if (tag === null) {
      const close = comment ? html.indexOf('-->', start + 4) : html.indexOf('>', start);
      if (close === -1) break;
      at = close + (comment ? 3 : 1);
      yield undefined;
      continue;
    }
    at = tag.end;
    if (tag.name === 'a') {
      yield finish();
      const href = tag.closing ? undefined : tag.attributes.get('href');
      if (href !== undefined) anchor = { href: decode(href), text: '' };
    } else if (tag.name === 'iframe' && !tag.closing) {
      const src = tag.attributes.get('src');
      const title = oneLine(decode(tag.attributes.get('title') ?? ''));
      yield src === undefined ? undefined : { href: decode(src), title };
    } else if (RAW.has(tag.name) && !tag.closing) {
      const close = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      at = found.index;
      yield undefined;
    } else {
      // `<br>`, `<p>` and the like part the words of a title.
      if (anchor) anchor.text += ' ';
      yield undefined;
    }
  }
  yield finish();
}
