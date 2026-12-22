import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, type MigrationMeta } from '@tutor/contracts';
import type { Db } from './database.js';

export interface MigrationResult {
  /** `user_version` before the run. */
  from: number;
  /** `user_version` after the run. */
  to: number;
  /** Versions applied in this run (empty when the DB was already up to date). */
  applied: number[];
}

export interface Migration extends MigrationMeta {
  sql: string;
}

/**
 * Directory with the SQL files owned by `@tutor/contracts`. Resolved through the package
 * entry point so no path is hardcoded.
 */
export function defaultMigrationsDir(): string {
  const entry = fileURLToPath(import.meta.resolve('@tutor/contracts'));
  return join(dirname(entry), 'db', 'migrations');
}

export function loadMigrations(
  dir: string = defaultMigrationsDir(),
  registry: readonly MigrationMeta[] = MIGRATIONS,
): Migration[] {
  const sorted = [...registry].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`migration registry has a gap: expected version ${i + 1}, got ${m.version}`);
    }
  });
  return sorted.map((m) => ({ ...m, sql: readFileSync(join(dir, m.filename), 'utf8') }));
}

/**
 * Applies pending migrations by `PRAGMA user_version`. Each migration and its version bump
 * run in one transaction; re-running on an up-to-date DB changes nothing.
 */
export function migrate(
  db: Db,
  migrations: readonly Migration[] = loadMigrations(),
): MigrationResult {
  const latest = migrations.reduce((max, m) => Math.max(max, m.version), 0);
  const from = db.pragma('user_version', { simple: true }) as number;
  if (from > latest) {
    throw new Error(
      `database schema version ${String(from)} is newer than supported version ${String(latest)}; update the app`,
    );
  }
  const applied: number[] = [];
  for (const m of migrations) {
    if (m.version <= from) continue;
    db.transaction(() => {
      db.exec(m.sql);
      // `version` is a validated integer from the registry, not user input.
      db.pragma(`user_version = ${String(m.version)}`);
    })();
    applied.push(m.version);
  }
  return { from, to: applied.at(-1) ?? from, applied };
}
