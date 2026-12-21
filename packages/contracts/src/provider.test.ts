import { describe, expect, it } from 'vitest';
import {
  ACP_AUTH_REQUIRED_CODE,
  AGY_APP_DATA_DIR,
  AGY_FILE_TOKEN_STORAGE_ENV,
  AgentSessionEvent,
  AuthStatus,
  CLAUDE_CODE_SESSION_REQUIREMENTS,
  ContextUsage,
  DEFAULT_SESSION_TIMEOUTS,
  MAX_IMAGE_BASE64_CHARS,
  McpServerConfig,
  PermissionDecision,
  PermissionRequest,
  PromptContentBlock,
  PromptResult,
  ProviderCapabilities,
  ProviderCommandConfig,
  ProviderConfig,
  SessionTimeouts,
  StopReason,
  TurnUsage,
  antigravityCommand,
  claudeCodeCommand,
  decideToolPermission,
  isAbsolutePath,
  mapAcpAuthError,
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

  it('builds Claude Code adapter preset and exposes session requirements data', () => {
    expect(claudeCodeCommand()).toEqual({ command: 'claude-agent-acp', args: [] });
    expect(claudeCodeCommand({ command: '/usr/local/bin/claude-agent-acp' })).toEqual({
      command: '/usr/local/bin/claude-agent-acp',
      args: [],
    });
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.requiredMode).toBe('default');
    expect(CLAUDE_CODE_SESSION_REQUIREMENTS.isolationMetaRequired).toBe(true);
  });

  it('rejects shell command strings, whitespace in command, and inline env prefixes', () => {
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
    expect(ProviderCommandConfig.safeParse({ command: 'FOO=1', args: [] }).success).toBe(false);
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
  it('derives DEFAULT_SESSION_TIMEOUTS from SessionTimeouts schema defaults', () => {
    expect(DEFAULT_SESSION_TIMEOUTS).toEqual(SessionTimeouts.parse({}));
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

  it('returns null for unrelated errors', () => {
    expect(mapAcpAuthError({ code: -32603, message: 'Internal error' })).toBeNull();
    expect(mapAcpAuthError({ code: -32000, message: 'Network timeout' })).toBeNull();
    expect(mapAcpAuthError('not an object')).toBeNull();
  });
});

describe('Usage and context', () => {
  it('treats all TurnUsage fields as optional and rejects negatives', () => {
    expect(TurnUsage.parse({})).toEqual({});
    expect(
      TurnUsage.parse({
        inputTokens: 1000,
        outputTokens: 120,
        thoughtTokens: 40,
        cachedReadTokens: 500,
        cachedWriteTokens: 0,
        totalTokens: 1660,
      }).totalTokens,
    ).toBe(1660);
    expect(TurnUsage.safeParse({ inputTokens: -1 }).success).toBe(false);
  });

  it('validates ContextUsage { used, size }', () => {
    expect(ContextUsage.parse({ used: 10_000, size: 1_048_576 })).toEqual({
      used: 10_000,
      size: 1_048_576,
    });
    expect(ContextUsage.safeParse({ used: 0, size: 0 }).success).toBe(false);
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
      AgentSessionEvent.safeParse({ type: 'process_exit', code: 0, signal: null }).success,
    ).toBe(true);
    expect(AgentSessionEvent.safeParse({ type: 'unknown', foo: 'bar' }).success).toBe(false);
  });
});
