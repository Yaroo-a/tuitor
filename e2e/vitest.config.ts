// e2e of the desktop app: Playwright-Electron driven from vitest. Run with `pnpm e2e`.
// Never calls a real model or the network: the provider is the fake agent from @tutor/testkit.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      '@tutor/contracts': fileURLToPath(
        new URL('../packages/contracts/src/index.ts', import.meta.url),
      ),
      '@tutor/testkit/electron': fileURLToPath(
        new URL('../packages/testkit/src/electron.ts', import.meta.url),
      ),
      '@tutor/testkit': fileURLToPath(new URL('../packages/testkit/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['specs/**/*.e2e.ts'],
    globalSetup: ['./global-setup.ts'],
    // One Electron app at a time: a launch is heavy and the single-instance lock is per profile.
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
