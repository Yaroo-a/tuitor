import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, toMaterialPath, type MigrationMeta } from '@tutor/contracts';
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

/** A migration file through the package export of `@tutor/contracts`, not its folder layout. */
function exportedMigration(filename: string): string {
  return fileURLToPath(import.meta.resolve(`@tutor/contracts/migrations/${filename}`));
}

/** Directory with the SQL files, for builds that copy them next to their bundle. */
export function defaultMigrationsDir(): string {
  return dirname(exportedMigration(MIGRATIONS[0].filename));
}

export function loadMigrations(
  dir?: string,
  registry: readonly MigrationMeta[] = MIGRATIONS,
): Migration[] {
  const sorted = [...registry].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`migration registry has a gap: expected version ${i + 1}, got ${m.version}`);
    }
  });
  return sorted.map((m) => ({
    ...m,
    sql: readFileSync(
      dir === undefined ? exportedMigration(m.filename) : join(dir, m.filename),
      'utf8',
    ),
  }));
}

interface StoredPath {
  course_id: string;
  rel_path: string;
  updated_at: string;
}

/**
 * Databases written before `toMaterialPath` may hold one file under several spellings. Keep the
 * most recently written one under the canonical spelling and drop the others: one transaction,
 * and nothing to do on a clean database. Rows whose path has no canonical form (`../x`) name no
 * file of the library and are dropped too: the index is rebuilt from the files.
 */
function mergeMaterialPaths(db: Db): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'materials'").get()) return;
  const stored = db.prepare(
    `SELECT course_id, rel_path, max(updated_at) AS updated_at FROM materials
     GROUP BY course_id, rel_path`,
  );
  const stale = (row: StoredPath) => toMaterialPath(row.rel_path) !== row.rel_path;
  if (!(stored.all() as StoredPath[]).some(stale)) return;

  db.transaction(() => {
    const remove = db.prepare('DELETE FROM materials WHERE course_id = ? AND rel_path = ?');
    const groups = new Map<string, StoredPath[]>();
    for (const row of stored.all() as StoredPath[]) {
      const path = toMaterialPath(row.rel_path);
      if (path === null) {
        remove.run(row.course_id, row.rel_path);
        continue;
      }
      const key = JSON.stringify([row.course_id, path]);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const rename = db.prepare(
      'UPDATE materials SET rel_path = ? WHERE course_id = ? AND rel_path = ?',
    );
    for (const rows of groups.values()) {
      const [keep, ...others] = rows.sort(
        (a, b) => b.updated_at.localeCompare(a.updated_at) || Number(stale(a)) - Number(stale(b)),
      );
      for (const other of others) remove.run(other.course_id, other.rel_path);
      if (stale(keep!)) {
        rename.run(toMaterialPath(keep!.rel_path), keep!.course_id, keep!.rel_path);
      }
    }
  }).immediate();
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
  const userVersion = () => db.pragma('user_version', { simple: true }) as number;
  const checkNotNewer = (version: number) => {
    if (version > latest) {
      throw new Error(
        `database schema version ${String(version)} is newer than supported version ${String(latest)}; update the app`,
      );
    }
  };
  const from = userVersion();
  checkNotNewer(from);
  const applied: number[] = [];
  for (const m of migrations) {
    if (m.version <= from) continue;
    // The write lock is taken before the version is read, so that two processes opening the
    // same file cannot both apply one migration.
    const apply = db.transaction(() => {
      const current = userVersion();
      checkNotNewer(current);
      if (m.version <= current) return false;
      db.exec(m.sql);
      // `version` is a validated integer from the registry, not user input.
      db.pragma(`user_version = ${String(m.version)}`);
      return true;
    });
    if (apply.immediate()) applied.push(m.version);
  }
  mergeMaterialPaths(db);
  return { from, to: userVersion(), applied };
}
