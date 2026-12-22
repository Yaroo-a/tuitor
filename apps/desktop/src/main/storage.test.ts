// Real better-sqlite3 (Node-API prebuild, the same binary Electron loads) and the real SQL
// migrations of @tutor/contracts.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppConfig, DEFAULT_APP_CONFIG } from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryLogger } from './logger.js';
import { DATABASE_FILE_NAME, openStorage } from './storage.js';

const require_ = createRequire(import.meta.url);
const migrationsDir = join(dirname(require_.resolve('@tutor/contracts')), 'db', 'migrations');

let userData: string;
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'tutor-storage-'));
});
afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

describe('openStorage', () => {
  it('creates the DB in userData, migrates once, and is idempotent on reopen', () => {
    const logger = createMemoryLogger();
    const first = openStorage({
      userDataDir: userData,
      migrationsDir,
      config: DEFAULT_APP_CONFIG,
      logger,
    });
    expect(first.file).toBe(join(userData, DATABASE_FILE_NAME));
    expect(first.migration.applied.length).toBeGreaterThan(0);
    first.close();
    first.close();
    const again = openStorage({
      userDataDir: userData,
      migrationsDir,
      config: DEFAULT_APP_CONFIG,
      logger,
    });
    expect(again.migration.applied).toEqual([]);
    expect(again.migration.to).toBe(first.migration.to);
    expect(again.db.pragma('foreign_keys', { simple: true })).toBe(1);
    again.close();
  });

  it('fails clearly when the migrations are missing from the bundle', () => {
    expect(() =>
      openStorage({
        userDataDir: userData,
        migrationsDir: join(userData, 'nope'),
        config: DEFAULT_APP_CONFIG,
        logger: createMemoryLogger(),
      }),
    ).toThrow(/ENOENT/);
  });

  it('syncs configured courses into the library; a bad library is logged, not fatal', () => {
    const library = join(userData, 'library');
    mkdirSync(library);
    const config = AppConfig.parse({
      libraryPath: library,
      courses: [{ id: 'macro', title: 'Macro' }],
    });
    const s = openStorage({
      userDataDir: userData,
      migrationsDir,
      config,
      logger: createMemoryLogger(),
    });
    expect(existsSync(join(library, 'macro', 'slides'))).toBe(true);
    s.close();

    const logger = createMemoryLogger();
    const broken = AppConfig.parse({
      libraryPath: join(userData, DATABASE_FILE_NAME, 'below-a-file'),
      courses: [{ id: 'macro', title: 'Macro' }],
    });
    const t = openStorage({ userDataDir: userData, migrationsDir, config: broken, logger });
    expect(logger.lines.some((l) => l.includes('library sync skipped'))).toBe(true);
    t.close();
  });
});
