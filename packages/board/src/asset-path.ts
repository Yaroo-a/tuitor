// Excalidraw loads its fonts from `window.EXCALIDRAW_ASSET_PATH` (otherwise from esm.sh). The
// app serves them next to its index.html (`fonts/…`, copied by `@tutor/board/vite`), so the
// default is the page's own directory. Absolute on purpose: Excalidraw resolves a relative "./"
// against `location.origin`, which is the string "null" under file:// (ADR 0005).
// Imported first by the package entry, before Excalidraw registers its font faces.
// A host page may set its own path before loading the board; it is kept then.

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

if (typeof window !== 'undefined' && window.EXCALIDRAW_ASSET_PATH === undefined) {
  window.EXCALIDRAW_ASSET_PATH = new URL('./', window.location.href).href;
}

export {};
