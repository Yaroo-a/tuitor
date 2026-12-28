const MAX_BYTES = 200;
const MAX_EXTENSION_CHARS = 16;
// Separators, characters Windows forbids, control, text-direction and broken characters.
const UNSAFE_RE = /[<>:"/\\|?*\p{Cc}\p{Cs}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const WINDOWS_DEVICE_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\.|$)/i;

function cut(text: string, maxBytes: number): string {
  let result = '';
  let bytes = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > maxBytes) break;
    result += char;
  }
  return result;
}

/** One portable path segment out of any server text: never a path, `..`, hidden or empty name. */
export function safeFileName(raw: string): string {
  const name = raw
    .normalize('NFC')
    .replace(UNSAFE_RE, '_')
    .trim()
    .replace(/^\./, '_')
    .replace(/[. ]+$/, '')
    .replace(WINDOWS_DEVICE_RE, '_$1');
  if (name === '') return 'file';
  if (Buffer.byteLength(name) <= MAX_BYTES) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION_CHARS ? name.slice(dot) : '';
  const stem = extension === '' ? name : name.slice(0, dot);
  return cut(stem, MAX_BYTES - Buffer.byteLength(extension)).replace(/[. ]+$/, '') + extension;
}
