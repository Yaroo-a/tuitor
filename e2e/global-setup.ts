// Builds the desktop app once before the e2e run (skip with TUTOR_E2E_NO_BUILD=1 when it is
// already built).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildDesktop, DESKTOP_DIR, electronExecutable } from '@tutor/testkit/electron';

export default function setup(): void {
  electronExecutable();
  if (
    process.env['TUTOR_E2E_NO_BUILD'] === '1' &&
    existsSync(join(DESKTOP_DIR, 'out/main/index.js'))
  ) {
    return;
  }
  buildDesktop();
}
