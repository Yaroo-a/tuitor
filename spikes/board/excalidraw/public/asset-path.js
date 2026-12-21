// Must run before Excalidraw loads: fonts come from ./fonts/ next to index.html, never a CDN.
// Absolute URL on purpose: Excalidraw resolves a relative "./" against location.origin, which is
// the string "null" under file:// (ExcalidrawFontFace.normalizeBaseUrl).
window.EXCALIDRAW_ASSET_PATH = new URL('./', location.href).href;
