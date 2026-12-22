// Storage service of the main process (SHELL-03): the SQLite file lives in `userData`, migrations
// are read from the SQL files copied next to the main bundle at build time
// (`out/main/db/migrations`, see electron.vite.config.ts), and configured courses are synced
// into the library when `libraryPath` is set.
//
// `better-sqlite3` 13 is a Node-API addon with prebuilt binaries for Linux/Windows/macOS: the
// same binary loads in Node (tests) and in Electron (ABI-stable), so no per-Electron rebuild is
// needed (ADR 0012). It stays external to the bundle (native code).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig } from '@tutor/contracts';
import {
  Library,
  loadMigrations,
  migrate,
  openDatabase,
  syncCoursesFromConfig,
  type Db,
  type MigrationResult,
} from '@tutor/storage';
import { errorText, type Logger } from './logger.js';

export const DATABASE_FILE_NAME = 'tutor.sqlite';

export interface StorageHandle {
  readonly db: Db;
  readonly file: string;
  readonly migration: MigrationResult;
  close(): void;
}

export interface OpenStorageOptions {
  readonly userDataDir: string;
  readonly migrationsDir: string;
  readonly config: AppConfig;
  readonly logger: Logger;
}

const LOG = 'storage';

/** Opens (creating if needed) and migrates the app database; syncs courses into the library. */
export function openStorage(options: OpenStorageOptions): StorageHandle {
  mkdirSync(options.userDataDir, { recursive: true });
  const file = join(options.userDataDir, DATABASE_FILE_NAME);
  const { db } = openDatabase({ path: file, migrate: false });
  let migration: MigrationResult;
  try {
    migration = migrate(db, loadMigrations(options.migrationsDir));
  } catch (error) {
    db.close();
    throw error;
  }
  options.logger.info(
    LOG,
    `database ready (schema v${migration.to}${migration.applied.length ? `, applied ${migration.applied.join(',')}` : ''})`,
  );

  if (options.config.libraryPath !== undefined) {
    try {
      const library = new Library({
        libraryPath: options.config.libraryPath,
        courses: options.config.courses,
      });
      syncCoursesFromConfig(db, library, options.config.courses);
    } catch (error) {
      // A bad library path must not take the app down: the student fixes it in settings.
      options.logger.error(LOG, `library sync skipped: ${errorText(error)}`);
    }
  }

  let closed = false;
  return {
    db,
    file,
    migration,
    close() {
      if (closed) return;
      closed = true;
      db.close();
      options.logger.info(LOG, 'database closed');
    },
  };
}
