import type { Plugin } from 'vite';

/** Font families that are never shipped (Xiaolai, CJK). */
export declare const EXCLUDED_FONTS: readonly string[];
/** Directory of Excalidraw's bundled fonts. */
export declare function excalidrawFontsDir(): string;
/** Serves/copies Excalidraw fonts locally (without Xiaolai) and defines process.env.IS_PREACT. */
export declare function excalidrawAssets(): Plugin;
