// Text of a diagram → wrapped lines and their box (BOARD-11). Pure. Diagram texts keep the box the
// layout gives them, and Excalidraw cuts off what stands out of it, so the average glyph width of
// `../tutor/text` is not enough: capitals are up to 1.5 times wider.
import { TEXT_LINE_HEIGHT, type WrappedText } from '../tutor/text';

/** Advance widths of Excalifont in hundredths of the font size, rounded up to the next 5. */
const ADVANCES: Readonly<Record<string, string>> = {
  20: '·',
  25: "'ilії",
  30: ',.:;|',
  35: '!j’ј',
  40: ' "',
  45: '1()-rгѓґ',
  50: '?[]fт',
  55: '*+<=>IL^ceknpqsuvy{}×ІЇвезийклнрсуцчьэєѕќѝўџ',
  60: '47/HJVY\\`abghotxzЃЈЎГНПУЧабдмопхъяѐёҐ',
  65: '35689CKNSXd«ЅЌЍЏБЗИЙКСХЦЬЭЯжфђћ',
  70: '02AFP_mw~»ЄАЛРФЪшщы',
  75: '$&ERU–…€ЀЁЂЋДЕюњ',
  80: '#BDGMOQWВМОШЩЫ',
  85: '@ZЖљ',
  90: 'TЊТЮ',
  95: '%—',
  105: 'Љ',
  110: '№',
};
const ADVANCE = new Map(
  Object.entries(ADVANCES).flatMap(([w, chars]) => [...chars].map((c) => [c, Number(w) / 100])),
);
/** The widest glyphs of the font, and what other fonts draw instead of it (CJK, emoji). */
const UNKNOWN = 1.3;

/** Width of one line; never less than the browser draws. */
export function lineWidth(line: string, fontSize: number): number {
  let w = 0;
  for (const c of line) w += ADVANCE.get(c) ?? UNKNOWN;
  return w * fontSize;
}

export const longestWord = (text: string, fontSize: number): number =>
  Math.max(...text.split(/\s+/).map((w) => lineWidth(w, fontSize)));

export const longestLine = (text: string, fontSize: number): number =>
  Math.max(...text.split(/\r?\n/).map((l) => lineWidth(l, fontSize)));

/** Greedy word wrap; only a word wider than a whole line is broken. */
export function wrapDiagramText(text: string, maxWidth: number, fontSize: number): WrappedText {
  const fits = (line: string) => lineWidth(line, fontSize) <= maxWidth;
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && fits(`${line} ${word}`)) {
        line += ` ${word}`;
        continue;
      }
      if (line) out.push(line);
      line = word;
      if (fits(word)) continue;
      line = '';
      for (const c of word) {
        if (line && !fits(line + c)) {
          out.push(line);
          line = '';
        }
        line += c;
      }
    }
    out.push(line);
  }
  return {
    text: out.join('\n'),
    lines: out.length,
    w: Math.ceil(Math.max(...out.map((l) => lineWidth(l, fontSize)))),
    h: Math.ceil(out.length * fontSize * TEXT_LINE_HEIGHT),
  };
}
