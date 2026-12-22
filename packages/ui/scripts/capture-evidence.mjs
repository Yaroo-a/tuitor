#!/usr/bin/env node
// Offscreen screenshots of the lesson layout (UI-01): light, dark, dark with the chat
// collapsed. Needs a built renderer (`pnpm --filter @tutor/desktop build`). The window is
// never shown (headless ozone, no GPU).
//   node packages/ui/scripts/capture-evidence.mjs
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const electron = createRequire(join(root, 'apps/desktop/package.json'))('electron');
const html = join(root, 'apps/desktop/out/renderer/index.html');
const shots = [
  ['light', 'light', '0'],
  ['dark', 'dark', '0'],
  ['dark-chat-collapsed', 'dark', '1'],
];

let failed = false;
for (const [name, theme, collapse] of shots) {
  const result = spawnSync(
    electron,
    [join(here, 'evidence-main.cjs'), '--ozone-platform=headless', '--disable-gpu', '--no-sandbox'],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        TUTOR_EVIDENCE_HTML: html,
        TUTOR_EVIDENCE_OUT: join(here, '../evidence', `${name}.png`),
        TUTOR_EVIDENCE_THEME: theme,
        TUTOR_EVIDENCE_COLLAPSE: collapse,
      },
    },
  );
  const line = result.stdout.split('\n').find((l) => l.startsWith('EVIDENCE '));
  if (!line) {
    failed = true;
    console.error(`[evidence] ${name}: no result\n${result.stderr.slice(0, 1500)}`);
  } else console.log(`[evidence] ${name}: ${line.slice(9)}`);
}
process.exit(failed ? 1 : 0);
