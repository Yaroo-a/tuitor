import type { Db } from '../database.js';
import { stemsOf } from './stemmer.js';
import { normalizeText, tokenize } from './text.js';

/**
 * Bounds of one query, so that pasted text cannot stall the main process or build an unbounded
 * MATCH expression.
 */
export const MAX_TOKENS = 12;
const MAX_FORMS = 32;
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
 * The indexed words grouped by stem. The index keeps words as written, so the forms of a query
 * word are found by stemming the vocabulary of the FTS table. Reading it is the slow part: each
 * two-letter range is read once and kept until the database changes.
 */
export class Vocabulary {
  private version = '';
  private readonly ranges = new Map<string, Map<string, string[]>>();

  constructor(private readonly db: Db) {}

  /**
   * Call before a query: forget what was read if anything was written since. With `uncommitted`
   * nothing read before or during this query is reused.
   */
  refresh(uncommitted: boolean): void {
    this.db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS temp.${VOCAB} USING fts5vocab('main', 'materials_fts', 'row')`,
    );
    // `total_changes` counts our writes, `data_version` those of other connections.
    const version = uncommitted
      ? ''
      : [
          this.db.prepare('SELECT total_changes()').pluck().get(),
          this.db.pragma('data_version', { simple: true }),
        ].join(':');
    if (version !== '' && version === this.version) return;
    this.version = version;
    this.ranges.clear();
  }

  /** `token` and every indexed word that is a form of it. */
  forms(token: string): string[] {
    const stems = stemsOf(token);
    // Every alternation of the stemmer leaves the first two letters alone.
    const range = this.range(token.slice(0, 2));
    const forms = new Set([token]);
    for (const term of stems.flatMap((stem) => range.get(stem) ?? [])) {
      if (forms.size >= MAX_FORMS) break;
      forms.add(term);
    }
    return [...forms];
  }

  private range(prefix: string): Map<string, string[]> {
    const cached = this.ranges.get(prefix);
    if (cached) return cached;
    const byStem = new Map<string, string[]>();
    if (prefix !== '') {
      const last = prefix.codePointAt(prefix.length - 1)!;
      const terms = this.db
        .prepare(`SELECT term FROM temp.${VOCAB} WHERE term >= ? AND term < ?`)
        .pluck()
        .all(prefix, prefix.slice(0, -1) + String.fromCodePoint(last + 1)) as string[];
      for (const term of terms) {
        for (const stem of stemsOf(term)) {
          const group = byStem.get(stem);
          if (group) group.push(term);
          else byStem.set(stem, [term]);
        }
      }
    }
    this.ranges.set(prefix, byStem);
    return byStem;
  }
}

export interface QueryOptions {
  /** The last word is still being typed: match it as a prefix too. */
  asYouType?: boolean | undefined;
}

/**
 * MATCH expressions for a free-text query, one per word (a phrase for «IS-LM» or «2,5»). Only
 * quoted tokens reach FTS5, so no input can use its query syntax or raise a syntax error.
 */
export function matchGroups(
  vocabulary: Vocabulary,
  query: string,
  options: QueryOptions = {},
): string[] {
  const words = normalizeText(query)
    .split(/\s+/u)
    .map(tokenize)
    .filter((tokens) => tokens.length > 0);
  const meaningful = words.filter((w) => w.length > 1 || !STOP_WORDS.has(w[0]!));
  let budget = MAX_TOKENS;
  const chosen: string[][] = [];
  for (const word of meaningful.length > 0 ? meaningful : words) {
    if (budget <= 0) break;
    chosen.push(word.slice(0, budget));
    budget -= word.length;
  }
  return chosen.map((tokens, index) => {
    const forms = tokens.map((token) => vocabulary.forms(token));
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
