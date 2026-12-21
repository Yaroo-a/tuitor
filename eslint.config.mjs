// Shared flat config for the whole monorepo. Each workspace package runs `eslint .`;
// ESLint finds this file by walking up from the linted files.
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig(
  {
    ignores: ['**/node_modules/', '**/dist/', '**/out/', '**/coverage/', '**/.vite/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: rootDir,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/desktop/src/renderer/**', 'packages/{board,ui,pet}/**'],
    languageOptions: { globals: globals.browser },
  },
  prettier,
);
