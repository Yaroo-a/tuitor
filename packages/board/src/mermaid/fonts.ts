// The packages that compile this source with their own settings need the declaration of `?inline`.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- a .d.ts cannot be imported
/// <reference path="../env.d.ts" />

// The board's hand-drawn font for Mermaid pictures (BOARD-11). An SVG shown as an image cannot use
// the fonts of the page, so the subsets it needs go inside it. The page gets the same files under
// the same name, because Mermaid measures its labels there. Part of the lazy Mermaid chunk.
// Paths and ranges are those of Excalidraw 0.18.1; a build without the files fails.
import latin from '../../node_modules/@excalidraw/excalidraw/dist/prod/fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2?inline';
import cyrillic from '../../node_modules/@excalidraw/excalidraw/dist/prod/fonts/Excalifont/Excalifont-Regular-b9dcf9d2e50a1eaf42fc664b50a3fd0d.woff2?inline';
import greek from '../../node_modules/@excalidraw/excalidraw/dist/prod/fonts/Excalifont/Excalifont-Regular-41b173a47b57366892116a575a43e2b6.woff2?inline';

export const DIAGRAM_FONT = 'Tutor Diagram';

const SUBSETS = [
  {
    url: latin,
    range:
      'U+20-7e,U+a0-a3,U+a5-a6,U+a8-ab,U+ad-b1,U+b4,U+b6-b8,U+ba-ff,U+131,U+152-153,U+2bc,U+2c6,U+2da,U+2dc,U+304,U+308,U+2013-2014,U+2018-201a,U+201c-201e,U+2020,U+2022,U+2024-2026,U+2030,U+2039-203a,U+20ac,U+2122,U+2212',
    used: () => true,
  },
  {
    url: cyrillic,
    range: 'U+400-45f,U+490-491,U+2116',
    used: (text: string) => /[\u0400-\u045f\u0490\u0491\u2116]/.test(text),
  },
  {
    url: greek,
    range: 'U+37e,U+384-38a,U+38c,U+38e-393,U+395-3a1,U+3a3-3a8,U+3aa-3cf,U+3d7',
    used: (text: string) => /[\u0370-\u03ff]/.test(text),
  },
];

let loaded: Promise<unknown> | null = null;

/** Make the font known to the page. */
export function loadDiagramFont(): Promise<unknown> {
  loaded ??= Promise.all(
    SUBSETS.map(async ({ url, range }) => {
      const face = new FontFace(DIAGRAM_FONT, `url(${url})`, { unicodeRange: range });
      await face.load();
      document.fonts.add(face);
    }),
  ).catch((error: unknown) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

/** `@font-face` rules of the subsets this text needs. */
export const diagramFontCss = (text: string): string =>
  SUBSETS.filter((s) => s.used(text))
    .map(
      ({ url, range }) =>
        `@font-face{font-family:"${DIAGRAM_FONT}";src:url(${url}) format("woff2");unicode-range:${range}}`,
    )
    .join('');
