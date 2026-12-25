#!/usr/bin/env node
// Offscreen screenshots of the app shell with a fake preload: no agent, no model. Needs a
// built renderer (`pnpm --filter @tutor/desktop build`). The window is never shown (headless
// ozone, no GPU). One Electron process takes all the shots.
//   node packages/ui/scripts/capture-evidence.mjs                # the tracked PNGs in evidence/
//   node packages/ui/scripts/capture-evidence.mjs --all <dir>    # every screen, size and theme
//   node packages/ui/scripts/capture-evidence.mjs --all <dir> --scale 1.25  # another display scale
//   node packages/ui/scripts/capture-evidence.mjs --check        # layout, font, pixel art (also with --scale)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const electron = createRequire(join(root, 'apps/desktop/package.json'))('electron');
const all = process.argv[2] === '--all';
const check = process.argv[2] === '--check';
const scaleAt = process.argv.indexOf('--scale');
const scale = scaleAt < 0 ? '1' : process.argv[scaleAt + 1];

const result = spawnSync(
  electron,
  [
    join(here, check ? 'check-shell-main.cjs' : 'evidence-main.cjs'),
    '--ozone-platform=headless',
    '--disable-gpu',
    '--no-sandbox',
  ],
  {
    encoding: 'utf8',
    timeout: 240_000,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      TUTOR_EVIDENCE_SCALE: scale,
      TUTOR_EVIDENCE_HTML: join(root, 'apps/desktop/out/renderer/index.html'),
      TUTOR_EVIDENCE_OUT: all ? resolve(process.argv[3] ?? '.') : join(here, '../evidence'),
      TUTOR_EVIDENCE_ALL: all ? '1' : '0',
    },
  },
);
const tag = check ? 'CHECK ' : 'EVIDENCE ';
const line = result.stdout?.split('\n').find((l) => l.startsWith(tag));
if (!line) console.error(`[evidence] no result\n${result.stderr?.slice(0, 1500)}`);
else console.log(`[evidence] ${line.slice(tag.length)}`);
process.exit(line && !(check && line !== 'CHECK []') ? 0 : 1);
