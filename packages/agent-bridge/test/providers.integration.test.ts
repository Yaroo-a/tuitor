// Provider registry, CLI detection, session policy defaults (fail closed), cwd, the retry cap
// and quota events, against the fake ACP agent. No real agent CLI and no model are involved.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLAUDE_CODE_ISOLATION_META,
  CLAUDE_ORG_CONFIG_RETRY,
  isAbsolutePath,
  type AgentSession,
  type AgentSessionEvent,
  type SessionMeta,
} from '@tutor/contracts';
import {
  AcpAgentProvider,
  AgentBridgeError,
  agentEnv,
  createAgentProvider,
  DEFAULT_PROVIDER_ID,
  detectCli,
  executableCandidates,
  isWindowsShim,
  resolveExecutable,
  resolveSessionPolicy,
  type DetectFs,
} from '../src/index.js';
import { FAKE_AGENT_PATH } from '@tutor/testkit';
import { spawnAgentProcess } from '../src/process.js';
import { fakeConfig, harness, parentEnv, TUTOR_MCP, waitFor, type Harness } from './helpers.js';

let h: Harness;
const sessions: AgentSession[] = [];
beforeEach(() => {
  h = harness();
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.kill()));
  h.cleanup();
});

function byEvent(name: string): Record<string, unknown>[] {
  return h.records().filter((r) => r.event === name);
}

function bridgeError(fn: () => unknown): AgentBridgeError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentBridgeError);
    return error as AgentBridgeError;
  }
  throw new Error('expected an AgentBridgeError');
}

async function rejection(promise: Promise<unknown>): Promise<AgentBridgeError> {
  const error = await promise.then(
    () => {
      throw new Error('expected the promise to reject');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AgentBridgeError);
  return error as AgentBridgeError;
}

const deny = (): Promise<'deny'> => Promise.resolve('deny');

function fakeFs(files: readonly string[], executable: readonly string[] = files): DetectFs {
  const fileSet = new Set(files);
  const execSet = new Set(executable);
  return {
    isFile: (path) => Promise.resolve(fileSet.has(path)),
    isExecutable: (path) => Promise.resolve(execSet.has(path)),
  };
}

function claudeMetaWith(patch: Partial<SessionMeta['claudeCode']['options']>): SessionMeta {
  return {
    claudeCode: {
      options: { ...CLAUDE_CODE_ISOLATION_META.claudeCode.options, ...patch },
    },
  };
}

describe('provider registry', () => {
  it('defaults to antigravity and switches provider only through config', async () => {
    expect(DEFAULT_PROVIDER_ID).toBe('antigravity');
    const providers = {
      antigravity: fakeConfig(h, { scenario: 'chat', id: 'antigravity' }),
      'claude-code': fakeConfig(h, { scenario: 'auto-mode', id: 'claude-code' }),
    };
    const base = { providers, cwd: h.dir, parentEnv: parentEnv(), killGraceMs: 300 };

    const agy = createAgentProvider(base);
    expect(agy.id).toBe('antigravity');
    sessions.push(await agy.spawn({ mcpServers: [TUTOR_MCP], onPermissionRequest: deny }));

    // Same code, only the config's `selected` changed.
    const claude = createAgentProvider({ ...base, selected: 'claude-code' });
    expect(claude.id).toBe('claude-code');
    sessions.push(await claude.spawn({ mcpServers: [TUTOR_MCP], onPermissionRequest: deny }));

    // The agent each provider started is the one from its config: agy got no `_meta`, Claude
    // got the isolation `_meta` and was switched to `default`.
    const created = byEvent('session/new').map((r) => (r.params as { _meta?: unknown })._meta);
    expect(created).toEqual([undefined, CLAUDE_CODE_ISOLATION_META]);
    expect(byEvent('set_mode')).toHaveLength(1);
  });

  it('refuses codex in M1 with a clear error', () => {
    const error = bridgeError(() =>
      createAgentProvider({
        selected: 'codex',
        providers: { codex: { id: 'codex', command: { command: 'node', args: ['/x/codex.js'] } } },
        cwd: h.dir,
      }),
    );
    expect(error.kind).toBe('unsupported_provider');
    expect(error.message).toMatch(/codex.*not supported/i);
    expect(
      bridgeError(
        () =>
          new AcpAgentProvider({
            config: { id: 'codex', command: { command: 'node', args: [] } },
            cwd: h.dir,
          }),
      ).kind,
    ).toBe('unsupported_provider');
  });

  it('reports a selected provider without config, a mismatched id, an unknown id', () => {
    const agyConfig = fakeConfig(h, { scenario: 'chat' });
    expect(
      bridgeError(() =>
        createAgentProvider({
          selected: 'claude-code',
          providers: { antigravity: agyConfig },
          cwd: h.dir,
        }),
      ).kind,
    ).toBe('config_invalid');
    expect(
      bridgeError(() =>
        createAgentProvider({
          selected: 'claude-code',
          providers: { 'claude-code': agyConfig },
          cwd: h.dir,
        }),
      ).kind,
    ).toBe('config_invalid');
    expect(
      bridgeError(() =>
        createAgentProvider({
          selected: 'gpt' as 'codex',
          providers: { antigravity: agyConfig },
          cwd: h.dir,
        }),
      ).kind,
    ).toBe('config_invalid');
    // Shell strings are not commands.
    expect(
      bridgeError(() =>
        createAgentProvider({
          providers: {
            antigravity: { id: 'antigravity', command: { command: 'agy acp', args: [] } },
          },
          cwd: h.dir,
        }),
      ).kind,
    ).toBe('config_invalid');
  });
});

describe('CLI detection', () => {
  it.runIf(process.platform === 'win32')('Windows: finds a bare name via PATHEXT', async () => {
    const bin = join(h.dir, 'bin');
    mkdirSync(bin);
    const exe = join(bin, 'fake-agy.CMD');
    writeFileSync(exe, '@exit 0\r\n');
    const env = { Path: bin, PATHEXT: '.EXE;.CMD' };
    expect(await resolveExecutable('fake-agy', { env, platform: 'win32' })).toBe(exe);
    expect(await resolveExecutable('missing-agy', { env, platform: 'win32' })).toBeNull();
  });

  // POSIX: a file without the executable bit is not a CLI (Windows has no such bit).
  it.skipIf(process.platform === 'win32')(
    'finds a bare name in the agent PATH and an absolute path, without a shell',
    async () => {
      const bin = join(h.dir, 'bin');
      mkdirSync(bin);
      const exe = join(bin, 'fake-agy');
      writeFileSync(exe, '#!/bin/sh\nexit 0\n');
      chmodSync(exe, 0o755);
      const notExe = join(bin, 'plain-file');
      writeFileSync(notExe, '');
      const env = { PATH: bin };
      expect(await resolveExecutable('fake-agy', { env, platform: 'linux' })).toBe(exe);
      expect(await resolveExecutable(exe, { env, platform: 'linux' })).toBe(exe);
      expect(await resolveExecutable('plain-file', { env, platform: 'linux' })).toBeNull();
      expect(
        await resolveExecutable('fake-agy', { env: { PATH: '' }, platform: 'linux' }),
      ).toBeNull();
    },
  );

  it('missing CLI -> cli_missing with a human message; auth status unavailable', async () => {
    const config = fakeConfig(h, { scenario: 'chat', command: '/nonexistent/dir/agy' });
    const provider = createAgentProvider({ providers: { antigravity: config }, cwd: h.dir });
    const detection = await provider.detectCli();
    expect(detection).toMatchObject({ status: 'missing', what: 'command' });
    const error = await rejection(provider.spawn({ mcpServers: [], onPermissionRequest: deny }));
    expect(error.kind).toBe('cli_missing');
    expect(error.providerId).toBe('antigravity');
    expect(error.message).toMatch(/Antigravity CLI.*\/nonexistent\/dir\/agy.*does not exist/);
    const status = await provider.getAuthStatus();
    expect(status).toMatchObject({ status: 'unavailable', onboarding: 'other' });
    expect(byEvent('initialize')).toEqual([]);
  });

  it('missing Claude adapter entry -> cli_missing', async () => {
    const entry = join(h.dir, 'no-adapter', 'dist', 'index.js');
    const detection = await detectCli(
      'claude-code',
      { command: 'node', args: [entry] },
      { env: { PATH: process.env.PATH } },
    );
    expect(detection).toMatchObject({ status: 'missing', what: 'adapter', target: entry });
    const ok = await detectCli(
      'claude-code',
      { command: 'node', args: [FAKE_AGENT_PATH] },
      { env: { PATH: process.env.PATH } },
    );
    expect(ok.status).toBe('found');
  });

  it('pure Windows/PATHEXT resolution runs on any host with injectable fs', async () => {
    const env = {
      Path: '.;;bin;.\\rel;..\\up;C:drive-rel;\\root-rel;/usr/bin;C:\\shims;C:\\real;\\\\srv\\share\\bin',
      PATHEXT: '.EXE;.exe;.CMD;.BAT',
    };
    expect(executableCandidates('agy', { env, platform: 'win32' })).toEqual([
      'C:\\shims\\agy',
      'C:\\shims\\agy.EXE',
      'C:\\shims\\agy.CMD',
      'C:\\shims\\agy.BAT',
      'C:\\real\\agy',
      'C:\\real\\agy.EXE',
      'C:\\real\\agy.CMD',
      'C:\\real\\agy.BAT',
      '\\\\srv\\share\\bin\\agy',
      '\\\\srv\\share\\bin\\agy.EXE',
      '\\\\srv\\share\\bin\\agy.CMD',
      '\\\\srv\\share\\bin\\agy.BAT',
    ]);
    expect(executableCandidates('agy', { env: { Path: 'C:\\bin' }, platform: 'win32' })).toEqual([
      'C:\\bin\\agy',
      'C:\\bin\\agy.COM',
      'C:\\bin\\agy.EXE',
      'C:\\bin\\agy.BAT',
      'C:\\bin\\agy.CMD',
    ]);
    expect(
      executableCandidates('agy', { env: { Path: 'C:\\bin', PATHEXT: '' }, platform: 'win32' }),
    ).toEqual(['C:\\bin\\agy']);
    expect(
      executableCandidates('sub\\agy', { env: { Path: 'C:\\bin' }, platform: 'win32' }),
    ).toEqual([]);
    expect(
      executableCandidates('/usr/bin/agy', { env: { Path: 'C:\\bin' }, platform: 'win32' }),
    ).toEqual([]);

    // Relative entries are ignored even if files exist there.
    const fsWithRelAndReal = fakeFs(['agy.EXE', 'bin\\agy.EXE', 'C:\\real\\agy.EXE']);
    expect(await resolveExecutable('agy', { env, platform: 'win32', fs: fsWithRelAndReal })).toBe(
      'C:\\real\\agy.EXE',
    );

    // PATHEXT order: first match wins even if a real .exe exists later in PATH.
    const fsWithShimFirst = fakeFs(['C:\\shims\\agy.CMD', 'C:\\real\\agy.EXE']);
    expect(await resolveExecutable('agy', { env, platform: 'win32', fs: fsWithShimFirst })).toBe(
      'C:\\shims\\agy.CMD',
    );
    expect(
      await detectCli(
        'antigravity',
        { command: 'agy', args: [] },
        {
          env,
          platform: 'win32',
          fs: fsWithShimFirst,
        },
      ),
    ).toMatchObject({
      status: 'unsupported_shim',
      path: 'C:\\shims\\agy.CMD',
      target: 'agy',
    });

    // Rejects both .cmd and .bat (case-insensitive), as bare names or absolute paths.
    for (const shimPath of [
      'C:\\npm\\agy.cmd',
      'C:\\npm\\agy.CMD',
      'C:\\npm\\agy.bat',
      'C:\\npm\\agy.BAT',
    ]) {
      expect(isWindowsShim(shimPath)).toBe(true);
      expect(
        await detectCli(
          'antigravity',
          { command: shimPath, args: [] },
          {
            env: {},
            platform: 'win32',
            fs: fakeFs([shimPath]),
          },
        ),
      ).toMatchObject({ status: 'unsupported_shim', path: shimPath, target: shimPath });
    }
    expect(isWindowsShim('C:\\bin\\agy.exe')).toBe(false);
    expect(
      await detectCli(
        'antigravity',
        { command: 'agy', args: [] },
        {
          env,
          platform: 'win32',
          fs: fsWithRelAndReal,
        },
      ),
    ).toEqual({ status: 'found', path: 'C:\\real\\agy.EXE' });

    // Linux also ignores relative PATH entries and Windows paths.
    expect(
      executableCandidates('agy', {
        env: { PATH: '.:bin::./rel:../up:C:\\bin:/opt/bin' },
        platform: 'linux',
      }),
    ).toEqual(['/opt/bin/agy']);
  });

  it('Claude run via node requires an absolute existing adapterEntry (win32 and spawn)', async () => {
    const winEnv = { Path: 'C:\\Program Files\\nodejs', PATHEXT: '.EXE;.CMD' };
    const nodeExe = 'C:\\Program Files\\nodejs\\node.EXE';
    const adapter = 'C:\\adapter\\dist\\index.js';
    const fs = fakeFs([nodeExe, adapter]);

    expect(
      await detectCli(
        'claude-code',
        { command: 'node', args: [] },
        {
          env: winEnv,
          platform: 'win32',
          fs,
        },
      ),
    ).toMatchObject({ status: 'invalid', what: 'adapter', target: '' });
    expect(
      await detectCli(
        'claude-code',
        { command: 'node', args: ['dist\\index.js'] },
        {
          env: winEnv,
          platform: 'win32',
          fs,
        },
      ),
    ).toMatchObject({ status: 'invalid', what: 'adapter', target: 'dist\\index.js' });
    expect(
      await detectCli(
        'claude-code',
        { command: 'node', args: ['C:\\missing\\index.js'] },
        {
          env: winEnv,
          platform: 'win32',
          fs,
        },
      ),
    ).toMatchObject({ status: 'missing', what: 'adapter', target: 'C:\\missing\\index.js' });
    expect(
      await detectCli(
        'claude-code',
        { command: 'node', args: [adapter] },
        {
          env: winEnv,
          platform: 'win32',
          fs,
        },
      ),
    ).toEqual({ status: 'found', path: nodeExe });

    // Through AcpAgentProvider.spawn(), missing, relative, or nonexistent adapterEntry -> config_invalid.
    const missingEntry = join(h.dir, 'no-adapter', 'dist', 'index.js');
    for (const args of [[], ['relative/index.js'], [missingEntry]]) {
      const provider = new AcpAgentProvider({
        config: { id: 'claude-code', command: { command: 'node', args } },
        cwd: h.dir,
      });
      const error = await rejection(provider.spawn({ mcpServers: [], onPermissionRequest: deny }));
      expect(error.kind).toBe('config_invalid');
    }
    expect(byEvent('initialize')).toEqual([]);
  });

  it('spawns the resolved absolute path rather than the bare command name', async () => {
    const expected = await resolveExecutable('node', { env: agentEnv(parentEnv(), undefined) });
    expect(expected).not.toBeNull();
    expect(isAbsolutePath(expected ?? '')).toBe(true);

    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'chat', command: 'node' }),
      cwd: h.dir,
      parentEnv: parentEnv(),
      killGraceMs: 300,
    });
    sessions.push(await provider.spawn({ mcpServers: [], onPermissionRequest: deny }));
    expect(byEvent('probe')[0]?.argv0).toBe(expected);

    expect(
      bridgeError(() =>
        spawnAgentProcess({
          command: { command: 'node', args: [] },
          cwd: h.dir,
          parentEnv: parentEnv(),
        }),
      ).kind,
    ).toBe('config_invalid');
  });
});

describe('session policy from PROVIDER_SESSION_DEFAULTS (fail closed)', () => {
  it('Claude without explicit settings still gets default mode, report check and isolation', () => {
    const policy = resolveSessionPolicy('claude-code', {});
    expect(policy).toMatchObject({
      requiredMode: 'default',
      requireModeReport: true,
      sessionMeta: CLAUDE_CODE_ISOLATION_META,
      effortConfigId: 'effort',
    });
    expect(resolveSessionPolicy('antigravity')).toMatchObject({
      requiredMode: 'default',
      requireModeReport: false,
      sessionMeta: undefined,
      effortConfigId: 'thought_level',
    });
  });

  it('Claude config without requiredMode/sessionMeta is switched auto -> default', async () => {
    const config = fakeConfig(h, { scenario: 'auto-mode', id: 'claude-code' });
    expect(config).not.toHaveProperty('requiredMode');
    expect(config).not.toHaveProperty('sessionMeta');
    const provider = createAgentProvider({
      selected: 'claude-code',
      providers: { 'claude-code': config },
      cwd: h.dir,
      parentEnv: parentEnv(),
      killGraceMs: 300,
    });
    sessions.push(await provider.spawn({ mcpServers: [TUTOR_MCP], onPermissionRequest: deny }));
    expect(byEvent('set_mode').map((r) => r.params)).toEqual([
      { sessionId: 'fake-session-1', modeId: 'default' },
    ]);
    expect((byEvent('session/new')[0]?.params as { _meta?: unknown })._meta).toEqual(
      CLAUDE_CODE_ISOLATION_META,
    );
  });

  it('Claude without a mode report does not start, even with no explicit settings', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'no-modes', id: 'claude-code' }),
      cwd: h.dir,
      killGraceMs: 300,
    });
    const error = await rejection(
      provider.spawn({ mcpServers: [TUTOR_MCP], onPermissionRequest: deny }),
    );
    expect(error.kind).toBe('policy_unsupported');
  });

  it('rejects overrides that weaken the provider default', async () => {
    const weak = [{ requiredMode: null }, { requireModeReport: false }] as const;
    for (const override of weak) {
      const error = bridgeError(
        () =>
          new AcpAgentProvider({
            config: fakeConfig(h, { scenario: 'auto-mode', id: 'claude-code', config: override }),
            cwd: h.dir,
          }),
      );
      expect(error.kind).toBe('config_invalid');
    }
    // agy has no `_meta` options; Claude's isolation meta must not be sent to it.
    expect(
      bridgeError(
        () =>
          new AcpAgentProvider({
            config: fakeConfig(h, {
              scenario: 'chat',
              config: { sessionMeta: CLAUDE_CODE_ISOLATION_META },
            }),
            cwd: h.dir,
          }),
      ).kind,
    ).toBe('config_invalid');
    // Spawn options are checked the same way, before anything is started.
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'auto-mode', id: 'claude-code' }),
      cwd: h.dir,
    });
    const error = await rejection(
      provider.spawn({ mcpServers: [], requiredMode: null, onPermissionRequest: deny }),
    );
    expect(error.kind).toBe('config_invalid');
    expect(byEvent('initialize')).toEqual([]);
  });

  it('accepts absent or deep-equal Claude sessionMeta and rejects every weakening override', async () => {
    const reorderedMeta: SessionMeta = {
      claudeCode: {
        options: {
          persistSession: false,
          skills: [],
          tools: [],
          strictMcpConfig: true,
          settingSources: [],
        },
      },
    };
    for (const accepted of [
      {},
      { sessionMeta: undefined },
      { sessionMeta: CLAUDE_CODE_ISOLATION_META },
      { sessionMeta: structuredClone(CLAUDE_CODE_ISOLATION_META) },
      { sessionMeta: reorderedMeta },
    ]) {
      expect(resolveSessionPolicy('claude-code', accepted).sessionMeta).toEqual(
        CLAUDE_CODE_ISOLATION_META,
      );
    }

    const validProvider = new AcpAgentProvider({
      config: fakeConfig(h, {
        scenario: 'auto-mode',
        id: 'claude-code',
        config: { sessionMeta: structuredClone(CLAUDE_CODE_ISOLATION_META) },
      }),
      cwd: h.dir,
    });

    const weakenedMetas: readonly SessionMeta[] = [
      claudeMetaWith({ settingSources: ['user'] }),
      claudeMetaWith({ settingSources: ['project'] }),
      claudeMetaWith({ settingSources: ['local'] }),
      claudeMetaWith({ strictMcpConfig: false }),
      claudeMetaWith({ tools: ['Bash'] }),
      claudeMetaWith({ skills: ['my-skill'] }),
      claudeMetaWith({ persistSession: true }),
      {
        claudeCode: {
          options: { ...CLAUDE_CODE_ISOLATION_META.claudeCode.options, extra: true },
        },
      } as unknown as SessionMeta,
      null as unknown as SessionMeta,
    ];
    for (const sessionMeta of weakenedMetas) {
      expect(bridgeError(() => resolveSessionPolicy('claude-code', { sessionMeta })).kind).toBe(
        'config_invalid',
      );
      expect(
        bridgeError(
          () =>
            new AcpAgentProvider({
              config: fakeConfig(h, {
                scenario: 'auto-mode',
                id: 'claude-code',
                config: { sessionMeta },
              }),
              cwd: h.dir,
            }),
        ).kind,
      ).toBe('config_invalid');
      const spawnError = await rejection(
        validProvider.spawn({ mcpServers: [], sessionMeta, onPermissionRequest: deny }),
      );
      expect(spawnError.kind).toBe('config_invalid');
    }
    expect(byEvent('initialize')).toEqual([]);
  });
});

describe('cwd', () => {
  it('passes SpawnSessionOptions.cwd to the process and session/new, else the default', async () => {
    const other = join(h.dir, 'lesson-cwd');
    mkdirSync(other);
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'chat' }),
      cwd: h.dir,
      killGraceMs: 300,
    });
    sessions.push(
      await provider.spawn({ cwd: other, mcpServers: [], onPermissionRequest: deny }),
      await provider.spawn({ mcpServers: [], onPermissionRequest: deny }),
    );
    // The process reports its real path (macOS: /var -> /private/var).
    const real = (p: string): string => realpathSync.native(p);
    expect(byEvent('initialize').map((r) => real(r.cwd as string))).toEqual([
      real(other),
      real(h.dir),
    ]);
    expect(byEvent('session/new').map((r) => (r.params as { cwd: string }).cwd)).toEqual([
      other,
      h.dir,
    ]);
    await expect(
      provider.spawn({ cwd: 'relative/dir', mcpServers: [], onPermissionRequest: deny }),
    ).rejects.toThrow();
  });

  it('getAuthStatus runs its throwaway session in the configured cwd', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'chat' }),
      cwd: h.dir,
      killGraceMs: 300,
    });
    expect(await provider.getAuthStatus()).toEqual({ status: 'ok' });
    expect(byEvent('session/new').map((r) => (r.params as { cwd: string }).cwd)).toEqual([h.dir]);
  });
});

describe('org-config retry hard cap', () => {
  it('never exceeds CLAUDE_ORG_CONFIG_RETRY.attempts, even if config asks for more', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'org-always', id: 'claude-code' }),
      cwd: h.dir,
      killGraceMs: 300,
      sessionNewRetry: { attempts: 50, delayMs: 5 },
    });
    const error = await rejection(provider.spawn({ mcpServers: [], onPermissionRequest: deny }));
    expect(error.kind).toBe('protocol');
    expect(error.message).toContain('org_config_required_unavailable');
    expect(byEvent('session/new')).toHaveLength(CLAUDE_ORG_CONFIG_RETRY.attempts);
  });

  it('does not retry non-transient errors', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'auth', id: 'claude-code' }),
      cwd: h.dir,
      killGraceMs: 300,
      sessionNewRetry: { delayMs: 5 },
    });
    const error = await rejection(provider.spawn({ mcpServers: [], onPermissionRequest: deny }));
    expect(error.kind).toBe('auth_required');
    expect(byEvent('session/new')).toHaveLength(1);
  });
});

describe('quota_update', () => {
  it('Claude quota/status_update becomes a contract quota_update event', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'quota', id: 'claude-code' }),
      cwd: h.dir,
      killGraceMs: 300,
    });
    const session = await provider.spawn({ mcpServers: [], onPermissionRequest: deny });
    sessions.push(session);
    const events: AgentSessionEvent[] = [];
    session.onEvent((e) => events.push(e));
    await waitFor(() => events.some((e) => e.type === 'quota_update'));
    expect(events.filter((e) => e.type === 'quota_update')).toEqual([
      {
        type: 'quota_update',
        quota: {
          five_hour: { usedPercent: 12, resetsAt: '2026-12-21T18:00:00Z', status: 'ok' },
          seven_day: { usedPercent: 80, status: 'warning' },
          extraUsageEnabled: false,
        },
      },
    ]);
  });

  it('is ignored for providers without quota capability', async () => {
    const provider = new AcpAgentProvider({
      config: fakeConfig(h, { scenario: 'quota' }),
      cwd: h.dir,
      killGraceMs: 300,
    });
    const session = await provider.spawn({ mcpServers: [], onPermissionRequest: deny });
    sessions.push(session);
    const events: AgentSessionEvent[] = [];
    session.onEvent((e) => events.push(e));
    expect(events).toEqual([]);
  });
});
