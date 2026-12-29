import type { Plugin } from 'vite';

/** Font families that are never shipped (Xiaolai, CJK). */
export declare const EXCLUDED_FONTS: readonly string[];
/** Directory of Excalidraw's bundled fonts. */
export declare function excalidrawFontsDir(): string;
/**
 * Serves/copies Excalidraw fonts locally (without Xiaolai), strips Excalidraw's esm.sh font
 * fallback (build and dev pre-bundle) and defines process.env.IS_PREACT.
 */
export declare function excalidrawAssets(): Plugin;
/** Remote origin Excalidraw falls back to for fonts (removed at build time). */
export declare const REMOTE_FONT_ORIGIN: string;
/** Cuts Excalidraw's remote font fallback out of a module; `null` if nothing to patch. */
export declare function stripRemoteFontFallback(code: string, id: string): string | null;
/** Makes Excalidraw read its three stroke widths from the board; `null` if nothing to patch. */
export declare function patchStrokeWidths(code: string): string | null;
/** Puts our pen colours into Excalidraw's panel; `null` if nothing to patch. */
export declare function patchStrokePicks(code: string): string | null;
/** Gives the colour buttons names from the board; `null` if nothing to patch. */
export declare function patchColorNames(code: string): string | null;
