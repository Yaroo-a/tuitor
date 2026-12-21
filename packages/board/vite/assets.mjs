// Vite plugin for hosts of @tutor/board (renderer build of the desktop app, the self-test).
// - Excalidraw's fonts are served locally next to index.html (`fonts/…`), never from esm.sh.
//   Xiaolai (CJK, 13 MB) is not shipped (QUESTIONS п.19): CJK text falls back to a system font.
// - `process.env.IS_PREACT` is defined, as Excalidraw's build expects.
// Plain ESM (no TypeScript) so a Vite config can import it without a loader.
import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize, sep } from 'node:path';

const require = createRequire(import.meta.url);

/** Font families that are never shipped. */
export const EXCLUDED_FONTS = ['Xiaolai'];

/** Directory of Excalidraw's bundled fonts (the package has no ./package.json export). */
export function excalidrawFontsDir() {
  return join(dirname(require.resolve('@excalidraw/excalidraw')), 'fonts');
}

const excluded = (rel) =>
  EXCLUDED_FONTS.some((f) => rel === f || rel.startsWith(`${f}${sep}`) || rel.startsWith(`${f}/`));

/** @returns {import('vite').Plugin} */
export function excalidrawAssets() {
  const fontsDir = excalidrawFontsDir();
  let outDir = 'dist';
  return {
    name: 'tutor-board-excalidraw-assets',
    config() {
      return { define: { 'process.env.IS_PREACT': JSON.stringify('false') } };
    },
    configResolved(c) {
      outDir = c.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use('/fonts', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/')).replace(
          /^[/\\]+/,
          '',
        );
        const file = join(fontsDir, rel);
        if (
          rel.startsWith('..') ||
          excluded(rel) ||
          !existsSync(file) ||
          !statSync(file).isFile()
        ) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'font/woff2');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(fontsDir, join(outDir, 'fonts'), {
        recursive: true,
        filter: (src) => !excluded(src.slice(fontsDir.length).replace(/^[/\\]+/, '')),
      });
    },
  };
}
