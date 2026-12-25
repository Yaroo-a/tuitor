// A tag-by-tag XML scanner that walks the string by index, so its time is linear whatever the input
// looks like. No DTDs or custom entities are ever expanded.
import type { Budget } from './budget.js';
import { DocumentError } from './errors.js';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name] ?? all;
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

export interface Tag {
  /** Local name without the namespace prefix. */
  name: string;
  /** Raw attribute list. */
  attributes: string;
  closing: boolean;
  selfClosing: boolean;
}

const malformed = () => new DocumentError('corrupted', 'damaged presentation: malformed XML');

/** Index right after `terminator`, which must exist. */
function skipPast(xml: string, terminator: string, from: number): number {
  const at = xml.indexOf(terminator, from);
  if (at === -1) throw malformed();
  return at + terminator.length;
}

/** Index of the `>` closing the tag opened at `open`; quoted values may contain `>`. */
function endOfTag(xml: string, open: number): number {
  for (let i = open + 1; i < xml.length; i += 1) {
    const c = xml[i];
    if (c === '>') return i;
    if (c === '<') break;
    if (c === '"' || c === "'") i = skipPast(xml, c, i + 1) - 1;
  }
  throw malformed();
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\r';

function toTag(body: string): Tag {
  const closing = body.startsWith('/');
  const selfClosing = body.endsWith('/');
  const from = closing ? 1 : 0;
  const to = selfClosing ? body.length - 1 : body.length;
  let end = from;
  while (end < to && !isSpace(body[end])) end += 1;
  const qualified = body.slice(from, end);
  return {
    name: qualified.slice(qualified.indexOf(':') + 1),
    attributes: body.slice(end, to),
    closing,
    selfClosing,
  };
}

export async function scanXml(
  xml: string,
  budget: Budget,
  onTag: (tag: Tag) => void,
  onText?: (text: string) => void,
): Promise<void> {
  let at = 0;
  for (let token = 0; at < xml.length; token += 1) {
    if (token % 1024 === 0) await budget.breathe();
    const open = xml.indexOf('<', at);
    if (open !== at) {
      onText?.(decodeEntities(xml.slice(at, open === -1 ? xml.length : open)));
      if (open === -1) return;
    }
    if (xml.startsWith('<!--', open)) {
      at = skipPast(xml, '-->', open + 4);
    } else if (xml.startsWith('<![CDATA[', open)) {
      at = skipPast(xml, ']]>', open + 9);
      onText?.(xml.slice(open + 9, at - 3));
    } else if (xml.startsWith('<?', open)) {
      at = skipPast(xml, '?>', open + 2);
    } else {
      const end = endOfTag(xml, open);
      if (xml[open + 1] !== '!') onTag(toTag(xml.slice(open + 1, end)));
      at = end + 1;
    }
  }
}

/** Attributes by qualified name (`r:id` and `id` are different things). */
export function attributesOf(tag: Tag): Map<string, string> {
  const source = tag.attributes;
  const out = new Map<string, string>();
  let at = 0;
  for (;;) {
    const equals = source.indexOf('=', at);
    if (equals === -1) return out;
    const key = source.slice(at, equals).trim();
    let open = equals + 1;
    while (isSpace(source[open])) open += 1;
    const quote = source[open];
    if (quote !== '"' && quote !== "'") throw malformed();
    at = skipPast(source, quote, open + 1);
    out.set(key, decodeEntities(source.slice(open + 1, at - 1)));
  }
}
