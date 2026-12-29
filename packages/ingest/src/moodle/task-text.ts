// The text of an assignment as a note for the library: plain text, without tokens and passwords.
import { decodeEntities, htmlParts, PLAIN_URL_RE, trimSentence, valueOf } from './html-links.js';
import { cleanUrl } from './link-url.js';
import { hasSecret } from './secrets.js';

/** About fifty pages. */
const MAX_CHARS = 100_000;
/** Two of them still fit into what `hasSecret` looks at. */
const MAX_LINE_CHARS = 2000;
/** Stands for what was cut out. */
const CUT = '[…]';

const BLOCKS = new Set(
  (
    'address article aside blockquote br dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 ' +
    'h6 header hr li main nav ol p pre section table tr ul'
  ).split(' '),
);

/** What a tag means in plain text: `x<sup>2</sup>` must not read as `x2`. */
function tagText(name: string, closing: boolean, alt: string | undefined): string {
  if (name === 'sup' || name === 'sub') return closing ? '}' : name === 'sup' ? '^{' : '_{';
  if (name === 'li' && !closing) return '\n- ';
  if (name === 'td' || name === 'th') return closing ? ' ' : '';
  // Moodle keeps the source of a formula there.
  if (name === 'img') return alt ? ` ${decodeEntities(alt)} ` : '';
  return BLOCKS.has(name) ? '\n' : '';
}

/** Lines of the text; a long one in pieces, between words when there are any. */
function* linesOf(text: string): Generator<string> {
  for (let line of text.split('\n')) {
    while (line.length > MAX_LINE_CHARS) {
      const space = line.lastIndexOf(' ', MAX_LINE_CHARS);
      const end = space > 0 ? space : MAX_LINE_CHARS;
      yield line.slice(0, end);
      line = line.slice(end).trimStart();
    }
    yield line;
  }
}

function cleanLine(line: string): string {
  const clean = line.replace(PLAIN_URL_RE, (found) => {
    const url = trimSentence(found);
    return `${cleanUrl(url) ?? CUT}${found.slice(url.length)}`;
  });
  return hasSecret(clean) ? CUT : clean;
}

/** `pause` is awaited between small steps. */
export async function taskText(html: string, pause: () => Promise<void>): Promise<string> {
  let raw = '';
  let inPre = false;
  let link: { href: string; start: number } | undefined;
  for (const part of htmlParts(html)) {
    await pause();
    if (raw.length > MAX_CHARS) break;
    if (!part) continue;
    if ('text' in part) {
      const text = decodeEntities(part.text);
      raw += inPre ? text : text.replace(/\s+/g, ' ');
    } else {
      const { name, closing, attributes } = part.tag;
      if (name === 'pre') inPre = !closing;
      if (name === 'a') {
        // "Read this" says little without the address.
        const url = link && raw.slice(link.start).trim() !== link.href && cleanUrl(link.href);
        if (url) raw += ` (${url})`;
        const href = closing ? undefined : valueOf(attributes.get('href'))?.trim();
        link = href === undefined ? undefined : { href, start: raw.length };
      }
      raw += tagText(name, closing, valueOf(attributes.get('alt')));
    }
  }
  const lines: string[] = [];
  /** The last line that is not empty: a password may stand under its name. */
  let last = -1;
  let before = '';
  for (const line of linesOf(raw.slice(0, MAX_CHARS))) {
    await pause();
    const text = line.trimEnd();
    if (text.trim() === '') {
      if (lines.at(-1) !== '') lines.push('');
      continue;
    }
    let clean = cleanLine(text);
    if (clean !== CUT && before !== CUT && last !== -1 && hasSecret(`${before} ${clean}`)) {
      lines[last] = CUT;
      clean = CUT;
    }
    before = clean;
    last = lines.push(clean) - 1;
  }
  const text = lines.join('\n').trim();
  return raw.length > MAX_CHARS ? `${text}\n…` : text;
}
