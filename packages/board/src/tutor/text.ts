// Plain tutor text → wrapped lines and an estimated box. Pure (no DOM), so layout stays a
// pure function. The estimate uses an average glyph width of the hand-drawn font; Excalidraw
// measures the real text element itself, the layout only reserves room for it. Exact
// measurement is BOARD-02.

export const TEXT_FONT_SIZE = 20;
export const TEXT_LINE_HEIGHT = 1.25;
/** Average glyph width of Excalifont relative to the font size (Latin + Cyrillic). */
export const AVG_GLYPH = 0.62;

export interface WrappedText {
  text: string;
  lines: number;
  w: number;
  h: number;
}

/** Greedy word wrap to `maxWidth` px; words longer than a line are hard-broken. */
export function wrapText(text: string, maxWidth: number, fontSize = TEXT_FONT_SIZE): WrappedText {
  const glyph = fontSize * AVG_GLYPH;
  const maxChars = Math.max(1, Math.floor(maxWidth / glyph));
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > maxChars) {
        if (line) {
          out.push(line);
          line = '';
        }
        out.push(w.slice(0, maxChars));
        w = w.slice(maxChars);
      }
      if (!line) line = w;
      else if (line.length + 1 + w.length <= maxChars) line += ` ${w}`;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  const longest = Math.max(...out.map((l) => l.length));
  return {
    text: out.join('\n'),
    lines: out.length,
    w: Math.ceil(Math.min(maxWidth, longest * glyph)),
    h: Math.ceil(out.length * fontSize * TEXT_LINE_HEIGHT),
  };
}
