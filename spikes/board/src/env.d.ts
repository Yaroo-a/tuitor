declare module 'virtual:katex-inline-css' {
  /** KaTeX CSS with woff2 fonts inlined as data: URLs. */
  export const withFonts: string;
  /** KaTeX CSS without any @font-face (control for the font check). */
  export const withoutFonts: string;
}
