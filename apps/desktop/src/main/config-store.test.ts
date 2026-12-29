import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigLoadErrorState,
  DEFAULT_APP_CONFIG,
  RedactedAppConfig,
  buildAntigravityProviderConfig,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  ConfigStore,
  loadConfigFile,
  createFsPathVerifier,
  toConfigLoadErrorState,
  type ConfigLoadErrorCode,
} from './config-store.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'tutor-config-store-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function makeConfigPath(name = 'config.json'): string {
  return join(tempDir, name);
}

function makeFixturePaths() {
  const profileDir = join(tempDir, 'agy-profile');
  const configDir = join(tempDir, 'claude-profile');
  const adapterEntry = join(tempDir, 'adapter.js');
  const claudeExecutable = join(tempDir, 'claude-bin');
  const nonExecutable = join(tempDir, 'claude-nonexec');
  mkdirSync(profileDir);
  mkdirSync(configDir);
  writeFileSync(adapterEntry, '// adapter\n');
  writeFileSync(claudeExecutable, '#!/bin/sh\nexit 0\n');
  chmodSync(claudeExecutable, 0o755);
  writeFileSync(nonExecutable, 'not executable\n');
  chmodSync(nonExecutable, 0o644);
  return { profileDir, configDir, adapterEntry, claudeExecutable, nonExecutable };
}

describe('ConfigStore load', () => {
  it('returns defaults with no error when config.json does not exist', () => {
    const store = new ConfigStore(makeConfigPath('missing.json'), { logError: vi.fn() });
    const result = store.load();
    expect(result).toEqual({ config: DEFAULT_APP_CONFIG, error: null });
    expect(store.getLoadError()).toBeNull();
  });

  it('loads invalid JSON into defaults with a typed error without modifying the broken file', () => {
    const file = makeConfigPath();
    const broken = '{ invalid json';
    writeFileSync(file, broken);
    const logError = vi.fn();

    const store = new ConfigStore(file, { logError });
    const result = store.load();

    expect(result.config).toEqual(DEFAULT_APP_CONFIG);
    expect(result.error?.code).toBe('config_invalid_json');
    expect(store.getLoadError()?.code).toBe('config_invalid_json');
    expect(readFileSync(file, 'utf8')).toBe(broken);
    expect(logError).toHaveBeenCalledOnce();
  });

  it('loads schema violations into defaults, reports paths only, and never leaks secrets', () => {
    const file = makeConfigPath();
    const secret = 'super-secret-fred-key-xyz';
    const raw = JSON.stringify({
      board: { x11Compat: 'yes' },
      dataSources: { fredApiKey: secret },
    });
    writeFileSync(file, raw);
    const logError = vi.fn();

    const store = new ConfigStore(file, { logError });
    const result = store.load();

    expect(result.config).toEqual(DEFAULT_APP_CONFIG);
    expect(result.error?.code).toBe('config_invalid_schema');
    expect(result.error?.paths).toContain('board.x11Compat');
    expect(JSON.stringify(result.error)).not.toContain(secret);
    expect(String(logError.mock.calls[0]?.[0] ?? '')).not.toContain(secret);
    expect(readFileSync(file, 'utf8')).toBe(raw);
  });
});

describe('ConfigStore update & atomic persistence', () => {
  it('backs up a broken config.json to .bak before atomic rewrite and never clobbers an existing .bak', () => {
    const file = makeConfigPath();
    const broken = '{ still broken';
    writeFileSync(file, broken);

    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    store.update({ theme: 'dark' });

    const bakPath = `${file}.bak`;
    expect(existsSync(bakPath)).toBe(true);
    expect(readFileSync(bakPath, 'utf8')).toBe(broken);
    expect(store.getLastBackupPath()).toBe(bakPath);
    expect(store.getLoadError()).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ theme: 'dark' });

    // No temp files left behind.
    const tmpFiles = readdirSync(tempDir).filter((name) => name.includes('.tmp.'));
    expect(tmpFiles).toEqual([]);

    // Corrupt again and reload: second rewrite must keep the original .bak untouched.
    const broken2 = '{ broken second time';
    writeFileSync(file, broken2);
    store.load();
    store.update({ theme: 'light' });

    expect(readFileSync(bakPath, 'utf8')).toBe(broken);
    const secondBak = store.getLastBackupPath();
    expect(secondBak).not.toBe(bakPath);
    expect(secondBak).not.toBeNull();
    expect(readFileSync(secondBak ?? '', 'utf8')).toBe(broken2);
  });

  it('keeps FRED secret in main, returns redacted config, and notifies change listeners without secrets', () => {
    const file = makeConfigPath();
    const secret = 'fred-secret-token-999';
    const onChange = vi.fn();
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    const unsubscribe = store.onChange(onChange);

    const updated = store.update({ dataSources: { fredApiKey: secret }, theme: 'dark' });
    expect(updated.dataSources.fredApiKey).toBe(secret);

    const redacted = store.getRedactedConfig();
    expect(RedactedAppConfig.safeParse(redacted).success).toBe(true);
    expect(redacted.dataSources).toEqual({ hasFredApiKey: true });
    expect(JSON.stringify(redacted)).not.toContain(secret);

    expect(onChange).toHaveBeenCalledOnce();
    const eventArg = onChange.mock.calls[0]?.[0] as { config: unknown; changedKeys: string[] };
    expect(JSON.stringify(eventArg.config)).not.toContain(secret);
    expect(eventArg.changedKeys.sort()).toEqual(['dataSources', 'theme']);

    unsubscribe();
    store.update({ dataSources: { fredApiKey: null } });
    expect(store.getConfig().dataSources.fredApiKey).toBeUndefined();
    expect(store.getRedactedConfig().dataSources).toEqual({ hasFredApiKey: false });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('refuses courses in a patch: a stale list cannot remove a course', () => {
    const file = makeConfigPath();
    const content = JSON.stringify({ courses: [{ id: 'c1', title: 'One' }] });
    writeFileSync(file, content);
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    expect(() => store.update({ courses: [] })).toThrow(ConfigError);
    expect(store.getConfig().courses).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('keeps penless across a patch of another field', () => {
    const store = new ConfigStore(makeConfigPath(), { logError: vi.fn() });
    store.load();
    store.update({ penless: true });
    expect(store.update({ theme: 'dark' }).penless).toBe(true);
    expect(store.update({ penless: false }).penless).toBe(false);
  });

  it('rejects cross-field invariant violations without mutating memory or disk', () => {
    const file = makeConfigPath();
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    store.update({ theme: 'dark' });

    expect(() =>
      store.update({ learning: { desiredRetention: 0.7, fadingThreshold: 0.9 } }),
    ).toThrowError(ConfigError);

    expect(store.getConfig().theme).toBe('dark');
    expect(store.getConfig().learning.desiredRetention).toBe(0.9);
  });

  it('rejects command/args/env inside provider patch (XSS -> RCE guard)', () => {
    const store = new ConfigStore(makeConfigPath(), { logError: vi.fn() });
    store.load();
    expect(() =>
      store.update({
        providers: {
          antigravity: {
            command: { command: 'node', args: ['-e', 'process.exit(1)'] },
          },
        },
      }),
    ).toThrowError(ConfigError);
  });
});

describe('ConfigStore provider path verification and presets', () => {
  it('accepts valid verified provider paths and builds commands from presets', () => {
    const fx = makeFixturePaths();
    const store = new ConfigStore(makeConfigPath(), {
      pathVerifier: createFsPathVerifier('linux'),
      logError: vi.fn(),
    });
    store.load();

    const updated = store.update({
      providers: {
        antigravity: { profileDir: fx.profileDir, thoughtLevel: 'medium' },
        'claude-code': {
          adapterEntry: fx.adapterEntry,
          configDir: fx.configDir,
          claudeExecutable: fx.claudeExecutable,
        },
      },
    });

    expect(updated.providers.antigravity?.command.command).toBe('agy');
    expect(updated.providers.antigravity?.command.args).toContain(fx.profileDir);
    expect(updated.providers['claude-code']?.command.command).toBe('node');
    expect(updated.providers['claude-code']?.command.args).toEqual([fx.adapterEntry]);
    expect(updated.providers['claude-code']?.command.env?.CLAUDE_CONFIG_DIR).toBe(fx.configDir);
    expect(updated.providers['claude-code']?.command.env?.CLAUDE_CODE_EXECUTABLE).toBe(
      fx.claudeExecutable,
    );

    // Clearing optional paths works cleanly.
    const cleared = store.update({
      providers: {
        'claude-code': { configDir: null, claudeExecutable: null },
      },
    });
    expect(cleared.providers['claude-code']?.command.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(cleared.providers['claude-code']?.command.env?.CLAUDE_CODE_EXECUTABLE).toBeUndefined();
  });

  it('preserves a user-configured provider binary command when updating safe fields', () => {
    const fx = makeFixturePaths();
    const file = makeConfigPath();
    const customBinary = join(tempDir, 'custom-agy');
    writeFileSync(customBinary, '#!/bin/sh\nexit 0\n');
    const initial = {
      ...DEFAULT_APP_CONFIG,
      providers: {
        antigravity: buildAntigravityProviderConfig({
          command: customBinary,
          profileDir: fx.profileDir,
        }),
      },
    };
    writeFileSync(file, JSON.stringify(initial));

    const store = new ConfigStore(file, {
      pathVerifier: createFsPathVerifier('linux'),
      logError: vi.fn(),
    });
    store.load();

    const updated = store.update({
      providers: { antigravity: { thoughtLevel: 'high' } },
    });
    expect(updated.providers.antigravity?.command.command).toBe(customBinary);
    expect(updated.providers.antigravity?.thoughtLevel).toBe('high');
  });

  it('rejects missing, wrong-kind, and non-executable provider paths with invalid_path', () => {
    const fx = makeFixturePaths();
    const store = new ConfigStore(makeConfigPath(), {
      pathVerifier: createFsPathVerifier('linux'),
      logError: vi.fn(),
    });
    store.load();

    const missing = join(tempDir, 'does-not-exist');
    const expectInvalidPath = (patch: unknown, field: string) => {
      let caught: unknown;
      try {
        store.update(patch);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConfigError);
      expect((caught as ConfigError).code).toBe('invalid_path');
      expect((caught as ConfigError).paths).toContain(field);
    };

    expectInvalidPath(
      { providers: { antigravity: { profileDir: missing } } },
      'providers.antigravity.profileDir',
    );
    expectInvalidPath(
      { providers: { antigravity: { profileDir: fx.adapterEntry } } },
      'providers.antigravity.profileDir',
    );
    expectInvalidPath(
      { providers: { 'claude-code': { adapterEntry: fx.profileDir } } },
      'providers.claude-code.adapterEntry',
    );
    expectInvalidPath(
      { providers: { 'claude-code': { configDir: fx.adapterEntry } } },
      'providers.claude-code.configDir',
    );
    expectInvalidPath(
      {
        providers: { 'claude-code': { adapterEntry: fx.adapterEntry, claudeExecutable: missing } },
      },
      'providers.claude-code.claudeExecutable',
    );
    if (
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      process.getuid() !== 0
    ) {
      expectInvalidPath(
        {
          providers: {
            'claude-code': { adapterEntry: fx.adapterEntry, claudeExecutable: fx.nonExecutable },
          },
        },
        'providers.claude-code.claudeExecutable',
      );
    }
  });

  it('allows non-executable regular file check for claudeExecutable on win32 verifier', () => {
    const fx = makeFixturePaths();
    const verify = createFsPathVerifier('win32');
    expect(verify(fx.nonExecutable, 'executable_file')).toEqual({ ok: true });
    expect(verify(fx.profileDir, 'executable_file').ok).toBe(false);
  });

  it('rejects partial provider patch when required path is not yet configured', () => {
    const store = new ConfigStore(makeConfigPath(), { logError: vi.fn() });
    store.load();
    expect(() => store.update({ providers: { antigravity: { thoughtLevel: 'high' } } })).toThrow(
      /profileDir is required/,
    );
    expect(() => store.update({ providers: { 'claude-code': { thoughtLevel: 'high' } } })).toThrow(
      /adapterEntry is required/,
    );
  });
});

describe('ConfigStore libraryPath verification (SHELL-03)', () => {
  it('accepts an existing directory, rejects a missing path or a file, and allows clearing', () => {
    const store = new ConfigStore(makeConfigPath(), {
      logError: vi.fn(),
      pathVerifier: createFsPathVerifier('linux'),
    });
    store.load();
    const library = join(tempDir, 'library');
    mkdirSync(library);
    expect(store.update({ libraryPath: library }).libraryPath).toBe(library);

    const file = join(tempDir, 'not-a-dir.txt');
    writeFileSync(file, 'x');
    for (const bad of [join(tempDir, 'missing'), file]) {
      let caught: unknown;
      try {
        store.update({ libraryPath: bad });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConfigError);
      expect((caught as ConfigError).code).toBe('invalid_path');
      expect((caught as ConfigError).paths).toEqual(['libraryPath']);
      expect((caught as ConfigError).message).not.toContain(bad);
    }
    expect(store.getConfig().libraryPath).toBe(library);

    expect(store.update({ libraryPath: null }).libraryPath).toBeUndefined();
  });
});

describe('toConfigLoadErrorState (SHELL-05)', () => {
  it('builds a strict reason-only state from each error code without backupWritten', () => {
    const codes: readonly ConfigLoadErrorCode[] = [
      'config_unreadable',
      'config_invalid_json',
      'config_invalid_schema',
    ];
    for (const code of codes) {
      const state = toConfigLoadErrorState(code);
      expect(state).toEqual({ reason: code });
      expect(Object.keys(state)).toEqual(['reason']);
      expect(ConfigLoadErrorState.safeParse(state).success).toBe(true);
    }
  });
});

describe('ConfigStore languages (CONTRACT-15)', () => {
  it('follows the system until chosen, stores a choice and forgets it on null', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tutor-lang-')), 'config.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, theme: 'dark' }));
    const store = new ConfigStore(file, { systemLocale: () => 'uk-UA' });
    expect(store.load().error).toBeNull();
    expect(store.getRedactedConfig().effectiveLanguages).toEqual({ app: 'uk', tutor: 'uk' });

    store.update({ appLanguage: 'en' });
    expect(store.getLanguages()).toEqual({ app: 'en', tutor: 'en' });
    store.update({ tutorLanguage: 'uk' });
    expect(store.getLanguages()).toEqual({ app: 'en', tutor: 'uk' });

    store.update({ appLanguage: null, tutorLanguage: null });
    expect(store.getLanguages()).toEqual({ app: 'uk', tutor: 'uk' });
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(saved).not.toHaveProperty('appLanguage');
    expect(saved).not.toHaveProperty('tutorLanguage');
  });
});

describe('ConfigStore look settings (CONTRACT-17)', () => {
  const LOOK = {
    themeClock: true,
    themeSchedule: { darkFrom: '21:30', lightFrom: '06:45' },
    eveningSky: false,
    textScale: 'large',
    motion: 'reduced',
    penColor: 'red',
    backdrop: 'mountains',
  } as const;

  it('reads an old file and keeps every chosen value when another setting changes', () => {
    const file = makeConfigPath();
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, theme: 'dark' }));
    const store = new ConfigStore(file, { logError: vi.fn() });
    expect(store.load().error).toBeNull();
    expect(store.getConfig()).toMatchObject({ theme: 'dark', themeClock: false, penColor: 'blue' });

    store.update(LOOK);
    store.update({ penless: true });
    expect(store.getRedactedConfig()).toMatchObject({ ...LOOK, theme: 'dark', penless: true });
    const reopened = new ConfigStore(file, { logError: vi.fn() });
    expect(reopened.load().error).toBeNull();
    expect(reopened.getConfig()).toMatchObject({ ...LOOK, theme: 'dark', penless: true });
  });

  it.each([{ lightFrom: '20:00' }, { darkFrom: '08:00', lightFrom: '08:00' }])(
    'a hand-written schedule %o with equal times does not reset the rest of the file',
    (themeSchedule) => {
      const file = makeConfigPath();
      const text = JSON.stringify({
        schemaVersion: 1,
        theme: 'dark',
        penless: true,
        themeSchedule,
      });
      writeFileSync(file, text);
      const logError = vi.fn();
      const store = new ConfigStore(file, { logError });
      expect(store.load().error).toBeNull();
      expect(store.getConfig()).toMatchObject({
        ...{ theme: 'dark', penless: true },
        themeSchedule: { darkFrom: '20:00', lightFrom: '07:00' },
      });
      expect(logError).toHaveBeenCalledWith(expect.stringContaining('themeSchedule'));
      expect(readFileSync(file, 'utf8')).toBe(text);
    },
  );

  it.each([
    ['hotkeys', { check: '7' }],
    ['hotkeys', { check: 5, unknown: 1 }],
    ['hotkeys', { hint: 'Ctrl+Return' }],
    ['externalTools', { ytDlpPath: 'bin/yt-dlp' }],
  ])('a hand-written mistake in %s %o does not reset the rest of the file', (field, value) => {
    const file = makeConfigPath();
    const text = JSON.stringify({ schemaVersion: 1, theme: 'dark', [field]: value });
    writeFileSync(file, text);
    const logError = vi.fn();
    const store = new ConfigStore(file, { logError });
    expect(store.load().error).toBeNull();
    expect(store.getConfig()).toEqual({ ...DEFAULT_APP_CONFIG, theme: 'dark' });
    expect(logError).toHaveBeenCalledWith(expect.stringContaining(field));
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it.each(['https:///student:s3cret@moodle.test', 'https://student:s3cret@moodle.test'])(
    'a login in moodleUrl (%s) costs only the address, and the log does not repeat it',
    (moodleUrl) => {
      const file = makeConfigPath();
      const libraryPath = join(tempDir, 'library');
      const courses = [{ id: 'macro', title: 'Macro' }];
      const text = JSON.stringify({ moodleUrl, libraryPath, courses, theme: 'dark' });
      writeFileSync(file, text);
      const { config, error, warning } = loadConfigFile(file);
      expect(error).toBeNull();
      expect(config).toMatchObject({ libraryPath, courses, theme: 'dark' });
      expect(config.moodleUrl).toBeUndefined();
      expect(warning).toContain('moodleUrl is not used');

      const logError = vi.fn();
      new ConfigStore(file, { logError }).load();
      expect(logError.mock.calls).toEqual([[`[config] ${warning}`]]);
      expect(warning).not.toMatch(/student|s3cret|moodle\.test/);
      expect(readFileSync(file, 'utf8')).toBe(text);
    },
  );

  it('reports a second mistake that shows only after the first one is set aside', () => {
    const file = makeConfigPath();
    const course = { id: 'c1', title: 'One' };
    writeFileSync(file, JSON.stringify({ hotkeys: { check: 5 }, courses: [course, course] }));
    const store = new ConfigStore(file, { logError: vi.fn() });
    expect(store.load().error).toMatchObject({
      code: 'config_invalid_schema',
      paths: ['hotkeys.check', 'courses.1.id'],
    });
  });

  it.each([
    { hotkeys: { check: '7', hint: 'Ctrl+J' } },
    { hotkeys: { check: 5 } },
    { externalTools: { libreOfficePath: 'lo/soffice' } },
    { moodleUrl: 'http://moodle.test' },
    { externalTools: { libreOfficePath: '~/lo/soffice' } },
    { themeSchedule: { lightFrom: '20:00' } },
  ])('copies the file once before %o is written over', (mistake) => {
    const text = JSON.stringify({ theme: 'dark', ...mistake });
    const writes = [
      (store: ConfigStore) => store.update({ penless: true }),
      (store: ConfigStore) => store.updateCourses((courses) => courses),
    ];
    for (const [i, write] of writes.entries()) {
      const name = `config-${i}.json`;
      const file = makeConfigPath(name);
      writeFileSync(file, text);
      writeFileSync(`${file}.bak`, 'an earlier copy');
      const store = new ConfigStore(file, { logError: vi.fn() });
      store.load();
      const copies = () => readdirSync(tempDir).filter((f) => f.startsWith(`${name}.bak.`));
      expect(copies()).toEqual([]);
      write(store);
      write(store);
      expect(copies()).toHaveLength(1);
      expect(readFileSync(join(tempDir, copies()[0]!), 'utf8')).toBe(text);
      expect(readFileSync(`${file}.bak`, 'utf8')).toBe('an earlier copy');
      expect(store.getConfig().theme).toBe('dark');
    }
  });

  it('makes no copy of a file without mistakes', () => {
    const file = makeConfigPath();
    writeFileSync(file, JSON.stringify({ theme: 'dark' }));
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    store.update({ penless: true });
    expect(existsSync(`${file}.bak`)).toBe(false);
  });

  it('keeps the tool paths of the file when another setting changes, and never sends them', () => {
    const file = makeConfigPath();
    const externalTools = { ytDlpPath: '/opt/tools/yt-dlp' };
    writeFileSync(file, JSON.stringify({ externalTools }));
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    store.update({ penless: true });
    expect(store.getConfig().externalTools).toEqual(externalTools);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ externalTools });
    expect(JSON.stringify(store.getRedactedConfig())).not.toContain('/opt/tools');
  });

  it('refuses a hotkey without a modifier or the same as another one', () => {
    const store = new ConfigStore(makeConfigPath(), { logError: vi.fn() });
    store.load();
    expect(() => store.update({ hotkeys: { check: 'Control+Z' } })).toThrow(ConfigError);
    expect(() => store.update({ hotkeys: { check: '7' } })).toThrow(ConfigError);
    store.update({ hotkeys: { check: 'Alt+Enter' } });
    expect(store.getConfig().hotkeys).toMatchObject({
      check: 'Alt+Enter',
      undo: 'CommandOrControl+Z',
    });
  });

  it('still reports a file with equal times and another mistake', () => {
    const file = makeConfigPath();
    const themeSchedule = { lightFrom: '20:00' };
    writeFileSync(file, JSON.stringify({ theme: 'pink', themeSchedule }));
    const store = new ConfigStore(file, { logError: vi.fn() });
    expect(store.load().error?.code).toBe('config_invalid_schema');
  });

  it('merges half of the schedule and refuses equal times without touching the file', () => {
    const file = makeConfigPath();
    const store = new ConfigStore(file, { logError: vi.fn() });
    store.load();
    store.update({ themeSchedule: { darkFrom: '22:00' } });
    expect(store.getConfig().themeSchedule).toEqual({ darkFrom: '22:00', lightFrom: '07:00' });

    const before = readFileSync(file, 'utf8');
    let caught: unknown;
    try {
      store.update({ themeSchedule: { lightFrom: '22:00' } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    expect(caught).toMatchObject({ code: 'invalid_patch', paths: ['themeSchedule'] });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(store.getConfig().themeSchedule).toEqual({ darkFrom: '22:00', lightFrom: '07:00' });
  });
});
