// Text normalisation shared by indexing and querying: both sides must agree on the tokens that
// `unicode61 remove_diacritics 2` produces.

/** An apostrophe between two letters, in any of the spellings keyboards and PDFs produce. */
const APOSTROPHE = /(?<=\p{L}\p{M}*)['’‘ʼʹ′`´](?=\p{L})/gu;
/** Stress mark of dictionaries and lecture slides («зага́льний»). */
const STRESS_MARK = /\u0301/g;
const TOKEN = /[\p{L}\p{M}\p{N}\p{Co}]+/gu;

/**
 * NFC, no stress marks, and U+02BC for every apostrophe inside a word. U+02BC is a letter, so
 * «комп'ютер» stays one token whatever the source used.
 */
export function normalizeText(text: string): string {
  return text.normalize('NFC').replace(STRESS_MARK, '').replace(APOSTROPHE, 'ʼ');
}

/** Lower-case tokens of normalised text, folded like the FTS5 tokenizer folds Latin letters. */
export function tokenize(text: string): string[] {
  const tokens = text.match(TOKEN) ?? [];
  return tokens.map((token) => {
    const lower = token.toLowerCase();
    return /^\p{Script=Latin}/u.test(lower) ? lower.normalize('NFD').replace(/\p{M}/gu, '') : lower;
  });
}
