// e2e of the Electron service host (SHELL-03): same harness as `e2e/` (@tutor/testkit, fake ACP
// agent, Playwright-Electron, headless), kept under scripts/ because e2e/ belongs to qa.
// Run: `pnpm e2e:shell` (Linux: --ozone-platform=headless; CI: TUTOR_E2E_OZONE=x11 under Xvfb).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromRoot = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      '@tutor/contracts': fromRoot('packages/contracts/src/index.ts'),
      '@tutor/testkit/electron': fromRoot('packages/testkit/src/electron.ts'),
      '@tutor/testkit': fromRoot('packages/testkit/src/index.ts'),
    },
  },
  test: {
    include: ['*.e2e.ts'],
    globalSetup: [fromRoot('e2e/global-setup.ts')],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
