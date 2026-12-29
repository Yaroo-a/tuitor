// Code of the worker thread that runs pdf.js. It is a string so that it survives any bundling of
// the main process. A separate thread gives a real timeout and cancellation (pdf.js can spin
// synchronously), a heap limit, and keeps the main process responsive.
export const PDF_WORKER_SOURCE = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { readFile } = require('node:fs/promises');

let ready = false;

async function main() {
  // pdf.js treats any Electron process type other than "browser" as not being Node.
  if (process.type && process.type !== 'browser') {
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true });
  }
  const pdfjs = await import(workerData.libUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = workerData.workerUrl;
  // Now, not inside getDocument: a wrong folder must not look like a damaged document.
  await import(workerData.workerUrl);
  const data = new Uint8Array(await readFile(workerData.file));
  ready = true;
  parentPort.postMessage({ type: 'ready' });
  const task = pdfjs.getDocument({
    data,
    cMapUrl: workerData.cMapDir,
    cMapPacked: true,
    standardFontDataUrl: workerData.fontDir,
    useSystemFonts: false,
    useWorkerFetch: false,
    useWasm: false,
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    stopAtErrors: false,
    maxImageSize: 0,
    verbosity: 0,
  });
  const doc = await task.promise;
  if (doc.numPages > workerData.maxPages) {
    parentPort.postMessage({ type: 'error', code: 'too_many_pages' });
    return;
  }
  let chars = 0;
  for (let number = 1; number <= doc.numPages; number += 1) {
    let text = null;
    try {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      text = content.items
        .map((item) => (typeof item.str === 'string' ? item.str + (item.hasEOL ? '\\n' : '') : ''))
        .join('');
      page.cleanup();
    } catch {
      // Reported as a failed page.
    }
    chars += text === null ? 0 : text.length;
    if (chars > workerData.maxTextChars) {
      parentPort.postMessage({ type: 'error', code: 'text_too_large' });
      return;
    }
    parentPort.postMessage({ type: 'page', text });
  }
  parentPort.postMessage({ type: 'done' });
}

main().catch((error) => {
  const content = error && error.name === 'PasswordException' ? 'encrypted' : 'corrupted';
  const code = ready ? content : 'unavailable';
  parentPort.postMessage({ type: 'error', code });
});
`;
