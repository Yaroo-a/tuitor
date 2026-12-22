import Database from 'better-sqlite3';
import { migrate, type MigrationResult } from './migrations.js';

export type Db = Database.Database;

export interface OpenDatabaseOptions {
  /** Path to the DB file (supplied by the caller from config/userData) or `:memory:`. */
  path: string;
  /** Apply pending migrations after opening. Default true. */
  migrate?: boolean;
}

export interface OpenedDatabase {
  db: Db;
  migration: MigrationResult | null;
}

/**
 * Opens a connection with the pragmas required by ADR 0007: `foreign_keys = ON` (per
 * connection, outside any transaction) and WAL journaling for file databases.
 */
export function openDatabase(options: OpenDatabaseOptions): OpenedDatabase {
  const db = new Database(options.path);
  try {
    db.pragma('foreign_keys = ON');
    if (options.path !== ':memory:') db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    const migration = options.migrate === false ? null : migrate(db);
    return { db, migration };
  } catch (err) {
    db.close();
    throw err;
  }
}
