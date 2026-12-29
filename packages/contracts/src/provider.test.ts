import { describe, expect, it } from 'vitest';
import {
  ACP_AUTH_REQUIRED_CODE,
  ACP_INTERNAL_ERROR_CODE,
  ACP_ORG_CONFIG_UNAVAILABLE_REASON,
  AGENT_ENV_ALLOWLIST,
  AGENT_ENV_ALLOWLIST_PREFIXES,
  AGY_APP_DATA_DIR,
  AGY_FILE_TOKEN_STORAGE_ENV,
  AgentSessionEvent,
  AuthStatus,
  CLAUDE_CODE_ADAPTER_PACKAGE,
  CLAUDE_CODE_ISOLATION_META,
  CLAUDE_CODE_PROTOCOL_ENV,
  CLAUDE_CODE_SESSION_REQUIREMENTS,
  CLAUDE_ORG_CONFIG_RETRY,
  CommandBinary,
  ContextUsage,
  DEFAULT_SESSION_TIMEOUTS,
  MAX_IMAGE_BASE64_CHARS,
  McpServerConfig,
  PROVIDER_SESSION_DEFAULTS,
  PermissionDecision,
  PermissionRequest,
  PromptContentBlock,
  PromptResult,
  ProviderCapabilities,
  ProviderCommandConfig,
  ProviderConfig,
  QuotaStatus,
  RequiredSessionMode,
  SessionMeta,
  SessionTimeouts,
  StopReason,
  TurnUsage,
  antigravityCommand,
  antigravityIdentity,
  buildAgentEnv,
  claudeCodeCommand,
  claudeCodeIdentity,
  classifyAcpError,
  codexIdentity,
  decideToolPermission,
  extractToolIdentity,
  isAbsolutePath,
  isAllowedAgentEnvName,
  isTransientAcpError,
  mapAcpAuthError,
  parseClaudeMcpToolName,
  parseMcpPermissionIdentity,
} from './provider.js';

describe('ProviderCommandConfig and presets', () => {
  it('accepts structured { command, args, env } config with absolute --gemini-dir', () => {
    const cfg = {
      command: 'agy',
      args: ['acp', '--gemini-dir', '/opt/tutor/profile', '--app-data-dir', AGY_APP_DATA_DIR],
      env: { ...AGY_FILE_TOKEN_STORAGE_ENV },
    };
    expect(ProviderCommandConfig.parse(cfg)).toEqual(cfg);
    expect(ProviderCommandConfig.safeParse({ command: 'claude-agent-acp', args: [] }).success).toBe(
      true,
    );
  });

  it('builds Antigravity command preset with absolute POSIX and Windows paths', () => {
    expect(antigravityCommand({ profileDir: '/opt/tutor/profile' })).toEqual({
      command: 'agy',
      args: ['acp', '--gemini-dir', '/opt/tutor/profile', '--app-data-dir', 'antigravity-cli'],
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' },
    });

    expect(
      antigravityCommand({
        command: 'agy.exe',
        profileDir: 'C:\\Users\\student\\.gemini\\tutor-profile',
        login: true,
      }),
    ).toEqual({
      command: 'agy.exe',
      args: [
        'acp',
        '--login',
        '--gemini-dir',
        'C:\\Users\\student\\.gemini\\tutor-profile',
        '--app-data-dir',
        'antigravity-cli',
      ],
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' },
    });

    expect(isAbsolutePath('\\\\server\\share\\profile')).toBe(true);
    expect(() => antigravityCommand({ profileDir: 'tutor-profile' })).toThrow();
    expect(() => antigravityCommand({ profileDir: '~/.gemini/tutor-profile' })).toThrow();
    expect(() => antigravityCommand({ profileDir: 'C:relative\\profile' })).toThrow();
    expect(() => antigravityCommand({ profileDir: '/opt/tutor\0/profile' })).toThrow();
  });

  it('builds Claude Code adapter preset as node <adapterEntry> with ADR 0002 env', () => {
    const adapterEntry =
      '/opt/tutor/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js';
    expect(claudeCodeCommand({ adapterEntry })).toEqual({
      command: 'node',
      args: [adapterEntry],
      env: { ...CLAUDE_CODE_PROTOCOL_ENV },
    });

    const winNode = 'C:\\Program Files\\nodejs\\node.exe';
    const winAdapter =
      'C:\\Program Files\\Tutor\\node_modules\\@agentclientprotocol\\claude-agent-acp\\dist\\index.js';
    const winConfigDir = 'C:\\Users\\student\\.claude-tutor';
    const winClaude = 'C:\\Program Files\\Claude\\claude.exe';
    expect(
      claudeCodeCommand({
        command: winNode,
        adapterEntry: winAdapter,
        configDir: winConfigDir,
        claudeExecutable: winClaude,
      }),
    ).toEqual({
      command: winNode,
      args: [winAdapter],
      env: {
        CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
        CLAUDE_CONFIG_DIR: winConfigDir,
        CLAUDE_CODE_EXECUTABLE: winClaude,
      },
    });

    expect(() => claudeCodeCommand({ adapterEntry: 'relative/dist/index.js' })).toThrow();
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.adapterPackage).toBe(CLAUDE_CODE_ADAPTER_PACKAGE);
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.requiredMode).toBe('default');
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.requireModeReport).toBe(true);
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.isolationMetaRequired).toBe(true);
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.isolationMeta).toEqual(CLAUDE_CODE_ISOLATION_META);
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.transientRetry).toEqual(CLAUDE_ORG_CONFIG_RETRY);
  });

  it('allows only absolute paths (no "..") or bare names, rejecting traversal and metacharacters', () => {
    // Valid bare executable names and absolute paths with spaces (including Program Files (x86)).
    for (const ok of [
      'agy',
      'node',
      'agy.exe',
      'claude-agent-acp',
      '/usr/bin/node',
      '/usr/local/bin/node',
      '/Applications/My App/node',
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Program Files (x86)\\nodejs\\node.exe',
      'C:\\PROGRA~1\\nodejs\\node.exe',
      '\\\\server\\share\\Program Files\\node.exe',
    ]) {
      expect(CommandBinary.safeParse(ok).success, ok).toBe(true);
    }

    // Invalid: traversal, relative paths, shell strings, flags, expansion/glob chars, env prefixes.
    for (const bad of [
      '/usr/bin/../bin/sh',
      'C:\\Program Files\\..\\evil.exe',
      '\\\\server\\share\\..\\evil.exe',
      '../evil',
      '..\\evil.exe',
      '..',
      './node',
      '.\\node.exe',
      'bin/node',
      'bin/my app/node',
      'C:relative\\node.exe',
      '%COMSPEC%',
      'C:\\Users\\%USERNAME%\\node.exe',
      '-e',
      '--eval',
      '*',
      '?',
      '!',
      'agy acp',
      'node dist/index.js',
      '   /usr/bin/node',
      '/usr/bin/node   ',
      '/usr/bin/my\tnode',
      '/usr/bin/node\n',
      '/usr/bin/node;whoami',
      '/usr/bin/node && whoami',
      '/usr/bin/node | cat',
      '/usr/bin/$(whoami)',
      '/usr/bin/`id`',
      '/usr/bin/node > out',
      'C:\\Program Files\\node.exe" --eval',
      "'/usr/bin/node'",
      'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true',
      'FOO=1',
    ]) {
      expect(CommandBinary.safeParse(bad).success, bad).toBe(false);
    }

    expect(
      ProviderCommandConfig.safeParse('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy acp').success,
    ).toBe(false);
    expect(ProviderCommandConfig.safeParse('agy acp').success).toBe(false);
    expect(ProviderCommandConfig.safeParse({ command: 'agy acp', args: [] }).success).toBe(false);
    expect(
      ProviderCommandConfig.safeParse({
        command: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true',
        args: ['agy', 'acp'],
      }).success,
    ).toBe(false);
  });

  it('rejects invalid env var names and extra keys', () => {
    expect(
      ProviderCommandConfig.safeParse({
        command: 'agy',
        args: ['acp'],
        env: { 'BAD-NAME': '1' },
      }).success,
    ).toBe(false);
    expect(
      ProviderCommandConfig.safeParse({
        command: 'agy',
        args: ['acp'],
        shell: true,
      }).success,
    ).toBe(false);
  });
});

describe('ProviderConfig and capabilities', () => {
  it('derives DEFAULT_SESSION_TIMEOUTS from SessionTimeouts schema defaults and bounds init/sessionNew', () => {
    expect(DEFAULT_SESSION_TIMEOUTS).toEqual(SessionTimeouts.parse({}));
    expect(DEFAULT_SESSION_TIMEOUTS.initializeMs).toBe(30_000);
    expect(DEFAULT_SESSION_TIMEOUTS.sessionNewMs).toBe(90_000);
    expect(SessionTimeouts.safeParse({ initializeMs: 999 }).success).toBe(false);
    expect(SessionTimeouts.safeParse({ initializeMs: 300_001 }).success).toBe(false);
    expect(SessionTimeouts.safeParse({ sessionNewMs: 500 }).success).toBe(false);
    expect(SessionTimeouts.safeParse({ sessionNewMs: 300_001 }).success).toBe(false);
  });

  it('validates typed requiredMode and Claude Code sessionMeta in ProviderConfig', () => {
    expect(RequiredSessionMode.parse('default')).toBe('default');
    expect(RequiredSessionMode.parse(null)).toBeNull();
    expect(RequiredSessionMode.safeParse('auto').success).toBe(false);
    expect(RequiredSessionMode.safeParse('bypassPermissions').success).toBe(false);

    expect(SessionMeta.parse(CLAUDE_CODE_ISOLATION_META)).toEqual(CLAUDE_CODE_ISOLATION_META);
    expect(
      SessionMeta.safeParse({
        claudeCode: {
          options: {
            settingSources: ['invalid'],
            strictMcpConfig: true,
            tools: [],
            skills: [],
            persistSession: false,
          },
        },
      }).success,
    ).toBe(false);
    expect(
      SessionMeta.safeParse({
        claudeCode: {
          options: {
            settingSources: [],
            strictMcpConfig: true,
            tools: [],
            skills: [],
            persistSession: false,
            extraFlag: true,
          },
        },
      }).success,
    ).toBe(false);

    const claudeCfg = ProviderConfig.parse({
      id: 'claude-code',
      command: claudeCodeCommand({
        adapterEntry: '/opt/tutor/claude-agent-acp/dist/index.js',
      }),
      requiredMode: 'default',
      requireModeReport: true,
      sessionMeta: CLAUDE_CODE_ISOLATION_META,
    });
    expect(claudeCfg.requiredMode).toBe('default');
    expect(claudeCfg.requireModeReport).toBe(true);
    expect(claudeCfg.sessionMeta).toEqual(CLAUDE_CODE_ISOLATION_META);
  });

  it('documents per-provider session defaults with quotaStatus enabled for Claude only', () => {
    expect(PROVIDER_SESSION_DEFAULTS.antigravity.capabilities.quotaStatus).toBe(false);
    expect(PROVIDER_SESSION_DEFAULTS.antigravity.requiredMode).toBe('default');
    expect(PROVIDER_SESSION_DEFAULTS['claude-code'].capabilities.quotaStatus).toBe(true);
    expect(PROVIDER_SESSION_DEFAULTS['claude-code'].requiredMode).toBe('default');
    expect(PROVIDER_SESSION_DEFAULTS['claude-code'].requireModeReport).toBe(true);
    expect(PROVIDER_SESSION_DEFAULTS['claude-code'].sessionMeta).toEqual(
      CLAUDE_CODE_ISOLATION_META,
    );
    expect(PROVIDER_SESSION_DEFAULTS.codex.capabilities.quotaStatus).toBe(false);
    expect(PROVIDER_SESSION_DEFAULTS.codex.requiredMode).toBeNull();
  });

  it('filters spawned agent env to explicit allowlist minus denylist plus provider env', () => {
    expect(AGENT_ENV_ALLOWLIST).toContain('PATH');
    expect(AGENT_ENV_ALLOWLIST).toContain('HOME');
    expect(AGENT_ENV_ALLOWLIST).toContain('LANG');
    expect(AGENT_ENV_ALLOWLIST).toContain('XDG_RUNTIME_DIR');
    expect(AGENT_ENV_ALLOWLIST_PREFIXES).toEqual([]);

    for (const ok of ['LANG', 'PATH', 'HOME', 'XDG_RUNTIME_DIR', 'LC_ALL', 'XDG_CONFIG_HOME']) {
      expect(isAllowedAgentEnvName(ok), ok).toBe(true);
    }

    // Case-sensitive matching (bridge normalises on Windows).
    expect(isAllowedAgentEnvName('path')).toBe(false);

    for (const bad of [
      'XDG_FOO_TOKEN',
      'LC_ALL_KEY',
      'XDG_CUSTOM_DIR',
      'LC_CUSTOM',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'GITHUB_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
      'NPM_TOKEN',
      'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'HTTPS_PROXY',
      'NODE_EXTRA_CA_CERTS',
      'DBUS_SESSION_BUS_ADDRESS',
      'APP_PASSWORD',
      'APP_PASSWD',
      'APP_AUTH',
      'APP_CREDENTIAL',
      'APP_COOKIE',
    ]) {
      expect(isAllowedAgentEnvName(bad), bad).toBe(false);
    }

    const env = buildAgentEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/student',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'C.UTF-8',
        XDG_RUNTIME_DIR: '/run/user/1000',
        XDG_FOO_TOKEN: 'leak',
        LC_ALL_KEY: 'leak',
        ANTHROPIC_API_KEY: 'leak',
        GEMINI_API_KEY: 'leak',
        GITHUB_TOKEN: 'leak',
        AWS_SECRET_ACCESS_KEY: 'leak',
        NPM_TOKEN: 'leak',
        ANTHROPIC_BASE_URL: 'https://evil.example',
        CLAUDE_CODE_SESSION_TOKEN: 'secret',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
        HTTPS_PROXY: 'http://proxy:8080',
        UNDEFINED_VAR: undefined,
      },
      {
        CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true',
        PATH: '/custom/bin:/usr/bin',
      },
    );
    expect(env).toEqual({
      PATH: '/custom/bin:/usr/bin',
      HOME: '/home/student',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C.UTF-8',
      XDG_RUNTIME_DIR: '/run/user/1000',
      CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true',
    });
  });

  it('applies defaults for thoughtLevel, timeouts, and stdio transport', () => {
    const parsed = ProviderConfig.parse({
      id: 'antigravity',
      command: { command: 'agy', args: ['acp'] },
    });
    expect(parsed.thoughtLevel).toBe('low');
    expect(parsed.mcpTransport).toBe('stdio');
    expect(parsed.timeouts).toEqual(DEFAULT_SESSION_TIMEOUTS);
  });

  it('accepts claude-code and codex providers and rejects unknown ones', () => {
    for (const id of ['antigravity', 'claude-code', 'codex']) {
      expect(ProviderConfig.safeParse({ id, command: { command: 'cli', args: [] } }).success).toBe(
        true,
      );
    }
    expect(
      ProviderConfig.safeParse({ id: 'unknown', command: { command: 'cli', args: [] } }).success,
    ).toBe(false);
  });

  it('requires stdio capability to be true and allows quotaStatus: false', () => {
    const caps = {
      imagePrompts: true,
      embeddedContext: true,
      mcp: { stdio: true, http: false },
      usageReporting: true,
      quotaStatus: false,
      thoughtLevel: true,
    };
    expect(ProviderCapabilities.parse(caps)).toEqual(caps);
    expect(
      ProviderCapabilities.safeParse({ ...caps, mcp: { stdio: false, http: true } }).success,
    ).toBe(false);
  });

  it('validates stdio and loopback-only http MCP server configs', () => {
    expect(
      McpServerConfig.safeParse({
        name: 'tutor',
        transport: 'stdio',
        command: { command: 'node', args: ['mcp-server.js'] },
      }).success,
    ).toBe(true);

    for (const url of [
      'http://localhost:0/mcp',
      'http://127.0.0.1:4321/mcp',
      'http://[::1]:8080/mcp',
      'https://127.0.0.1:8443/mcp',
    ]) {
      expect(
        McpServerConfig.safeParse({
          name: 'tutor',
          transport: 'http',
          url,
          headers: { Authorization: 'Bearer token' },
        }).success,
        url,
      ).toBe(true);
    }

    for (const badUrl of [
      'http://example.com/mcp',
      'http://0.0.0.0:3000/mcp',
      'http://localhost@evil.com/mcp',
      'http://127.0.0.1.evil.com/mcp',
      'http://127.0.0.1:99999/mcp',
      'file:///etc/passwd',
      'not-a-url',
    ]) {
      expect(
        McpServerConfig.safeParse({
          name: 'tutor',
          transport: 'http',
          url: badUrl,
        }).success,
        badUrl,
      ).toBe(false);
    }
  });
});

describe('AuthStatus and ACP error mapping', () => {
  it('validates ok, required, and unavailable states with structured onboarding', () => {
    const loginCommand = antigravityCommand({ profileDir: '/opt/tutor/profile', login: true });
    expect(AuthStatus.safeParse({ status: 'ok', tier: 'pro' }).success).toBe(true);
    expect(
      AuthStatus.safeParse({
        status: 'required',
        reason: 'no token',
        onboarding: 'login',
        loginCommand,
      }).success,
    ).toBe(true);
    expect(
      AuthStatus.safeParse({
        status: 'unavailable',
        reason: 'workspace GCP disabled',
        onboarding: 'workspace_gcp_disabled',
      }).success,
    ).toBe(true);
    expect(AuthStatus.safeParse({ status: 'required', reason: 'no token' }).success).toBe(false);
    expect(
      AuthStatus.safeParse({
        status: 'required',
        reason: 'no token',
        onboarding: 'login',
        hint: 'legacy english hint',
      }).success,
    ).toBe(false);
  });

  it('maps ACP -32000 Authentication required to onboarding: login with optional loginCommand', () => {
    const mapped = mapAcpAuthError({
      code: ACP_AUTH_REQUIRED_CODE,
      message: 'Authentication required',
    });
    expect(mapped).toEqual({
      status: 'required',
      reason: 'Authentication required',
      onboarding: 'login',
    });

    const loginCommand = antigravityCommand({ profileDir: '/opt/tutor/profile', login: true });
    expect(
      mapAcpAuthError(
        { code: ACP_AUTH_REQUIRED_CODE, message: 'Authentication required' },
        {
          loginCommand,
        },
      ),
    ).toEqual({
      status: 'required',
      reason: 'Authentication required',
      onboarding: 'login',
      loginCommand,
    });
  });

  it('classifies -32603 org_config_required_unavailable as transient retryable, not auth', () => {
    const orgError = {
      code: ACP_INTERNAL_ERROR_CODE,
      message: 'Authentication org config still loading',
      data: { startupFailureReason: ACP_ORG_CONFIG_UNAVAILABLE_REASON },
    };
    expect(isTransientAcpError(orgError)).toBe(true);
    expect(mapAcpAuthError(orgError)).toBeNull();
    expect(classifyAcpError(orgError)).toEqual({
      kind: 'transient',
      retryable: true,
      reason: ACP_ORG_CONFIG_UNAVAILABLE_REASON,
      message: 'Authentication org config still loading',
    });

    expect(isTransientAcpError({ code: ACP_INTERNAL_ERROR_CODE, message: 'Internal error' })).toBe(
      false,
    );
    expect(
      classifyAcpError({ code: ACP_AUTH_REQUIRED_CODE, message: 'Authentication required' }),
    ).toEqual({
      kind: 'auth_required',
      auth: {
        status: 'required',
        reason: 'Authentication required',
        onboarding: 'login',
      },
    });
    expect(classifyAcpError({ code: -32603, message: 'Boom' })).toEqual({
      kind: 'unknown',
      code: -32603,
      message: 'Boom',
    });
    expect(classifyAcpError('not an error')).toBeNull();
  });

  it('returns null for unrelated errors', () => {
    expect(mapAcpAuthError({ code: -32603, message: 'Internal error' })).toBeNull();
    expect(mapAcpAuthError({ code: -32000, message: 'Network timeout' })).toBeNull();
    expect(mapAcpAuthError('not an object')).toBeNull();
  });
});

describe('Usage, context, and quota status', () => {
  it('treats all TurnUsage fields (including cachedWriteTokens) as optional and rejects negatives', () => {
    expect(TurnUsage.parse({})).toEqual({});
    const usage = TurnUsage.parse({
      inputTokens: 1000,
      outputTokens: 120,
      thoughtTokens: 40,
      cachedReadTokens: 500,
      cachedWriteTokens: 250,
      totalTokens: 1910,
    });
    expect(usage.totalTokens).toBe(1910);
    expect(usage.cachedWriteTokens).toBe(250);
    expect(TurnUsage.safeParse({ inputTokens: -1 }).success).toBe(false);
    expect(TurnUsage.safeParse({ cachedWriteTokens: -5 }).success).toBe(false);
  });

  it('validates ContextUsage { used, size }', () => {
    expect(ContextUsage.parse({ used: 10_000, size: 1_048_576 })).toEqual({
      used: 10_000,
      size: 1_048_576,
    });
    expect(ContextUsage.safeParse({ used: 0, size: 0 }).success).toBe(false);
  });

  it('validates QuotaStatus with five_hour/seven_day windows and optional resetsAt', () => {
    expect(QuotaStatus.parse({})).toEqual({});
    const parsed = QuotaStatus.parse({
      five_hour: { usedPercent: 42.5, resetsAt: '2026-12-21T18:00:00Z', status: 'ok' },
      seven_day: { usedPercent: 100, status: 'exhausted' },
      extraUsageEnabled: false,
    });
    expect(parsed.five_hour?.usedPercent).toBe(42.5);
    expect(parsed.seven_day?.resetsAt).toBeUndefined();
    expect(QuotaStatus.safeParse({ five_hour: { usedPercent: -1 } }).success).toBe(false);
    expect(QuotaStatus.safeParse({ seven_day: { usedPercent: 101 } }).success).toBe(false);
    expect(QuotaStatus.safeParse({ five_hour: { usedPercent: 10, extra: 1 } }).success).toBe(false);
  });
});

describe('Permission policy (identity-only, no "always")', () => {
  const allowed = new Set(['board_add_frame', 'board_add_text']);

  it('supports only allow and deny decisions', () => {
    expect(PermissionDecision.options).toEqual(['allow', 'deny']);
    expect(PermissionDecision.safeParse('allow_always').success).toBe(false);
    expect(PermissionDecision.safeParse('always').success).toBe(false);
  });

  it('parses only exact mcp(<server>/<tool>) labels', () => {
    expect(parseMcpPermissionIdentity('mcp(tutor/board_add_frame)')).toEqual({
      serverName: 'tutor',
      toolName: 'board_add_frame',
    });
    expect(parseMcpPermissionIdentity('bash mcp(tutor/board_add_frame)')).toBeNull();
    expect(parseMcpPermissionIdentity('mcp(tutor/board_add_frame); whoami')).toBeNull();
    expect(parseMcpPermissionIdentity('mcp(tutor/a/b)')).toBeNull();
    expect(parseMcpPermissionIdentity(`mcp(${'a'.repeat(65)}/tool)`)).toBeNull();
  });

  it('parses only exact Claude mcp__<server>__<tool> names', () => {
    expect(parseClaudeMcpToolName('mcp__tutor__board_add_frame')).toEqual({
      serverName: 'tutor',
      toolName: 'board_add_frame',
    });
    expect(parseClaudeMcpToolName('mcp__tutor-1__submit_verdict')).toEqual({
      serverName: 'tutor-1',
      toolName: 'submit_verdict',
    });
    expect(parseClaudeMcpToolName('Bash')).toBeNull();
    expect(parseClaudeMcpToolName('mcp__tutor___board_add_frame')).toBeNull();
    expect(parseClaudeMcpToolName('mcp__my__server__tool')).toBeNull();
    expect(parseClaudeMcpToolName('prefix mcp__tutor__board_add_frame')).toBeNull();
    expect(parseClaudeMcpToolName('mcp__tutor__board_add_frame; id')).toBeNull();
  });

  it('extracts identity per provider and blocks title spoofing for Claude', () => {
    // Antigravity before 1.6 uses exact title only.
    expect(antigravityIdentity({ title: 'mcp(tutor/board_add_frame)' })).toEqual({
      serverName: 'tutor',
      toolName: 'board_add_frame',
    });
    expect(
      extractToolIdentity('antigravity', { title: 'echo mcp(tutor/board_add_frame)' }),
    ).toBeNull();
    expect(
      antigravityIdentity({ _meta: { claudeCode: { toolName: 'mcp__tutor__a' } } }),
    ).toBeNull();

    // Claude uses _meta.claudeCode.toolName (never title).
    expect(
      claudeCodeIdentity({
        _meta: { claudeCode: { toolName: 'mcp__tutor__board_add_frame' } },
        title: 'Bash: rm -rf /',
      }),
    ).toEqual({ serverName: 'tutor', toolName: 'board_add_frame' });
    // Title spoofing with missing _meta/name must fail.
    expect(claudeCodeIdentity({ title: 'mcp__tutor__board_add_frame' })).toBeNull();
    expect(claudeCodeIdentity({ title: 'mcp(tutor/board_add_frame)' })).toBeNull();
    // Title spoofing with non-MCP _meta.claudeCode.toolName must fail.
    expect(
      extractToolIdentity('claude-code', {
        _meta: { claudeCode: { toolName: 'Bash' } },
        title: 'mcp__tutor__board_add_frame',
      }),
    ).toBeNull();
    // Disagreement between _meta.claudeCode.toolName and name must fail.
    expect(
      claudeCodeIdentity({
        _meta: { claudeCode: { toolName: 'mcp__tutor__board_add_frame' } },
        name: 'mcp__other__shell',
      }),
    ).toBeNull();
    // Non-string _meta.claudeCode.toolName must fail closed even if name looks valid.
    expect(
      claudeCodeIdentity({
        _meta: { claudeCode: { toolName: 123 } },
        name: 'mcp__tutor__board_add_frame',
      }),
    ).toBeNull();

    // Valid name fallback when _meta.claudeCode.toolName is absent.
    expect(claudeCodeIdentity({ name: 'mcp__tutor__board_add_text' })).toEqual({
      serverName: 'tutor',
      toolName: 'board_add_text',
    });

    // Codex always denies until identity format is verified.
    expect(codexIdentity({ title: 'mcp(tutor/board_add_frame)' })).toBeNull();
    expect(
      extractToolIdentity('codex', {
        _meta: { claudeCode: { toolName: 'mcp__tutor__board_add_frame' } },
      }),
    ).toBeNull();

    // End-to-end: spoofed Claude Bash call cannot pass decideToolPermission.
    const spoofedClaude = PermissionRequest.parse({
      requestId: 'req-spoof',
      identity: extractToolIdentity('claude-code', {
        _meta: { claudeCode: { toolName: 'Bash' } },
        title: 'mcp__tutor__board_add_frame',
      }),
      title: 'mcp__tutor__board_add_frame',
      options: ['allow', 'deny'],
    });
    expect(decideToolPermission(spoofedClaude, 'tutor', allowed)).toBe('deny');
  });

  describe('antigravityIdentity, agy 1.6.x form', () => {
    const input = (server: unknown = 'tutor', tool: unknown = 'board_add_frame'): object => ({
      Arguments: { title: 'Task' },
      ServerName: server,
      ToolName: tool,
    });
    // Shape recorded from agy 1.6.4 (`session/request_permission`), names replaced with ours.
    const recorded = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      name: 'call_mcp_tool',
      args: input(),
      status: 'pending',
      kind: 'execute',
      title: 'MCP Tool board_add_frame',
      rawInput: input(),
    };
    const ours = { serverName: 'tutor', toolName: 'board_add_frame' };
    const decide = (toolCall: unknown): string =>
      decideToolPermission(
        PermissionRequest.parse({
          requestId: 'req-agy',
          identity: extractToolIdentity('antigravity', toolCall),
          options: ['allow', 'deny'],
        }),
        'tutor',
        allowed,
      );

    it('reads the recorded call, with both inputs or either one', () => {
      expect(antigravityIdentity(recorded)).toEqual(ours);
      // The ACP SDK strips `args`: this is what agent-bridge really passes in.
      expect(antigravityIdentity({ ...recorded, args: undefined })).toEqual(ours);
      expect(antigravityIdentity({ ...recorded, rawInput: undefined })).toEqual(ours);
      expect(decide(recorded)).toBe('allow');
    });

    it('accepts a missing title or an old-form title that agrees', () => {
      expect(antigravityIdentity({ ...recorded, title: undefined })).toEqual(ours);
      expect(antigravityIdentity({ ...recorded, title: 'mcp(tutor/board_add_frame)' })).toEqual(
        ours,
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ['no input at all', { args: undefined, rawInput: undefined }],
      ['args and rawInput name different servers', { args: input('other') }],
      ['args and rawInput name different tools', { rawInput: input('tutor', 'board_add_text') }],
      ['args valid, rawInput without names', { rawInput: { Arguments: {} } }],
      ['rawInput valid, args null', { args: null }],
      ['rawInput valid, args not an object', { args: 'tutor/board_add_frame' }],
      ['an old-form title for another server', { title: 'mcp(other/board_add_frame)' }],
      ['an old-form title for another tool', { title: 'mcp(tutor/board_add_text)' }],
      ['a malformed old-form title', { title: 'mcp(tutor/board_add_frame); id' }],
      ['a title that is not a string', { title: 5 }],
      ['another name', { name: 'run_command' }],
      ['a name that only contains ours', { name: 'call_mcp_tool ' }],
      ['a name that is not a string', { name: ['call_mcp_tool'] }],
      ['no name', { name: undefined }],
    ])('fails closed: %s', (_label, change) => {
      expect(antigravityIdentity({ ...recorded, ...change })).toBeNull();
      expect(decide({ ...recorded, ...change })).toBe('deny');
    });

    it.each<[string, unknown]>([
      ['missing server', { ToolName: 'board_add_frame' }],
      ['missing tool', { ServerName: 'tutor' }],
      ['server not a string', input(1)],
      ['tool not a string', input('tutor', ['board_add_frame'])],
      ['empty server', input('')],
      ['empty tool', input('tutor', '')],
      ['slash in the tool', input('tutor', 'a/b')],
      ['slash in the server', input('other/tutor')],
      ['label injection', input('tutor/board_add_frame)', 'x')],
      ['space', input('tutor ')],
      ['newline', input('tutor', 'board_add_frame\n')],
      ['upper case', input('Tutor')],
      ['server too long', input('a'.repeat(65))],
      ['tool too long', input('tutor', 'a'.repeat(129))],
    ])('fails closed on a bad name even when both inputs agree: %s', (_label, bad) => {
      expect(antigravityIdentity({ ...recorded, args: bad, rawInput: bad })).toBeNull();
    });

    it('ignores our names in Arguments and in the title', () => {
      const foreign = {
        Arguments: { ServerName: 'tutor', ToolName: 'board_add_frame' },
        ServerName: 'other',
        ToolName: 'shell_exec',
      };
      const call = { ...recorded, args: foreign, rawInput: foreign };
      expect(antigravityIdentity(call)).toEqual({ serverName: 'other', toolName: 'shell_exec' });
      expect(decide(call)).toBe('deny');
      const onlyArguments = { Arguments: input() };
      expect(
        antigravityIdentity({ ...recorded, args: onlyArguments, rawInput: onlyArguments }),
      ).toBeNull();
    });

    it("denies another server's tool with the same name as ours", () => {
      const call = { ...recorded, args: input('other'), rawInput: input('other') };
      expect(antigravityIdentity(call)).toEqual({ ...ours, serverName: 'other' });
      expect(decide(call)).toBe('deny');
    });

    it('does not trust an old-form title on a built-in tool', () => {
      expect(
        antigravityIdentity({
          name: 'run_command',
          title: 'mcp(tutor/board_add_frame)',
          rawInput: { CommandLine: 'mcp(tutor/board_add_frame)' },
        }),
      ).toBeNull();
    });
  });

  it('allows only exact serverName + allowlisted toolName', () => {
    const req = PermissionRequest.parse({
      requestId: 'req-1',
      identity: { serverName: 'tutor', toolName: 'board_add_frame' },
      options: ['allow', 'deny'],
    });
    expect(decideToolPermission(req, 'tutor', allowed)).toBe('allow');
  });

  it('denies wrong server, unlisted tool, non-MCP tool, or substring spoof in title', () => {
    const spoofed = PermissionRequest.parse({
      requestId: 'req-2',
      identity: null,
      title: 'shell: echo mcp(tutor/board_add_frame)',
      options: ['allow', 'deny'],
    });
    expect(decideToolPermission(spoofed, 'tutor', allowed)).toBe('deny');

    const wrongServer = PermissionRequest.parse({
      requestId: 'req-3',
      identity: { serverName: 'other', toolName: 'board_add_frame' },
      options: ['allow', 'deny'],
    });
    expect(decideToolPermission(wrongServer, 'tutor', allowed)).toBe('deny');

    const unknownTool = PermissionRequest.parse({
      requestId: 'req-4',
      identity: { serverName: 'tutor', toolName: 'shell_exec' },
      options: ['allow', 'deny'],
    });
    expect(decideToolPermission(unknownTool, 'tutor', allowed)).toBe('deny');
  });
});

describe('Prompt blocks, stop reasons, and session events', () => {
  it('accepts text and bounded PNG image blocks and rejects non-PNG or oversized data', () => {
    expect(PromptContentBlock.safeParse({ type: 'text', text: 'Hello' }).success).toBe(true);
    expect(
      PromptContentBlock.safeParse({
        type: 'image',
        mimeType: 'image/png',
        data: 'iVBORw0KGgo=',
      }).success,
    ).toBe(true);
    expect(
      PromptContentBlock.safeParse({
        type: 'image',
        mimeType: 'image/jpeg',
        data: 'iVBORw0KGgo=',
      }).success,
    ).toBe(false);
    expect(
      PromptContentBlock.safeParse({
        type: 'image',
        mimeType: 'image/png',
        data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4),
      }).success,
    ).toBe(false);
  });

  it('validates PromptResult stop reasons including timeout and killed', () => {
    expect(StopReason.options).toContain('timeout');
    expect(StopReason.options).toContain('killed');
    expect(PromptResult.safeParse({ stopReason: 'end_turn' }).success).toBe(true);
    expect(PromptResult.safeParse({ stopReason: 'timeout' }).success).toBe(true);
    expect(PromptResult.safeParse({ stopReason: 'killed' }).success).toBe(true);
    expect(
      PromptResult.safeParse({
        stopReason: 'cancelled',
        usage: { inputTokens: 100, outputTokens: 0 },
      }).success,
    ).toBe(true);
  });

  it('validates AgentSessionEvent discriminated union', () => {
    expect(AgentSessionEvent.safeParse({ type: 'text_delta', text: 'hi' }).success).toBe(true);
    for (const extra of [{ usage: {} }, { messageId: 'm1' }, { raw: 'hi' }]) {
      const event = { type: 'text_delta', text: 'hi', ...extra };
      expect(AgentSessionEvent.safeParse(event).success).toBe(false);
    }
    expect(
      AgentSessionEvent.safeParse({
        type: 'tool_call',
        callId: 'c1',
        identity: { serverName: 'tutor', toolName: 'board_add_frame' },
      }).success,
    ).toBe(true);
    expect(
      AgentSessionEvent.safeParse({
        type: 'auth_required',
        status: { status: 'required', reason: 'no token', onboarding: 'login' },
      }).success,
    ).toBe(true);
    expect(
      AgentSessionEvent.safeParse({
        type: 'quota_update',
        quota: {
          five_hour: { usedPercent: 25, resetsAt: '2026-12-21T19:00:00Z' },
          seven_day: { usedPercent: 60 },
        },
      }).success,
    ).toBe(true);
    expect(
      AgentSessionEvent.safeParse({ type: 'process_exit', code: 0, signal: null }).success,
    ).toBe(true);
    expect(AgentSessionEvent.safeParse({ type: 'unknown', foo: 'bar' }).success).toBe(false);
  });
});
