// What of a Mermaid text from the model may reach Mermaid (BOARD-11). Pure, loaded with the board.
//
// The text is untrusted. Settings are ours alone, so configuration blocks are cut out; anything
// that names an outside resource is refused before Mermaid puts it into the page.
import { BoardApiError } from '../errors';

/** Mermaid lays out on the drawing thread and cannot be interrupted: size is the real limit. */
export const MAX_MERMAID_CHARS = 6_000;
export const MAX_MERMAID_EDGES = 120;

export type MermaidErrorReason =
  'syntax' | 'too_large' | 'external' | 'type' | 'unsafe' | 'relative_date' | 'timeout';

/** `message` is made of fixed sentences and numbers only, so it is safe to show to the model. */
export function mermaidError(
  reason: MermaidErrorReason,
  message: string,
  more: Readonly<Record<string, unknown>> = {},
): BoardApiError {
  const code =
    reason === 'type' || reason === 'unsafe'
      ? 'unsupported_primitive'
      : reason === 'timeout'
        ? 'render_failed'
        : 'invalid_input';
  return new BoardApiError(code, `Mermaid: ${message}`, {
    kind: 'diagram',
    diagram: 'mermaid',
    reason,
    ...more,
  });
}

const FRONTMATTER = /^\s*---[^\S\n]*\n[\s\S]*?\n[^\S\n]*---[^\S\n]*(?:\n|$)/;
const DIRECTIVE = /%%\{[\s\S]*?\}%%/g;
const EXTERNAL =
  /[a-z][a-z0-9+.-]*:\/\/|url\s*\(|\b(?:javascript|vbscript|data)\s*:\s*\S*[,(]|@import|<\s*(?:script|img|image|iframe|object|embed|link|style|svg)\b/i;
/** Pictures and icon packs in node metadata: `A@{ img: "…" }`. */
const NODE_PICTURE = /@\{[^}]*\b(?:img|icon)\s*:/i;
/** An escape could hide `url(` from the check above. */
const ESCAPED_STYLE = /^\s*(?:style|classDef|linkStyle|cssClass|todayMarker)\b.*\\/im;

/** Blank lines take the place of what is cut out, so line numbers in errors stay right. */
const blank = (text: string) => text.replace(/[^\n]+/g, '');

/** Returns the text to render, without any configuration. */
export function cleanMermaidSource(src: string): string {
  if (src.length > MAX_MERMAID_CHARS) {
    throw mermaidError(
      'too_large',
      `the text is longer than ${MAX_MERMAID_CHARS} characters; split the diagram.`,
    );
  }
  const code = src.replace(/\r\n?/g, '\n').replace(FRONTMATTER, blank).replace(DIRECTIVE, blank);
  if (code.includes('%%{') || /^\s*---/.test(code)) {
    throw mermaidError('syntax', 'an unfinished configuration block; send the diagram only.');
  }
  if (EXTERNAL.test(code) || NODE_PICTURE.test(code) || ESCAPED_STYLE.test(code)) {
    throw mermaidError('external', 'links, pictures, icons and HTML are not allowed.');
  }
  if (/\$\$[\s\S]*\$\$/.test(code)) {
    throw mermaidError('unsafe', 'formulas are not supported; add them as a text with latex.');
  }
  if (code.trim() === '') throw mermaidError('syntax', 'the text has no diagram.');
  return code;
}
