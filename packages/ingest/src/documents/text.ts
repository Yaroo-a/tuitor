// Makes extracted text searchable: NFC, expanded ligatures, no invisible characters, words
// broken across lines glued back together.

const LIGATURES = /[\uFB00-\uFB06]/g;
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]|(?![\n\t])\p{Cc}/gu;
const UNREADABLE = /[\p{Co}\uFFFD]/gu;
const WORD = /\p{L}+(?:['’ʼ-]\p{L}+)*/gu;
// Starts at the first letter of a word and always matches there, so no position is scanned twice.
const LINE_HYPHEN = /(\p{L}+)(?:[-\u2010]\n(\p{Ll}+))?/gu;

// Unicode normalization reorders combining marks in quadratic time, so their runs are cut to the
// length of the "stream-safe" format. Real text never comes close.
const MARK_FLOOD = /(\p{M}{30})\p{M}+/gu;

export interface CleanedText {
  text: string;
  /** Number of dropped glyphs that had no Unicode mapping. */
  unreadable: number;
}

/** Character-level clean-up of one page. */
export function cleanText(raw: string): CleanedText {
  let unreadable = 0;
  const text = raw
    .replace(/\r\n?|[\u2028\u2029\v\f]/g, '\n')
    .replace(LIGATURES, (c) => c.normalize('NFKC'))
    .replace(/\u00AD\n?/g, '')
    .replace(INVISIBLE, '')
    .replace(UNREADABLE, () => {
      unreadable += 1;
      return '';
    })
    .replace(MARK_FLOOD, '$1')
    .normalize('NFC')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, unreadable };
}

/**
 * Join words hyphenated at the end of a line. The hyphen stays when the document spells the
 * word with it elsewhere («соціально-економічний»).
 * `breathe` is awaited between pages.
 */
export async function dehyphenate(
  pages: readonly string[],
  breathe: () => Promise<void>,
): Promise<string[]> {
  const hyphenated = new Set<string>();
  for (const page of pages) {
    await breathe();
    for (const [word] of page.matchAll(WORD)) {
      if (word.includes('-')) hyphenated.add(word.toLowerCase());
    }
  }
  const joined: string[] = [];
  for (const page of pages) {
    await breathe();
    joined.push(
      page.replace(LINE_HYPHEN, (match, left: string, right: string | undefined) => {
        if (right === undefined) return match;
        const spelled = `${left}-${right}`;
        return hyphenated.has(spelled.toLowerCase()) ? spelled : `${left}${right}`;
      }),
    );
  }
  return joined;
}

/** A page with no letters (a scan, or just a page number) has nothing to search. */
export function hasSearchableText(text: string): boolean {
  return /\p{L}/u.test(text);
}
