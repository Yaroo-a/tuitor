// Finds tokens and passwords in addresses and names that come from Moodle. No list of names is ever
// complete, so names are recognized by their parts, everything is decoded first, and a doubt is
// decided for cutting out: a link that asks for a password again is better than a stored one.
import { decodeEntities } from './html-links.js';

/** Encodings inside each other that are still looked through. */
const MAX_LAYERS = 5;
/** Longer texts are not looked at, they count as having a secret. */
const MAX_CHARS = 4096;

const SECRET_PART_RE =
  /token|secret|passw|passcode|passphrase|passkey|pwd|(?:^|_)pw(?:_|$)|парол|ticket|credential|jwt|saml|bearer|cookie|access_?code|auth(?!or(?!iz))|key(?!word|note|board)|signature|(?:^|_)sig(?:_|$|n$|ned)|(?<!de)sig$|(?:^|_)(?:otp|pin)(?:_|$)/;
/** Often a plain number of something: `session=3`, `sid=5`, `pass=2`. */
const SESSION_RE = /(?<!as|pos|ob)sess|(?:^|_)(?:php|j|web|login)?sid(?:_|$)/;
const PASS_RE = /(?:^|_)pass(?:_|$)/;
/** `key=chapter1`, `session=spring2025`: a place in a course. */
const COURSE_VALUE_RE =
  /^(?:spring|summer|fall|autumn|winter|chapter|lecture|lesson|week|unit|topic|part|module|section|seminar)[-_]?\d{0,4}$/i;
/** `code=ECON101` is a course, `code=4/0AbC` and `tk=x9Kq2` are not. */
const PLAIN_CODE_RE =
  /^(?:(?:\p{Lu}{1,12}|\p{Lu}?\p{Ll}{1,12})\d{0,4}\p{L}?|\d{1,5})(?:[-_ .+](?:\p{L}{1,12}\d{0,4}|\d{1,4})){0,3}$/u;
/** Two words before a colon, and a password that follows its word without one. */
const ACCESS_CODE_RE = /(?:access[\s_-]{1,3}code|код\p{L}{0,2}[\s_-]{1,3}доступу)["']?\s{0,3}$/iu;
const SPOKEN_VALUE_RE =
  /(?:password|passcode|парол\p{L}{0,3}|access code|код доступу)\s{1,3}(?=\S{0,40}\d)\S{4}/iu;
/** Before a colon in plain words, where `Key: terms` is no secret. */
const SPOKEN_RE = /^(?:.*(?:password|passcode|passwd|парол.*)|pwd|pin|token|secret|key|код)$/;

function isSecret(name: string, value: string): boolean {
  const words = name
    .replace(/(\p{Ll})(?=\p{Lu})/gu, '$1_')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_');
  if (/^(?:key|session)$/.test(words) && COURSE_VALUE_RE.test(value)) return false;
  if (/^(?:code|tk)$/.test(words)) return !PLAIN_CODE_RE.test(percentDecode(value));
  if (SECRET_PART_RE.test(words)) return true;
  if (SESSION_RE.test(words)) return !/^\d{0,6}$/.test(value);
  return PASS_RE.test(words) && !/^\d{0,2}$/.test(value);
}

const percentDecode = (text: string): string =>
  text.replace(/(?:%[\da-f]{2})+/gi, (run) =>
    Buffer.from(run.replaceAll('%', ''), 'hex').toString(),
  );

const decodeLayer = (text: string): string =>
  decodeEntities(percentDecode(text))
    .replace(/\\u00([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '');

/** The last word before a separator, with the quotes and brackets it may be in. */
const NAME_BEFORE_RE = /([\p{L}\p{N}_.\-[\]$]{1,64})(["']?)\s{0,3}$/u;
const VALUE_AFTER_RE = /^\s*["']?([^\s&"'<>#]{0,200})/;

function showsSecret(text: string): boolean {
  // A login and password in front of a host, and a signed token by its look.
  if (/:[^\s/@:]*@/.test(text) || /\beyJ[\w-]{5,}\.[\w-]+/.test(text)) return true;
  if (SPOKEN_VALUE_RE.test(text)) return true;
  for (const found of text.matchAll(/[=:]/g)) {
    const at = found.index;
    const head = text.slice(Math.max(0, at - 70), at);
    const before = NAME_BEFORE_RE.exec(head);
    const value = VALUE_AFTER_RE.exec(text.slice(at + 1, at + 220))?.[1] ?? '';
    if (!before || value === '') continue;
    const [, name = '', quote] = before;
    if (ACCESS_CODE_RE.test(head)) return true;
    if (found[0] === '=' || quote) {
      if (isSecret(name, value)) return true;
    } else if (/\d/.test(value) && SPOKEN_RE.test(name.toLowerCase())) return true;
  }
  return false;
}

/** Whether a text has a token or password in it, also an encoded one, as far as one can tell. */
export function hasSecret(text: string): boolean {
  if (text.length > MAX_CHARS) return true;
  let layer = text;
  for (let n = 0; n <= MAX_LAYERS; n += 1) {
    if (showsSecret(layer)) return true;
    const next = decodeLayer(layer);
    if (next === layer) return false;
    layer = next;
  }
  // Wrapped deeper than anyone does it for a good reason.
  return true;
}

/** `a=1&token=S&url=https%3A…` without its secrets; the rest looks as it did. */
function cleanQuery(query: string, depth: number): string {
  return query
    .split('&')
    .flatMap((pair) => {
      if (!hasSecret(pair)) return [pair];
      const at = pair.indexOf('=');
      if (at === -1 || hasSecret(`${pair.slice(0, at)}=x`)) return [];
      // The address of another page: worth keeping without its own secrets.
      const inner = percentDecode(pair.slice(at + 1));
      if (depth >= MAX_LAYERS || !/^https?:\/\//i.test(inner)) return [];
      const url = URL.parse(inner);
      if (!url || url.username !== '' || url.password !== '') return [];
      return [`${pair.slice(0, at)}=${encodeURIComponent(withoutSecrets(url, depth + 1))}`];
    })
    .join('&');
}

/** The address without secrets. What cannot be cleaned for sure is cut back to path or host. */
export function withoutSecrets(url: URL, depth = 0): string {
  const clean = new URL(url);
  clean.pathname = clean.pathname.replace(
    /;([^=/;]+)=([^/;]*)/g,
    (all, name: string, value: string) => (isSecret(name, value) ? '' : all),
  );
  if (hasSecret(clean.search)) clean.search = cleanQuery(clean.search.slice(1), depth);
  if (hasSecret(clean.hash)) clean.hash = '';
  if (!hasSecret(clean.href)) return clean.href;
  const page = `${clean.origin}${clean.pathname}`;
  return hasSecret(page) ? `${clean.origin}/` : page;
}

/** Looks like an address, whole or in the middle of a sentence, with or without `https`. */
const ADDRESS_RE = /:\/\/|\bwww\.|[\p{L}\p{N}-]\.[\p{L}]{2,24}(?::\d+)?[/?#]\S/iu;

/** A name for people; `fallback` when the name is an address or may have a secret in it. */
export function cleanName(name: string, fallback: string): string {
  if (name === '' || hasSecret(name)) return fallback;
  return ADDRESS_RE.test(decodeLayer(name)) ? fallback : name;
}
