import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_APP_CONFIG } from '@tutor/contracts';
import { describe, expect, it } from 'vitest';
import { loadStartupConfig } from './startup-config.js';

const dir = mkdtempSync(join(tmpdir(), 'tutor-config-test-'));
const write = (name: string, text: string): string => {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
};

describe('loadStartupConfig', () => {
  it('missing file: defaults, no warning', () => {
    expect(loadStartupConfig(join(dir, 'absent.json'))).toEqual({
      config: DEFAULT_APP_CONFIG,
      warning: null,
    });
  });

  it('reads board.x11Compat from the file', () => {
    const file = write('x11.json', JSON.stringify({ board: { x11Compat: true } }));
    const { config, warning } = loadStartupConfig(file);
    expect(warning).toBeNull();
    expect(config.board).toEqual({ x11Compat: true, waylandWindowDecorations: true });
  });

  it('invalid JSON: defaults plus a warning', () => {
    const { config, warning } = loadStartupConfig(write('bad.json', '{ nope'));
    expect(config).toEqual(DEFAULT_APP_CONFIG);
    expect(warning).toMatch(/not valid JSON/);
  });

  it('schema violation: defaults, the warning names paths but never values', () => {
    const secret = 'super-secret-fred-key-value';
    const file = write(
      'invalid.json',
      JSON.stringify({ board: { x11Compat: 'yes' }, dataSources: { fredApiKey: secret }, x: 1 }),
    );
    const { config, warning } = loadStartupConfig(file);
    expect(config).toEqual(DEFAULT_APP_CONFIG);
    expect(warning).toMatch(/board\.x11Compat/);
    expect(warning).not.toContain(secret);
  });
});
