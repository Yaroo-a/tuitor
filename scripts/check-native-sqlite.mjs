#!/usr/bin/env node
// Checks that the built desktop app can use SQLite under Electron on this OS (SHELL-03, ADR 0012):
// `better-sqlite3` resolved exactly as `out/main/index.js` resolves it, loaded by the Electron
// binary in Node mode, migrated with the SQL files bundled into `out/main/db/migrations/`, FTS5
// available. Run after `pnpm --filter @tutor/desktop build`:
//   node scripts/check-native-sqlite.mjs
// Under plain Node it re-runs itself with the repo's Electron (ELECTRON_RUN_AS_NODE=1).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outMain = join(root, 'apps/desktop/out/main');

if (!process.versions.electron) {
  const electron = createRequire(join(root, 'apps/desktop/package.json'))('electron');
  const result = spawnSync(electron, [fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  process.exit(result.status ?? 1);
}

const requireFromMain = createRequire(join(outMain, 'index.js'));
const Database = requireFromMain('better-sqlite3');
const dir = mkdtempSync(join(tmpdir(), 'tutor-native-'));
try {
  const db = new Database(join(dir, 'check.sqlite'));
  const migrations = readdirSync(join(outMain, 'db/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (migrations.length === 0) throw new Error('no SQL migrations in out/main/db/migrations');
  for (const file of migrations)
    db.exec(readFileSync(join(outMain, 'db/migrations', file), 'utf8'));
  db.exec(
    "CREATE VIRTUAL TABLE fts_check USING fts5(body); INSERT INTO fts_check VALUES ('попит зростає');",
  );
  const hit = db.prepare("SELECT count(*) AS n FROM fts_check WHERE fts_check MATCH 'попит'").get();
  if (hit.n !== 1) throw new Error('FTS5 query failed');
  const { v } = db.prepare('SELECT sqlite_version() AS v').get();
  db.close();
  console.log(
    `[check-native-sqlite] OK: electron ${process.versions.electron} (modules ${process.versions.modules}), ` +
      `${process.platform}-${process.arch}, sqlite ${v}, ${migrations.length} migration(s), FTS5`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
