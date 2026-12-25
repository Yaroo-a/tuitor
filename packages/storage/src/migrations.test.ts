import { afterEach, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '@tutor/contracts';
import { openDatabase, type Db } from './database.js';
import { loadMigrations, migrate } from './migrations.js';

let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

function open(migrateOnOpen = true): Db {
  db = openDatabase({ path: ':memory:', migrate: migrateOnOpen }).db;
  return db;
}

describe('migrate', () => {
  it('applies all migrations on a fresh database', () => {
    const d = open(false);
    const res = migrate(d);
    expect(res.from).toBe(0);
    expect(res.to).toBe(LATEST_SCHEMA_VERSION);
    expect(res.applied).toEqual(MIGRATIONS.map((m) => m.version));
    expect(d.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
  });

  it('is idempotent: a second run changes nothing', () => {
    const d = open();
    const snapshot = () =>
      JSON.stringify(d.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all());
    const before = snapshot();
    const res = migrate(d);
    expect(res).toEqual({ from: LATEST_SCHEMA_VERSION, to: LATEST_SCHEMA_VERSION, applied: [] });
    expect(snapshot()).toBe(before);
  });

  it('enables foreign keys on the connection', () => {
    const d = open();
    expect(d.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() =>
      d
        .prepare(
          "INSERT INTO materials (course_id, kind, rel_path, title) VALUES ('nope','note','a.md','t')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('rolls back a failing migration and keeps user_version', () => {
    const d = open(false);
    const good = loadMigrations();
    const bad = [
      ...good,
      {
        version: good.length + 1,
        name: 'broken',
        filename: 'broken.sql',
        sql: 'CREATE TABLE t(x); BOOM;',
      },
    ];
    expect(() => migrate(d, bad)).toThrow();
    expect(d.pragma('user_version', { simple: true })).toBe(good.length);
    expect(d.prepare("SELECT 1 FROM sqlite_schema WHERE name = 't'").get()).toBeUndefined();
  });

  it('refuses a database newer than the app', () => {
    const d = open(false);
    d.pragma('user_version = 99');
    expect(() => migrate(d)).toThrow(/newer/);
  });
});
