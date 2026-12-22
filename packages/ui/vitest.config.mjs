import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Tests here only need the in-memory fake session. The `@tutor/testkit` barrel also
      // resolves `file:` URLs at import time, which fails under jsdom.
      '@tutor/testkit': fileURLToPath(new URL('../testkit/src/fake-session.ts', import.meta.url)),
    },
  },
});
