// Vite plugin for hosts of @tutor/board (renderer build of the desktop app, the self-test).
// - Excalidraw's fonts are served locally next to index.html (`fonts/…`), never from esm.sh.
//   Xiaolai (CJK, 13 MB) is not shipped (QUESTIONS п.19): CJK text falls back to a system font.
// - Excalidraw appends a remote fallback (`https://esm.sh/@excalidraw/excalidraw@…/dist/prod/`)
//   to the `src` of every font face it registers. Under our CSP each such URL is a blocked
//   load and a console error; without a CSP it would be a network request. The fallback is cut
//   out of Excalidraw's code at build time (and in the dev pre-bundle), so no remote font load
//   is ever attempted. If a new Excalidraw version changes that code, the build fails loudly
//   instead of silently shipping the fallback again.
// - Excalidraw's five stroke colours give way to ours (BOARD-18, `patchStrokePicks`).
// - Excalidraw's three stroke widths come from the board (BOARD-20, `patchStrokeWidths`).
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

/** Remote origin Excalidraw falls back to for fonts. */
export const REMOTE_FONT_ORIGIN = 'https://esm.sh/';

/** The pen colours, shared with `src/pen-colors.ts`. */
const PEN_PALETTE = require('../src/pen-palette.json');

const EXCALIDRAW_DIST = /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]/;
// `urls.push(new URL(assetUrl, X.ASSETS_FALLBACK_URL))` (dev) and its minified form (prod).
const FALLBACK_PUSH =
  /[\w$]+\.push\(\s*new URL\(\s*[\w$]+\s*,\s*[\w$]+\.ASSETS_FALLBACK_URL\s*\)\s*\)/g;

/**
 * Removes Excalidraw's remote font fallback from one module. Returns the patched code, `null`
 * when the module has nothing to patch, or throws when it references the fallback in a shape
 * this patch does not know (an Excalidraw upgrade must be looked at, not shipped blindly).
 * @param {string} code
 * @param {string} id
 * @returns {string | null}
 */
export function stripRemoteFontFallback(code, id) {
  if (!code.includes('ASSETS_FALLBACK_URL') && !code.includes(REMOTE_FONT_ORIGIN)) return null;
  const patched = code
    .replace(FALLBACK_PUSH, 'void 0')
    // The constant itself stays (dead) but no longer names a remote host.
    .replaceAll(REMOTE_FONT_ORIGIN, 'tutor-offline:/');
  if (/\.push\([^)]*ASSETS_FALLBACK_URL/.test(patched) || patched.includes('esm.sh')) {
    throw new Error(
      `@tutor/board/vite: unknown Excalidraw font fallback in ${id}; update stripRemoteFontFallback`,
    );
  }
  return patched;
}

// `STROKE_WIDTH = { thin: 1, bold: 2, extraBold: 4 }`: the values of the three width buttons.
const STROKE_WIDTH = /\{\s*thin:\s*1,\s*bold:\s*2,\s*extraBold:\s*4,?\s*\}/g;
const STROKE_WIDTH_GLOBAL = '__tutorStrokeWidths';

/**
 * Excalidraw has no option for the widths it offers (BOARD-20). The constant becomes getters that
 * ask the board (`src/stroke-width.ts`), so they can follow the tool.
 * @param {string} code
 * @returns {string | null}
 */
export function patchStrokeWidths(code) {
  const getter = (name, own) =>
    `get ${name}(){return globalThis.${STROKE_WIDTH_GLOBAL}?.("${name}")??${own}}`;
  const patched = code.replace(
    STROKE_WIDTH,
    `{${[getter('thin', 1), getter('bold', 2), getter('extraBold', 4)].join(',')}}`,
  );
  return patched === code ? null : patched;
}

// `[P.black, P.red[I], P.green[I], P.blue[I], P.yellow[I]]`: the stroke colours in the panel.
const STROKE_PICKS =
  /\[\s*([\w$]+)\.black(?:,\s*\1\.(?:red|green|blue|yellow)\[[\w$]+\]){4},?\s*\]/g;
const PEN_PICKS = JSON.stringify(Object.values(PEN_PALETTE));

/**
 * Excalidraw has no option for the colours it offers (BOARD-18).
 * @param {string} code
 * @returns {string | null}
 */
export function patchStrokePicks(code) {
  const patched = code.replace(STROKE_PICKS, () => PEN_PICKS);
  return patched === code ? null : patched;
}

// `title: C, onClick: …, "data-testid": `color-top-pick-${C}``: a colour button of the panel.
const COLOR_TITLE = /title:\s*([\w$]+)(?=,\s*onClick:[^"]{1,60}"data-testid":\s*`color-top-pick-)/g;
const COLOR_NAME_GLOBAL = '__tutorColorName';

/**
 * Colour buttons are called by their hex value; the board knows names (`src/pen-colors.ts`).
 * @param {string} code
 * @returns {string | null}
 */
export function patchColorNames(code) {
  const patched = code.replace(
    COLOR_TITLE,
    (_, color) => `title:globalThis.${COLOR_NAME_GLOBAL}?.(${color})??${color}`,
  );
  return patched === code ? null : patched;
}

/** Rolldown/Vite transform shared by the build and the dev dependency pre-bundle. */
const offlineFontsTransform = {
  name: 'tutor-board-excalidraw-offline-fonts',
  /** @param {string} code @param {string} id */
  transform(code, id) {
    if (!EXCALIDRAW_DIST.test(id)) return null;
    const offline = stripRemoteFontFallback(code, id) ?? code;
    const widths = patchStrokeWidths(offline) ?? offline;
    const picks = patchStrokePicks(widths) ?? widths;
    const patched = patchColorNames(picks) ?? picks;
    return patched === code ? null : { code: patched, map: null };
  },
};

/** @returns {import('vite').Plugin} */
export function excalidrawAssets() {
  const fontsDir = excalidrawFontsDir();
  let outDir = 'dist';
  return {
    name: 'tutor-board-excalidraw-assets',
    enforce: 'pre',
    config() {
      return {
        define: { 'process.env.IS_PREACT': JSON.stringify('false') },
        // `vite dev` pre-bundles Excalidraw; plugin transforms do not run there.
        optimizeDeps: { rolldownOptions: { plugins: [offlineFontsTransform] } },
      };
    },
    transform: offlineFontsTransform.transform,
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((out) => out.type === 'chunk');
      if (chunks.some((c) => Object.keys(c.modules).some((id) => EXCALIDRAW_DIST.test(id)))) {
        if (!chunks.some((c) => c.code.includes(STROKE_WIDTH_GLOBAL + '?.'))) {
          this.error(
            '@tutor/board/vite: Excalidraw stroke widths not found; update patchStrokeWidths',
          );
        }
        if (!chunks.some((c) => c.code.includes(COLOR_NAME_GLOBAL + '?.'))) {
          this.error(
            '@tutor/board/vite: Excalidraw colour buttons not found; update patchColorNames',
          );
        }
        // Minifiers choose the quotes; a list of all colours in this order is only in the panel.
        const picks = new RegExp(Object.values(PEN_PALETTE).join('["\'`],\\s*["\'`]'));
        if (!chunks.some((c) => picks.test(c.code))) {
          this.error('@tutor/board/vite: Excalidraw colours not found; update patchStrokePicks');
        }
      }
      for (const [name, out] of Object.entries(bundle)) {
        if (out.type === 'chunk' && out.code.includes(REMOTE_FONT_ORIGIN)) {
          this.error(`remote font origin ${REMOTE_FONT_ORIGIN} left in ${name}`);
        }
      }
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
