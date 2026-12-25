// Commons metadata is HTML written by strangers. Only plain text leaves this file.
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
};

export function plainText(html: string, maxLength = 200): string {
  return (
    html
      .slice(0, 20_000)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, ' ')
      // hidden duplicates such as Commons' "Unknown author" template
      .replace(/<(\w+)\b[^<>]*display:\s*none[^<>]*>[^<]*<\/\1>/gi, ' ')
      .replace(/<[^<>]*>/g, ' ')
      .replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name: string) => {
        if (name.startsWith('#')) {
          const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
          return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
        }
        const key = name.toLowerCase();
        return Object.hasOwn(ENTITIES, key) ? (ENTITIES[key] ?? whole) : whole;
      })
      // no markup survives decoding; control and bidi-override characters go too
      .replace(/[<>\p{Cc}\p{Cf}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLength)
  );
}
