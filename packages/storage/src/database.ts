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

const BUSY_TIMEOUT_MS = 5000;
const RETRY_MS = 20;
/** What FTS5 has when nothing is set. */
export const DEFAULT_AUTOMERGE = 4;

/**
 * Switching a new file to WAL can fail with SQLITE_BUSY at once, without the busy handler, when
 * another process is doing the same: retry until the timeout.
 */
export function enableWal(db: Pick<Db, 'pragma'>): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.pragma('journal_mode = WAL');
      return;
    } catch (error) {
      const busy = (error as { code?: string }).code?.startsWith('SQLITE_BUSY');
      if (!busy || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

/** Writing a long document switches the merging of the search index off; a crash leaves it so. */
function restoreAutomerge(db: Db): void {
  const hasIndex = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'materials_fts_config'")
    .get();
  if (hasIndex === undefined) return;
  const value = db
    .prepare("SELECT v FROM materials_fts_config WHERE k = 'automerge'")
    .pluck()
    .get();
  if (value !== 0) return;
  db.exec(
    `INSERT INTO materials_fts(materials_fts, rank) VALUES ('automerge', ${String(DEFAULT_AUTOMERGE)})`,
  );
}

/**
 * Opens a connection with the pragmas required by ADR 0007: `foreign_keys = ON` (per
 * connection, outside any transaction) and WAL journaling for file databases.
 */
export function openDatabase(options: OpenDatabaseOptions): OpenedDatabase {
  const db = new Database(options.path);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma(`busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
    if (options.path !== ':memory:') enableWal(db);
    const migration = options.migrate === false ? null : migrate(db);
    restoreAutomerge(db);
    return { db, migration };
  } catch (err) {
    db.close();
    throw err;
  }
}
