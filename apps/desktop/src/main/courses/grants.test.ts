import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GrantStore, MAX_GRANTS_PER_CALL, pathLabel } from './grants.js';
import { resolveInSource } from './source-adapter.js';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'tutor-grants-')));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('GrantStore', () => {
  it('gives names, never paths, and each grant works once', () => {
    const file = join(dir, 'a.pdf');
    writeFileSync(file, 'x');
    const store = new GrantStore();
    const grants = store.issue([dir, file, join(dir, 'missing')]);
    expect(grants.map((g) => [g.kind, g.label])).toEqual([
      ['folder', pathLabel(dir)],
      ['files', 'a.pdf'],
    ]);
    expect(JSON.stringify(grants)).not.toContain(dir);
    const ids = [grants[1]!.grantId];
    expect(store.peek(ids, 'folder')).toBeNull();
    expect(store.peek([...ids, ...ids], 'files')).toBeNull();
    expect(store.peek(['unknown'], 'files')).toBeNull();
    expect(store.peek(ids, 'files')).toEqual([file]);
    store.release(ids);
    expect(store.peek(ids, 'files')).toBeNull();
  });

  it('keeps only paths of the asked kind and no more than the contract allows', () => {
    const file = join(dir, 'a.pdf');
    writeFileSync(file, 'x');
    const store = new GrantStore();
    expect(store.issue([file], 'folder')).toEqual([]);
    const many = Array.from({ length: MAX_GRANTS_PER_CALL + 3 }, () => file);
    expect(store.issue(many, 'files')).toHaveLength(MAX_GRANTS_PER_CALL);
  });

  it.skipIf(process.platform === 'win32')('grants the real target of a symlink', () => {
    const target = join(dir, 'target');
    mkdirSync(target);
    symlinkSync(target, join(dir, 'link'));
    const store = new GrantStore();
    const [grant] = store.issue([join(dir, 'link')]);
    expect(grant!.label).toBe('target');
    expect(store.peek([grant!.grantId], 'folder')).toEqual([target]);
  });

  it('has a name for a root', () => {
    expect(pathLabel('/')).toBe('_');
  });
});

describe.skipIf(process.platform === 'win32')('resolveInSource', () => {
  it('refuses a symlink or .. that leaves the folder', () => {
    const root = join(dir, 'root');
    mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'sub', 'a.pdf'), 'x');
    writeFileSync(join(dir, 'secret'), 'x');
    symlinkSync(join(dir, 'secret'), join(root, 'out'));
    symlinkSync(dir, join(root, 'up'));
    expect(resolveInSource(root, 'sub/a.pdf')).toBe(join(root, 'sub', 'a.pdf'));
    for (const name of ['out', 'up/secret', '../secret', 'missing']) {
      expect(resolveInSource(root, name), name).toBeNull();
    }
  });
});
