import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DetectFs } from '@tutor/agent-bridge';
import {
  AppConfig,
  DEFAULT_APP_CONFIG,
  buildAntigravityProviderConfig,
  buildClaudeCodeProviderConfig,
  parseIpcResponse,
  type AppConfigInput,
} from '@tutor/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalTools, type ExternalToolsOptions } from './external-tools.js';
import { createToolsHandlers } from './tools-handlers.js';

let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tutor-tools-'));
  bin = join(dir, 'bin');
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An executable script; it writes its name to `started` when it is run. */
function program(name: string, body = '', where = bin): string {
  const path = join(where, name);
  mkdirSync(where, { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${join(dir, 'started')}"\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
const started = (): string =>
  existsSync(join(dir, 'started')) ? readFileSync(join(dir, 'started'), 'utf8') : '';

const logger = { info: vi.fn(), error: vi.fn() };
beforeEach(() => vi.clearAllMocks());

function tools(config: AppConfigInput = {}, options: Partial<ExternalToolsOptions> = {}) {
  const parsed = AppConfig.parse(config);
  return new ExternalTools({
    getConfig: () => parsed,
    logger,
    env: { PATH: bin, SECRET_TOKEN: 'hidden' },
    home: join(dir, 'home'),
    platform: 'linux',
    ...options,
  });
}
const missing = (problem: string) => ({ state: 'unavailable', problem });

// The programs of these tests are shell scripts.
describe.skipIf(process.platform === 'win32')('ExternalTools', () => {
  it('reports everything as missing on a bare computer, with a valid answer for the UI', async () => {
    const response = await createToolsHandlers(tools())['tools:status']({});
    expect(response).toEqual({
      tools: {
        'yt-dlp': missing('not_installed'),
        libreoffice: missing('not_installed'),
        antigravity: missing('not_installed'),
        'claude-code': missing('not_installed'),
        codex: missing('not_installed'),
      },
    });
    expect(parseIpcResponse('tools:status', response).ok).toBe(true);
  });

  it('finds the programs and starts only yt-dlp, never an agent CLI or LibreOffice', async () => {
    program('yt-dlp', '/bin/test -z "$SECRET_TOKEN" && echo 2026.12.08');
    for (const name of ['soffice', 'agy', 'claude', 'codex']) program(name);
    const { tools: found } = await tools().status();
    expect(found['yt-dlp']).toEqual({ state: 'ready', version: '2026.12.08' });
    expect(found.libreoffice).toEqual({ state: 'ready' });
    expect(found.antigravity).toEqual(missing('not_configured'));
    expect(found['claude-code']).toEqual(missing('not_configured'));
    expect(found.codex).toEqual(missing('not_configured'));
    expect(started()).toBe('yt-dlp --ignore-config --version\n');
  });

  it('kills a program that hangs, with its children, and still answers about the others', async () => {
    program('yt-dlp', `/bin/sleep 60 &\necho $! > "${join(dir, 'child')}"\nwait`);
    program('soffice');
    const { tools: found } = await tools({}, { timeoutMs: 400 }).status();
    expect(found['yt-dlp']).toEqual(missing('not_responding'));
    expect(found.libreoffice).toEqual({ state: 'ready' });
    const child = Number(readFileSync(join(dir, 'child'), 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
  });

  it('stops a running check when the app quits', async () => {
    program('yt-dlp', 'exec /bin/sleep 60');
    const checker = tools({}, { timeoutMs: 30_000 });
    const status = checker.status();
    await vi.waitFor(() => expect(started()).not.toBe(''));
    checker.stop();
    expect((await status).tools['yt-dlp']).toEqual(missing('not_responding'));
  });

  it('does not start a program when the app quit during the search', async () => {
    const path = program('yt-dlp', 'echo 2026.12.08');
    let found = (): void => {};
    const searching = new Promise<void>((resolve) => (found = resolve));
    const isExecutable = async (candidate: string): Promise<boolean> => {
      await searching;
      return candidate === path;
    };
    const checker = tools({}, { fs: { isFile: isExecutable, isExecutable } });
    const status = checker.status();
    checker.stop();
    found();
    expect((await status).tools['yt-dlp']).toEqual(missing('not_responding'));
    expect(started()).toBe('');
  });

  it('reads only the start of an endless answer', async () => {
    program(
      'yt-dlp',
      "/usr/bin/head -c 1000000 /dev/zero | /usr/bin/tr '\\0' ' '\necho 2026.12.08",
    );
    expect((await tools().status()).tools['yt-dlp']).toEqual(missing('broken'));
  });

  it.each(['exit 1', 'echo "Traceback: no module"', '', 'echo 2026.12.08; exit 3'])(
    'reports yt-dlp that answers %j as broken',
    async (body) => {
      program('yt-dlp', body);
      expect((await tools().status()).tools['yt-dlp']).toEqual(missing('broken'));
    },
  );

  it('prefers the path of the config and does not replace a wrong one', async () => {
    program('yt-dlp', 'echo 2020.01.01');
    program('soffice');
    const own = program('my-yt-dlp', 'echo 2026.12.08', join(dir, 'own'));
    const good = tools({ externalTools: { ytDlpPath: own } });
    expect((await good.status()).tools['yt-dlp']).toMatchObject({ version: '2026.12.08' });
    expect(await good.locate('yt-dlp')).toBe(own);

    const gone = join(dir, 'gone');
    const bad = tools({ externalTools: { ytDlpPath: gone, libreOfficePath: dir } });
    const { tools: found } = await bad.status();
    expect(found['yt-dlp']).toEqual(missing('configured_path_invalid'));
    expect(found.libreoffice).toEqual(missing('configured_path_invalid'));
    expect(await bad.locate('libreoffice')).toBeNull();
  });

  it('looks in the usual places outside PATH and ignores relative entries of PATH', async () => {
    const own = program('yt-dlp', 'echo 1', join(dir, 'home', '.local', 'bin'));
    expect(await tools().locate('yt-dlp')).toBe(own);
    program('soffice');
    expect(await tools({}, { env: { PATH: '.:bin:' } }).locate('libreoffice')).toBeNull();
  });

  it('reports a configured agent the way a lesson would find it', async () => {
    const profileDir = join(dir, 'profile');
    const agy = buildAntigravityProviderConfig({ profileDir });
    const claude = buildClaudeCodeProviderConfig({ adapterEntry: join(dir, 'adapter.js') });
    const providers = { antigravity: agy, 'claude-code': claude };
    const before = (await tools({ providers }).status()).tools;
    expect(before.antigravity).toEqual(missing('not_installed'));
    expect(before['claude-code']).toEqual(missing('node_missing'));

    program('agy');
    program('node');
    const half = (await tools({ providers }).status()).tools;
    expect(half.antigravity).toEqual({ state: 'ready' });
    expect(half['claude-code']).toEqual(missing('adapter_missing'));
    writeFileSync(join(dir, 'adapter.js'), '');
    expect((await tools({ providers }).status()).tools['claude-code']).toEqual({ state: 'ready' });

    const moved = buildAntigravityProviderConfig({ command: join(dir, 'gone'), profileDir });
    expect((await tools({ providers: { antigravity: moved } }).status()).tools.antigravity).toEqual(
      missing('configured_path_invalid'),
    );
    expect(started()).toBe('');
  });

  it('keeps paths out of the answer and of the log', async () => {
    program('yt-dlp', 'exit 1');
    program('agy');
    const checker = tools({ externalTools: { libreOfficePath: join(dir, 'gone') } });
    const answer = JSON.stringify(await checker.status());
    const log = JSON.stringify([logger.info.mock.calls, logger.error.mock.calls]);
    expect(log).toContain('yt-dlp: broken');
    expect(answer + log).not.toContain(dir);
  });

  it('shares one check between calls and checks again afterwards', async () => {
    program('yt-dlp', 'echo 1');
    const checker = tools();
    await Promise.all([checker.status(), checker.status()]);
    expect(started().trim().split('\n')).toHaveLength(1);
    await checker.status();
    expect(started().trim().split('\n')).toHaveLength(2);
  });

  it('answers when the file system fails or hangs', async () => {
    const failing: DetectFs = {
      isFile: () => Promise.reject(new Error(`EIO ${dir}`)),
      isExecutable: () => Promise.reject(new Error(`EIO ${dir}`)),
    };
    const failed = await tools({}, { fs: failing }).status();
    expect(failed.tools.libreoffice).toEqual(missing('check_failed'));
    const never = () => new Promise<boolean>(() => {});
    const hanging: DetectFs = { isFile: never, isExecutable: never };
    const hung = await tools({}, { fs: hanging, timeoutMs: 40 }).status();
    expect(hung.tools.libreoffice).toEqual(missing('not_responding'));
  });
});

describe('ExternalTools on other systems', () => {
  const only = (...files: string[]): DetectFs => ({
    isFile: (path) => Promise.resolve(files.includes(path)),
    isExecutable: (path) => Promise.resolve(files.includes(path)),
  });
  const on = (platform: NodeJS.Platform, env: Record<string, string>, fs: DetectFs) =>
    new ExternalTools({
      getConfig: () => DEFAULT_APP_CONFIG,
      logger,
      platform,
      env,
      fs,
      home: '/Users/student',
    });

  it('Windows: LibreOffice in Program Files, and no .cmd wrappers', async () => {
    const office = 'C:\\Program Files\\LibreOffice\\program\\soffice.COM';
    const env = { Path: 'C:\\npm', ProgramFiles: 'C:\\Program Files' };
    const windows = on('win32', env, only(office, 'C:\\npm\\yt-dlp.CMD', 'C:\\npm\\claude.CMD'));
    expect(await windows.locate('libreoffice')).toBe(office);
    const { tools: found } = await windows.status();
    expect(found['yt-dlp']).toEqual(missing('unsupported_wrapper'));
    expect(found['claude-code']).toEqual(missing('unsupported_wrapper'));
  });

  it('macOS: the app bundle and Homebrew, which are not in PATH of a desktop app', async () => {
    const office = '/Applications/LibreOffice.app/Contents/MacOS/soffice';
    const mac = on('darwin', { PATH: '/usr/bin' }, only(office, '/opt/homebrew/bin/yt-dlp'));
    expect(await mac.locate('libreoffice')).toBe(office);
    expect(await mac.locate('yt-dlp')).toBe('/opt/homebrew/bin/yt-dlp');
  });
});
