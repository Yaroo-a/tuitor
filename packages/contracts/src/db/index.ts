// SQLite schema contract: migration registry and row schemas.
//
// This module stays runtime-agnostic (no `node:fs` or SQLite driver imports) so any package
// can import row schemas and migration metadata. The runner in `packages/storage` (STORE-01)
// executes `PRAGMA foreign_keys = ON;` on every connection, reads `PRAGMA user_version`, runs
// every migration with `version > current` in ascending order inside a transaction, and updates
// `PRAGMA user_version = migration.version` after each migration.
import { z } from 'zod';

export * from './rows.js';

/** SQLite pragma used to track the highest applied migration version. */
export const SCHEMA_VERSION_PRAGMA = 'user_version' as const;

/**
 * Metadata for a numbered SQL migration file exported via `@tutor/contracts/migrations/<filename>`
 * (currently stored under `src/db/migrations/`). Resolve each file through the package export
 * subpath instead of relying on directory layout relative to the package entrypoint.
 */
export const MigrationMeta = z.strictObject({
  version: z.int().min(1),
  name: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
  filename: z.string().regex(/^\d{4}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/),
});
export type MigrationMeta = z.infer<typeof MigrationMeta>;

/** Ordered list of SQLite migrations. Append new migrations; never edit applied ones. */
export const MIGRATIONS = [
  { version: 1, name: 'init', filename: '0001_init.sql' },
  { version: 2, name: 'sources', filename: '0002_sources.sql' },
] as const satisfies readonly MigrationMeta[];

/** Latest schema version expected after applying all entries in `MIGRATIONS`. */
export const LATEST_SCHEMA_VERSION = Math.max(0, ...MIGRATIONS.map((m) => m.version));
