import type { Db } from '../database.js';
import { stemsOf } from './stemmer.js';
import { normalizeText, tokenize } from './text.js';

/** Bounds of one query, so that pasted text cannot build an unbounded MATCH expression. */
const MAX_TOKENS = 32;
const MAX_FORMS = 64;
const MAX_PHRASES = 128;
/** Question words that would otherwise have to be on the page too. */
const STOP_WORDS = new Set(
  (
    'а або але в від для до же з за зі і й із на над не ні по про та то у чи що це як яка який яке ' +
    'які таке коли чому де є ' +
    'a an and are as at be by for from how in is it of on or that the this to was what when where ' +
    'which why with'
  ).split(' '),
);

const VOCAB = 'materials_vocab';

function quote(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function anyOf(expressions: readonly string[]): string {
  return expressions.length === 1 ? expressions[0]! : `(${expressions.join(' OR ')})`;
}

/**
 * Every indexed word that is a form of `token`. The index keeps the words as written; the
 * vocabulary of the FTS table is filtered through the stemmer at query time.
 */
function wordForms(db: Db, token: string): string[] {
  const stems = new Set(stemsOf(token));
  // Every alternation of the stemmer leaves the first two letters alone.
  const prefix = token.slice(0, 2);
  const end =
    prefix.slice(0, -1) + String.fromCodePoint(prefix.codePointAt(prefix.length - 1)! + 1);
  const terms = db
    .prepare(`SELECT term FROM temp.${VOCAB} WHERE term >= ? AND term < ?`)
    .pluck()
    .iterate(prefix, end) as IterableIterator<string>;
  const forms = [token];
  for (const term of terms) {
    if (forms.length >= MAX_FORMS) break;
    if (term !== token && stemsOf(term).some((stem) => stems.has(stem))) forms.push(term);
  }
  return forms;
}

export interface QueryOptions {
  /** The last word is still being typed: match it as a prefix too. */
  asYouType?: boolean | undefined;
}

/**
 * MATCH expressions for a free-text query, one per word (a phrase for «IS-LM» or «2,5»). Only
 * quoted tokens reach FTS5, so no input can use its query syntax or raise a syntax error.
 */
export function matchGroups(db: Db, query: string, options: QueryOptions = {}): string[] {
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS temp.${VOCAB} USING fts5vocab('main', 'materials_fts', 'row')`,
  );
  let budget = MAX_TOKENS;
  const words: string[][] = [];
  for (const chunk of normalizeText(query).split(/\s+/u)) {
    const tokens = tokenize(chunk).slice(0, budget);
    budget -= tokens.length;
    if (tokens.length > 0) words.push(tokens);
  }
  const meaningful = words.filter((w) => w.length > 1 || !STOP_WORDS.has(w[0]!));
  const chosen = meaningful.length > 0 ? meaningful : words;

  return chosen.map((tokens, index) => {
    const forms = tokens.map((token) => wordForms(db, token));
    const typing = options.asYouType === true && index === chosen.length - 1;
    const prefix = typing ? tokens.at(-1)! : undefined;
    const combos = forms.reduce((n, f) => n * f.length, 1);
    if (tokens.length > 1 && combos <= MAX_PHRASES) {
      const phrases = forms.reduce<string[][]>(
        (acc, f) => acc.flatMap((head) => f.map((form) => [...head, form])),
        [[]],
      );
      const exact = phrases.map((p) => quote(p.join(' ')));
      if (prefix !== undefined) exact.push(`${quote(tokens.join(' '))}*`);
      return anyOf(exact);
    }
    const groups = forms.map((f, i) => {
      const terms = f.map(quote);
      if (prefix !== undefined && i === forms.length - 1) terms.push(`${quote(prefix)}*`);
      return anyOf(terms);
    });
    return groups.length === 1 ? groups[0]! : `(${groups.join(' AND ')})`;
  });
}
