// AgentProvider / AgentSession contract grounded in SPIKE-02 findings (docs/adr/0002-acp.md).
//
// Key constraints:
// - Process commands are structured `{ command, args, env? }`, never a single shell string
//   (env-prefix strings break on Windows).
// - No hardcoded paths, URLs, or personal profiles: callers supply the isolated profile dir
//   (e.g. via `antigravityCommand({ profileDir })`) from user config.
// - Permission decisions match structured tool identity (`serverName` + `toolName`), never a
//   substring of the full tool call string; options are only `allow | deny` (no "always").
// - MCP stdio transport is guaranteed by ACP; HTTP is optional and restricted to loopback URLs.
// - Turn lifecycle: turnMs timeout -> `session/cancel` -> cancelGraceMs -> `kill()`.
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Maximum base64 length for PNG image payloads (~6 MiB raw PNG binary). */
export const MAX_IMAGE_BASE64_CHARS = 8 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Provider identifiers, path validation, and structured command config
// ---------------------------------------------------------------------------

/** Supported ACP agent providers (`codex` deferred until adapter verification). */
export const PROVIDER_IDS = ['antigravity', 'claude-code', 'codex'] as const;
export const ProviderId = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof ProviderId>;

export const EnvVarName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'expected a valid environment variable name');

const COMMAND_WHITESPACE_RE = /\s/;
const ENV_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Single executable name or path without whitespace or inline `KEY=value` env prefix. */
export const CommandBinary = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (cmd) => !COMMAND_WHITESPACE_RE.test(cmd),
    'command must be a single executable name or path without whitespace',
  )
  .refine(
    (cmd) => !ENV_PREFIX_RE.test(cmd),
    'command must not start with an inline env assignment (use env instead)',
  )
  .describe('Executable name or path (never a shell command string or env prefix).');

const WINDOWS_ABSOLUTE_PATH_RE = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH_RE = /^\\\\[^\\/]+[\\/][^\\/]+/;

/** Returns true for absolute POSIX (`/…`), Windows drive (`C:\…`), or UNC (`\\host\share…`) paths. */
export function isAbsolutePath(value: string): boolean {
  if (value.length === 0 || value.includes('\0')) return false;
  return (
    value.startsWith('/') || WINDOWS_ABSOLUTE_PATH_RE.test(value) || WINDOWS_UNC_PATH_RE.test(value)
  );
}

/** Absolute filesystem path valid on POSIX or Windows (no NUL bytes, no relative/tilde paths). */
export const AbsolutePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(isAbsolutePath, 'expected an absolute POSIX (/...) or Windows (C:\\...) path')
  .describe('Absolute directory path supplied by app config (never hardcoded).');
export type AbsolutePath = z.infer<typeof AbsolutePath>;

/** Cross-platform executable specification. Rejects single shell strings. */
export const ProviderCommandConfig = z
  .strictObject({
    command: CommandBinary,
    args: z
      .array(z.string())
      .max(100)
      .describe('Argument vector passed directly to spawn without a shell.'),
    env: z
      .record(EnvVarName, z.string())
      .optional()
      .describe('Extra environment variables merged when spawning the provider CLI.'),
  })
  .describe('Structured command configuration for spawning a provider CLI.');
export type ProviderCommandConfig = z.infer<typeof ProviderCommandConfig>;

// ---------------------------------------------------------------------------
// Provider command presets (typed data/config only — no runtime code)
// ---------------------------------------------------------------------------

export const AGY_APP_DATA_DIR = 'antigravity-cli';
export const AGY_FILE_TOKEN_STORAGE_ENV = {
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true',
} as const;

export const AntigravityCommandOptions = z.strictObject({
  command: CommandBinary.default('agy'),
  profileDir: AbsolutePath,
  login: z.boolean().default(false),
});
export type AntigravityCommandOptions = z.input<typeof AntigravityCommandOptions>;

/**
 * Builds the isolated `agy acp` command preset measured in SPIKE-02 (docs/adr/0002-acp.md).
 * `profileDir` must be an absolute POSIX or Windows path coming from app config; it is never
 * defaulted or hardcoded to a user's home directory.
 */
export function antigravityCommand(options: AntigravityCommandOptions): ProviderCommandConfig {
  const { command, profileDir, login } = AntigravityCommandOptions.parse(options);
  return ProviderCommandConfig.parse({
    command,
    args: [
      'acp',
      ...(login ? ['--login'] : []),
      '--gemini-dir',
      profileDir,
      '--app-data-dir',
      AGY_APP_DATA_DIR,
    ],
    env: { ...AGY_FILE_TOKEN_STORAGE_ENV },
  });
}

export const CLAUDE_CODE_ADAPTER_PACKAGE = '@agentclientprotocol/claude-agent-acp';

/**
 * Client-side session requirements for the Claude Code ACP adapter (data only).
 * ADR 0002 records `@agentclientprotocol/claude-agent-acp` as the adapter (replaces deprecated
 * `@zed-industries/claude-code-acp`); SPIKE-03 verifies runtime flags and isolation options.
 */
export const CLAUDE_CODE_SESSION_REQUIREMENTS = {
  adapterPackage: CLAUDE_CODE_ADAPTER_PACKAGE,
  requiredMode: 'default',
  isolationMetaRequired: true,
  note: 'Client must call session/set_mode with "default" and pass isolation _meta options before starting a turn.',
} as const;

export const ClaudeCodeCommandOptions = z.strictObject({
  command: CommandBinary.default('claude-agent-acp'),
});
export type ClaudeCodeCommandOptions = z.input<typeof ClaudeCodeCommandOptions>;

/**
 * Builds the Claude Code ACP adapter command preset (`@agentclientprotocol/claude-agent-acp`).
 * See `CLAUDE_CODE_SESSION_REQUIREMENTS`: callers must call `session/set_mode("default")` and pass
 * isolation `_meta` options when opening a session.
 */
export function claudeCodeCommand(options: ClaudeCodeCommandOptions = {}): ProviderCommandConfig {
  const { command } = ClaudeCodeCommandOptions.parse(options);
  return ProviderCommandConfig.parse({
    command,
    args: [],
  });
}

/** Reasoning/thought effort option passed to `session/set_config_option`. */
export const ThoughtLevel = z.enum(['low', 'medium', 'high', 'xhigh']);
export type ThoughtLevel = z.infer<typeof ThoughtLevel>;

/** Session lifecycle timeouts derived from ADR 0002 measurements. */
export const SessionTimeouts = z
  .strictObject({
    initializeMs: z.int().min(1_000).max(300_000).default(30_000),
    sessionNewMs: z.int().min(1_000).max(300_000).default(90_000),
    turnMs: z.int().min(5_000).max(900_000).default(180_000),
    cancelGraceMs: z.int().min(500).max(60_000).default(10_000),
  })
  .describe(
    'Timeouts controlling spawn and cancellation: turnMs -> cancel() -> cancelGraceMs -> kill().',
  );
export type SessionTimeouts = z.infer<typeof SessionTimeouts>;

/** Default timeouts derived directly from `SessionTimeouts` schema defaults. */
export const DEFAULT_SESSION_TIMEOUTS: SessionTimeouts = SessionTimeouts.parse({});

/** MCP transport between the agent CLI and our MCP server (`stdio` is guaranteed by ACP). */
export const McpTransport = z.enum(['stdio', 'http']);
export type McpTransport = z.infer<typeof McpTransport>;

const LOOPBACK_HTTP_URL_RE =
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?(?:[/?#]|$)/i;

/** HTTP/HTTPS URL strictly restricted to loopback hosts (`127.0.0.1`, `::1`, or `localhost`). */
export const LoopbackHttpUrl = z
  .url()
  .max(2048)
  .refine((value) => {
    const match = LOOPBACK_HTTP_URL_RE.exec(value);
    if (!match) return false;
    if (match[1] !== undefined && Number(match[1]) > 65_535) return false;
    return true;
  }, 'MCP HTTP URL must use http/https and a loopback host (127.0.0.1, ::1, or localhost)');

export const McpServerConfig = z.discriminatedUnion('transport', [
  z.strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'expected a lowercase MCP server slug'),
    transport: z.literal('stdio'),
    command: ProviderCommandConfig,
  }),
  z.strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'expected a lowercase MCP server slug'),
    transport: z.literal('http'),
    url: LoopbackHttpUrl,
    headers: z.record(z.string().min(1), z.string()).optional(),
  }),
]);
export type McpServerConfig = z.infer<typeof McpServerConfig>;

/** Per-provider runtime configuration supplied by app config (config.ts). */
export const ProviderConfig = z
  .strictObject({
    id: ProviderId,
    command: ProviderCommandConfig,
    thoughtLevel: ThoughtLevel.default('low'),
    timeouts: SessionTimeouts.default(DEFAULT_SESSION_TIMEOUTS),
    mcpTransport: McpTransport.default('stdio'),
  })
  .describe('Configuration for a single ACP agent provider.');
export type ProviderConfig = z.infer<typeof ProviderConfig>;

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const McpCapabilities = z.strictObject({
  stdio: z.literal(true).describe('Guaranteed by ACP for every supported provider.'),
  http: z.boolean().describe('Optional transport; do not rely on undeclared HTTP support.'),
});
export type McpCapabilities = z.infer<typeof McpCapabilities>;

export const ProviderCapabilities = z.strictObject({
  imagePrompts: z.boolean(),
  embeddedContext: z.boolean().optional(),
  mcp: McpCapabilities,
  usageReporting: z.boolean(),
  quotaStatus: z.boolean().describe('Not available for agy acp (capability absent).'),
  thoughtLevel: z.boolean(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

// ---------------------------------------------------------------------------
// Authentication status and ACP -32000 mapping
// ---------------------------------------------------------------------------

/**
 * Structured onboarding reason so the UI localizes user-facing instructions (no prose in contract).
 * - `login`: standard interactive login required (mapped from ACP `-32000 Authentication required`).
 * - `workspace_gcp_disabled`: detected from the interactive login failure when a Workspace
 *   organization disables Google Cloud Platform for users; cannot be inferred from `-32000` alone.
 * - `other`: any other provider-specific auth/availability issue.
 */
export const AuthOnboarding = z.enum(['login', 'workspace_gcp_disabled', 'other']);
export type AuthOnboarding = z.infer<typeof AuthOnboarding>;

const AuthRequiredStatus = z.strictObject({
  status: z.literal('required'),
  reason: z.string().trim().min(1).max(1000),
  onboarding: AuthOnboarding,
  loginCommand: ProviderCommandConfig.optional(),
});

export const AuthStatus = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    tier: z.string().trim().min(1).max(200).optional(),
  }),
  AuthRequiredStatus,
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.string().trim().min(1).max(1000),
    onboarding: AuthOnboarding,
    loginCommand: ProviderCommandConfig.optional(),
  }),
]);
export type AuthStatus = z.infer<typeof AuthStatus>;

/** JSON-RPC error code returned by `agy acp` when the isolated profile has no token. */
export const ACP_AUTH_REQUIRED_CODE = -32000;

export const AcpRpcError = z.object({
  code: z.int(),
  message: z.string(),
});
export type AcpRpcError = z.infer<typeof AcpRpcError>;

/**
 * Maps an ACP JSON-RPC error (specifically `-32000 Authentication required`) to `AuthStatus`
 * with `onboarding: 'login'` and an optional structured `loginCommand` for the UI to display.
 * Workspace-with-GCP-disabled is detected from the login failure itself and mapped to
 * `onboarding: 'workspace_gcp_disabled'`, not from `-32000`.
 * Returns `null` for unrelated errors.
 */
export function mapAcpAuthError(
  error: unknown,
  options?: { loginCommand?: ProviderCommandConfig },
): AuthStatus | null {
  const parsed = AcpRpcError.safeParse(error);
  if (!parsed.success) return null;
  if (parsed.data.code === ACP_AUTH_REQUIRED_CODE && /auth/i.test(parsed.data.message)) {
    const base = {
      status: 'required' as const,
      reason: parsed.data.message,
      onboarding: 'login' as const,
    };
    return options?.loginCommand ? { ...base, loginCommand: options.loginCommand } : base;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Usage and context reporting (all fields optional on TurnUsage)
// ---------------------------------------------------------------------------

/** Per-turn token usage reported in `PromptResponse.usage` (all optional). */
export const TurnUsage = z.strictObject({
  inputTokens: z.int().min(0).optional(),
  outputTokens: z.int().min(0).optional(),
  thoughtTokens: z.int().min(0).optional(),
  cachedReadTokens: z.int().min(0).optional(),
  cachedWriteTokens: z.int().min(0).optional(),
  totalTokens: z.int().min(0).optional(),
});
export type TurnUsage = z.infer<typeof TurnUsage>;

/** Context window occupancy reported via `usage_update` notifications. */
export const ContextUsage = z.strictObject({
  used: z.int().min(0),
  size: z.int().min(1),
});
export type ContextUsage = z.infer<typeof ContextUsage>;

// ---------------------------------------------------------------------------
// Permission policy (identity-only, allow | deny — no "always")
// ---------------------------------------------------------------------------

/** Permission decisions supported by the tutor host. `always` is intentionally excluded. */
export const PermissionDecision = z.enum(['allow', 'deny']);
export type PermissionDecision = z.infer<typeof PermissionDecision>;

/** Structured MCP tool identity: exact server name and exact tool name. */
export const ToolIdentity = z.strictObject({
  serverName: z.string().min(1).max(128),
  toolName: z.string().min(1).max(128),
});
export type ToolIdentity = z.infer<typeof ToolIdentity>;

export const PermissionRequest = z.strictObject({
  requestId: z.string().min(1).max(128),
  /** Structured MCP identity; `null` for non-MCP tools (always denied). */
  identity: ToolIdentity.nullable(),
  /** Display-only title from the agent. Never used for authorization decisions. */
  title: z.string().max(500).optional(),
  options: z.array(PermissionDecision).min(1).max(2),
});
export type PermissionRequest = z.infer<typeof PermissionRequest>;

const MCP_PERMISSION_LABEL_RE = /^mcp\(([a-z0-9][a-z0-9_-]*)\/([a-z0-9][a-z0-9_-]*)\)$/;

/**
 * Parses an exact ACP permission label of the form `mcp(<server>/<tool>)` (ADR 0002).
 * Returns `null` for anything else — never performs substring matching.
 */
export function parseMcpPermissionIdentity(label: string): ToolIdentity | null {
  const match = MCP_PERMISSION_LABEL_RE.exec(label);
  const serverName = match?.[1];
  const toolName = match?.[2];
  if (!serverName || !toolName) return null;
  return { serverName, toolName };
}

/**
 * Decides a permission request strictly by tool identity (`serverName` + `toolName`).
 * Ignores `title` and never matches substrings of the tool call string.
 */
export function decideToolPermission(
  request: PermissionRequest,
  expectedServerName: string,
  allowedTools: ReadonlySet<string>,
): PermissionDecision {
  if (!request.identity) return 'deny';
  if (request.identity.serverName !== expectedServerName) return 'deny';
  if (!allowedTools.has(request.identity.toolName)) return 'deny';
  if (!request.options.includes('allow')) return 'deny';
  return 'allow';
}

// ---------------------------------------------------------------------------
// Prompt / session / provider interfaces
// ---------------------------------------------------------------------------

export const PromptContentBlock = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({
    type: z.literal('image'),
    mimeType: z.literal('image/png'),
    data: z
      .base64()
      .min(1)
      .max(MAX_IMAGE_BASE64_CHARS)
      .describe('Base64-encoded PNG image (max 8 MiB of base64 text).'),
  }),
]);
export type PromptContentBlock = z.infer<typeof PromptContentBlock>;

export const StopReason = z.enum([
  'end_turn',
  'cancelled',
  'max_tokens',
  'limit_reached',
  'timeout',
  'killed',
  'error',
]);
export type StopReason = z.infer<typeof StopReason>;

export const PromptResult = z.strictObject({
  stopReason: StopReason,
  usage: TurnUsage.optional(),
  errorMessage: z.string().optional(),
});
export type PromptResult = z.infer<typeof PromptResult>;

export const AgentSessionEvent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text_delta'), text: z.string() }),
  z.strictObject({ type: z.literal('thought_delta'), text: z.string() }),
  z.strictObject({
    type: z.literal('tool_call'),
    callId: z.string().min(1).max(128),
    identity: ToolIdentity.nullable(),
    title: z.string().max(500).optional(),
  }),
  z.strictObject({
    type: z.literal('tool_call_update'),
    callId: z.string().min(1).max(128),
    status: z.enum(['pending', 'in_progress', 'completed', 'failed']),
    detail: z.string().max(2000).optional(),
  }),
  z.strictObject({ type: z.literal('usage_update'), context: ContextUsage }),
  z.strictObject({ type: z.literal('session_info'), title: z.string().max(500).optional() }),
  z.strictObject({ type: z.literal('auth_required'), status: AuthRequiredStatus }),
  z.strictObject({
    type: z.literal('process_exit'),
    code: z.int().nullable(),
    signal: z.string().nullable(),
  }),
]);
export type AgentSessionEvent = z.infer<typeof AgentSessionEvent>;

export type PermissionHandler = (request: PermissionRequest) => Promise<PermissionDecision>;

export type SessionEventListener = (event: AgentSessionEvent) => void;

export interface SpawnSessionOptions {
  readonly mcpServers: readonly McpServerConfig[];
  readonly thoughtLevel?: ThoughtLevel;
  readonly onPermissionRequest: PermissionHandler;
}

/**
 * Live ACP session with an agent CLI.
 * Lifecycle on turn timeout: call `cancel()` (sends `session/cancel`); if the turn does not
 * finish within `timeouts.cancelGraceMs`, call `kill()` to terminate the child process.
 */
export interface AgentSession {
  readonly sessionId: string;
  readonly providerId: ProviderId;
  readonly capabilities: ProviderCapabilities;
  prompt(blocks: readonly PromptContentBlock[]): Promise<PromptResult>;
  /** Cooperatively cancel the current turn via `session/cancel`. */
  cancel(): Promise<void>;
  /** Forcefully terminate the underlying agent process after grace timeout or shutdown. */
  kill(): Promise<void>;
  /** Subscribe to streamed session events; returns an unsubscribe callback. */
  onEvent(listener: SessionEventListener): () => void;
}

/** Factory/adapter interface implemented by each provider in `packages/agent-bridge`. */
export interface AgentProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  /** Detect CLI availability and authentication status without triggering a model turn. */
  getAuthStatus(): Promise<AuthStatus>;
  /** Spawn the CLI, perform `initialize` and `session/new` with our MCP server(s). */
  spawn(options: SpawnSessionOptions): Promise<AgentSession>;
  /** Optional usage snapshot outside turn responses (not supported by every provider). */
  getUsage?(): Promise<TurnUsage | null>;
}
