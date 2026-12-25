#!/usr/bin/env node
// Offscreen screenshots of the app shell (UI-15) with a fake preload: no agent, no model. Needs a
// built renderer (`pnpm --filter @tutor/desktop build`). The window is never shown (headless
// ozone, no GPU). One Electron process takes all the shots.
//   node packages/ui/scripts/capture-evidence.mjs                # the tracked PNGs in evidence/
//   node packages/ui/scripts/capture-evidence.mjs --all <dir>    # every screen, size and theme
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const electron = createRequire(join(root, 'apps/desktop/package.json'))('electron');
const all = process.argv[2] === '--all';

const result = spawnSync(
  electron,
  [join(here, 'evidence-main.cjs'), '--ozone-platform=headless', '--disable-gpu', '--no-sandbox'],
  {
    encoding: 'utf8',
    timeout: 240_000,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      TUTOR_EVIDENCE_HTML: join(root, 'apps/desktop/out/renderer/index.html'),
      TUTOR_EVIDENCE_OUT: all ? resolve(process.argv[3] ?? '.') : join(here, '../evidence'),
      TUTOR_EVIDENCE_ALL: all ? '1' : '0',
    },
  },
);
const line = result.stdout?.split('\n').find((l) => l.startsWith('EVIDENCE '));
if (!line) console.error(`[evidence] no result\n${result.stderr?.slice(0, 1500)}`);
else console.log(`[evidence] ${line.slice(9)}`);
process.exit(line ? 0 : 1);
