const MAX_BYTES = 200;
const MAX_EXTENSION_CHARS = 16;
// Separators, characters Windows forbids, control, text-direction and broken characters.
const UNSAFE_RE = /[<>:"/\\|?*\p{Cc}\p{Cs}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
// Windows also reads `CON .txt` as the device.
const WINDOWS_DEVICE_RE =
  /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?= *(?:\.|$))/i;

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

/** Without the final dots and spaces. `/[. ]+$/` takes quadratic time on a long run of them. */
function trimEnd(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || text[end - 1] === ' ')) end -= 1;
  return text.slice(0, end);
}

/** One portable path segment out of any server text: never a path, `..`, hidden or empty name. */
export function safeFileName(raw: string): string {
  const visible = raw.normalize('NFC').replace(UNSAFE_RE, '_').trim().replace(/^\./, '_');
  const name = trimEnd(visible).replace(WINDOWS_DEVICE_RE, '_$1');
  if (name === '') return 'file';
  if (Buffer.byteLength(name) <= MAX_BYTES) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION_CHARS ? name.slice(dot) : '';
  const stem = extension === '' ? name : name.slice(0, dot);
  return trimEnd(cut(stem, MAX_BYTES - Buffer.byteLength(extension))) + extension;
}
