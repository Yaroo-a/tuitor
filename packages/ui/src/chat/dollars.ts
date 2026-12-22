// Pandoc's rule for single dollars, so that prices stay text: `$...$` is math only if the opening
// `$` is followed by a non-space and the closing one is preceded by a non-space and not followed
// by a digit. `$$...$$` is always math.
//
// Dollars that are not math are swapped for a same-length placeholder before parsing (offsets are
// preserved) and restored in the parsed tree, so code can never end up with stray backslashes.
const PLACEHOLDER = '\uE000';

/** Code (fenced block or span), an escape, or a run of dollars. */
const TOKEN =
  /(?<=^[ \t>]*)(```+|~~~+)[\s\S]*?(?:\n[ \t>]*\1|$(?![\s\S]))|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\2(?!`)|\\[\s\S]|\$+/gm;

/** Index of the `$` closing the inline math opened at `open`, or -1. */
function closingDollar(source: string, open: number): number {
  if (!/\S/.test(source[open + 1] ?? '')) return -1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === '\n' && /^[ \t]*\n/.test(source.slice(i + 1, i + 80))) return -1;
    else if (source[i] === '$') {
      // The first dollar decides: if it cannot close, the opening one is literal.
      const closes = /\S/.test(source[i - 1] ?? '') && !/[\d$]/.test(source[i + 1] ?? '');
      return closes ? i : -1;
    }
  }
  return -1;
}

export function protectDollars(source: string): string {
  const chars = source.split('');
  const token = new RegExp(TOKEN);
  for (let match = token.exec(source); match; match = token.exec(source)) {
    if (match[0] === '$$') {
      const end = source.indexOf('$$', token.lastIndex);
      if (end >= 0) token.lastIndex = end + 2;
    } else if (match[0] === '$') {
      const close = closingDollar(source, match.index);
      if (close >= 0) token.lastIndex = close + 1;
      else chars[match.index] = PLACEHOLDER;
    }
  }
  return chars.join('');
}

interface Node {
  value?: unknown;
  url?: unknown;
  title?: unknown;
  alt?: unknown;
  children?: Node[];
}

function restore(node: Node): void {
  for (const key of ['value', 'url', 'title', 'alt'] as const) {
    const text = node[key];
    if (typeof text === 'string') node[key] = text.replaceAll(PLACEHOLDER, '$');
  }
  node.children?.forEach(restore);
}

/** Remark plugin undoing `protectDollars` in the syntax tree. */
export const remarkRestoreDollars = () => restore;
