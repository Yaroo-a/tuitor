// AgentProvider / AgentSession contract aligned with SPIKE-02/03 findings (docs/adr/0002-acp.md,
// docs/adr/0009-provider-contract-v2.md).
//
// Key constraints:
// - Process commands are structured `{ command, args, env? }`, never a single shell string
//   (env-prefix strings break on Windows). Spaces are permitted only inside absolute paths
//   (e.g. `C:\Program Files\nodejs\node.exe`), never with a shell.
// - No hardcoded paths, URLs, or personal profiles: callers supply the isolated profile dir
//   (e.g. via `antigravityCommand({ profileDir })`) and adapter entry (`claudeCodeCommand`) from
//   app config.
// - Spawned agents receive only the allowlisted parent env variables plus provider `env`.
// - Tool identity extraction is per provider (`antigravity`: title; `claude-code`:
//   `_meta.claudeCode.toolName` / `name`, never title; `codex`: deny-all until verified).
// - Permission decisions match structured tool identity (`serverName` + `toolName`), never a
//   substring of the full tool call string; options are only `allow | deny` (no "always").
// - Sessions enforce `requiredMode: 'default'` (fail closed if unavailable) and typed isolation
//   `sessionMeta` (Claude Code `_meta.claudeCode.options`).
// - MCP stdio transport is guaranteed by ACP; HTTP is optional and restricted to loopback URLs.
// - Turn lifecycle: turnMs timeout -> `session/cancel` -> cancelGraceMs -> `kill()`.
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Limits and small internal helpers
// ---------------------------------------------------------------------------

/** Maximum base64 length for PNG image payloads (~6 MiB raw PNG binary). */
export const MAX_IMAGE_BASE64_CHARS = 8 * 1024 * 1024;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Provider identifiers, path validation, and structured command config
// ---------------------------------------------------------------------------

/** Supported ACP agent providers (`codex` smoke-only until adapter login verification). */
export const PROVIDER_IDS = ['antigravity', 'claude-code', 'codex'] as const;
export const ProviderId = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof ProviderId>;

export const EnvVarName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'expected a valid environment variable name');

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
  .describe('Absolute directory or file path supplied by app config (never hardcoded).');
export type AbsolutePath = z.infer<typeof AbsolutePath>;

// Shell metacharacters, expansion/glob chars, quotes, and control chars are forbidden
// (`command` never runs in a shell). Parentheses `(` `)` and `~` remain allowed for Windows
// `Program Files (x86)` and 8.3 paths.
const COMMAND_SHELL_META_RE = /[;&|`$<>{}"'%*?!]/;
const COMMAND_NON_SPACE_WS_RE = /[^\S ]/;
const BARE_COMMAND_NAME_RE = /^[A-Za-z0-9._+-]+$/;
const ENV_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function hasParentTraversalSegment(value: string): boolean {
  return value.split(/[\\/]/).includes('..');
}

/**
 * Single executable name or absolute path (no `..` traversal, no relative paths). Spaces are
 * permitted only inside absolute paths (e.g. `C:\Program Files\nodejs\node.exe`), never in bare
 * names or shell strings. Shell metacharacters, `%`, `*`, `?`, `!`, leading `-`, quotes, control
 * characters, and inline `KEY=value` env prefixes are always rejected.
 */
export const CommandBinary = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (cmd) =>
      cmd.trim() === cmd &&
      !cmd.startsWith('-') &&
      !hasControlChar(cmd) &&
      !COMMAND_SHELL_META_RE.test(cmd),
    'command must not start with "-", or contain shell metacharacters, %, *, ?, !, quotes, control characters, or surrounding whitespace',
  )
  .refine(
    (cmd) => !hasParentTraversalSegment(cmd),
    'command must not contain parent directory traversal ("..") segments',
  )
  .refine(
    (cmd) => !ENV_PREFIX_RE.test(cmd),
    'command must not start with an inline env assignment (use env instead)',
  )
  .refine(
    (cmd) =>
      (isAbsolutePath(cmd) && !COMMAND_NON_SPACE_WS_RE.test(cmd)) || BARE_COMMAND_NAME_RE.test(cmd),
    'command must be an absolute path (POSIX, Windows drive, or UNC) or a bare executable name without path separators or spaces',
  )
  .describe(
    'Absolute executable path (no "..") or bare program name (never a shell command string, relative path, or env prefix).',
  );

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

// ---------------------------------------------------------------------------
// Agent environment allowlist (ADR 0002, review of SPIKE-02)
// ---------------------------------------------------------------------------

/**
 * Exact parent environment variable names forwarded to every spawned agent CLI (ADR 0002).
 * Deliberately excludes parent agent/session vars (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_*`, tokens)
 * and proxy/TLS trust vars (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`,
 * `NODE_EXTRA_CA_CERTS`); set those explicitly in `ProviderCommandConfig.env` when required.
 *
 * Matching is case-sensitive; the bridge must normalise variable names on Windows.
 * `DBUS_SESSION_BUS_ADDRESS` is omitted and denied by `AGENT_ENV_DENY_RE` (`SESSION`).
 */
export const AGENT_ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'LC_NUMERIC',
  'LC_TIME',
  'TERM',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'ComSpec',
  'PATHEXT',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
] as const;

/**
 * @deprecated Prefix matching was removed because `LC_*` and `XDG_*` allowed names such as
 * `XDG_FOO_TOKEN` and `LC_ALL_KEY`. Use the explicit `AGENT_ENV_ALLOWLIST` instead.
 * Retained as an empty tuple only for backwards compatibility with existing imports.
 */
export const AGENT_ENV_ALLOWLIST_PREFIXES = [] as const;

const AGENT_ENV_ALLOWLIST_SET: ReadonlySet<string> = new Set(AGENT_ENV_ALLOWLIST);
const AGENT_ENV_DENY_RE = /(TOKEN|KEY|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|SESSION)/i;

/**
 * Returns true if a parent environment variable name may be forwarded to the agent process.
 * Matching against `AGENT_ENV_ALLOWLIST` is case-sensitive; the bridge must normalise names on
 * Windows. Names matching sensitive patterns (`TOKEN`, `KEY`, `SECRET`, `PASSWORD`, `PASSWD`,
 * `AUTH`, `CREDENTIAL`, `COOKIE`, `SESSION`) are always denied, even if listed.
 */
export function isAllowedAgentEnvName(name: string): boolean {
  if (AGENT_ENV_DENY_RE.test(name)) return false;
  return AGENT_ENV_ALLOWLIST_SET.has(name);
}

/**
 * Builds the spawned agent environment from the allowlisted subset of `parent` plus explicit
 * provider `env` variables. Allowlist matching is case-sensitive (the bridge must normalise
 * names on Windows). Provider-supplied `env` from config is passed through as is and takes
 * precedence over inherited variables.
 */
export function buildAgentEnv(
  parent: Readonly<Record<string, string | undefined>>,
  providerEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && isAllowedAgentEnvName(name)) env[name] = value;
  }
  return { ...env, ...providerEnv };
}

// ---------------------------------------------------------------------------
// Session mode and typed isolation metadata (SPIKE-03, moved from agent-bridge TODOs)
// ---------------------------------------------------------------------------

/**
 * ACP session mode enforced by the permission policy (`default`: agent asks before every tool
 * call; fail closed if unavailable). `null` leaves modes alone (used only while a provider's
 * modes are unmapped, e.g. Codex running with `INITIAL_AGENT_MODE=read-only`).
 */
export const RequiredSessionMode = z
  .enum(['default'])
  .nullable()
  .describe(
    'ACP session mode required by permission policy (fail closed if unavailable); null skips mode enforcement.',
  );
export type RequiredSessionMode = z.infer<typeof RequiredSessionMode>;

/**
 * Claude Code adapter isolation options passed via `session/new._meta.claudeCode.options`
 * (ADR 0002, SPIKE-03). The adapter forwards these straight into Claude Agent SDK `query()`.
 */
export const ClaudeCodeSessionOptions = z
  .strictObject({
    settingSources: z
      .array(z.enum(['user', 'project', 'local']))
      .describe('Claude Code settings sources to load (`[]` disables settings/CLAUDE.md/plugins).'),
    strictMcpConfig: z
      .boolean()
      .describe('When true, only MCP servers explicitly passed in session/new are loaded.'),
    tools: z
      .array(z.string().min(1).max(128))
      .describe('Allowed built-in Claude Code tools (`[]` disables Bash, Read, Edit, etc.).'),
    skills: z
      .array(z.string().min(1).max(128))
      .describe('Allowed Claude Code skills (`[]` disables personal user skills).'),
    persistSession: z
      .boolean()
      .describe('When false, session transcripts are not written to ~/.claude/projects.'),
  })
  .describe('Claude Code isolation options forwarded via session/new._meta.claudeCode.options.');
export type ClaudeCodeSessionOptions = z.infer<typeof ClaudeCodeSessionOptions>;

export const ClaudeCodeSessionMeta = z.strictObject({
  claudeCode: z.strictObject({
    options: ClaudeCodeSessionOptions,
  }),
});
export type ClaudeCodeSessionMeta = z.infer<typeof ClaudeCodeSessionMeta>;

/** Typed `_meta` payload sent on `session/new` (currently Claude Code isolation options). */
export const SessionMeta = ClaudeCodeSessionMeta;
export type SessionMeta = z.infer<typeof SessionMeta>;

/**
 * Default Claude Code isolation metadata (ADR 0002): no user settings/CLAUDE.md/plugins,
 * only our MCP server(s), no built-in tools, no user skills, no transcript persistence.
 */
export const CLAUDE_CODE_ISOLATION_META: ClaudeCodeSessionMeta = ClaudeCodeSessionMeta.parse({
  claudeCode: {
    options: {
      settingSources: [],
      strictMcpConfig: true,
      tools: [],
      skills: [],
      persistSession: false,
    },
  },
});

export const CLAUDE_CODE_ADAPTER_PACKAGE = '@agentclientprotocol/claude-agent-acp';
export const CLAUDE_CODE_PROTOCOL_ENV = {
  CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
} as const;

/**
 * Hard retry cap recorded in SPIKE-03 for transient `-32603 org_config_required_unavailable`.
 * Callers must not exceed `attempts`.
 */
export const CLAUDE_ORG_CONFIG_RETRY = {
  attempts: 5,
  delayMs: 3_000,
} as const;

/**
 * Client-side session requirements for the Claude Code ACP adapter (data only, SPIKE-03).
 * Replaces the pre-SPIKE-03 placeholder: the adapter starts in `auto`, so clients must enforce
 * `default` (fail closed if modes are missing or `default` is unavailable), pass isolation `_meta`,
 * and retry transient `-32603 org_config_required_unavailable`.
 */
export const CLAUDE_CODE_SESSION_REQUIREMENTS = {
  adapterPackage: CLAUDE_CODE_ADAPTER_PACKAGE,
  protocolEnv: CLAUDE_CODE_PROTOCOL_ENV,
  requiredMode: 'default',
  requireModeReport: true,
  isolationMetaRequired: true,
  isolationMeta: CLAUDE_CODE_ISOLATION_META,
  effortConfigId: 'effort',
  transientRetry: CLAUDE_ORG_CONFIG_RETRY,
  note: 'Client must pass _meta.claudeCode.options isolation, call session/set_mode with "default" (fail closed if unavailable or unreported), and retry transient -32603 org_config_required_unavailable.',
} as const;

export const ClaudeCodeCommandOptions = z.strictObject({
  command: CommandBinary.default('node'),
  adapterEntry: AbsolutePath.describe(
    'Absolute path to @agentclientprotocol/claude-agent-acp dist/index.js from app config.',
  ),
  configDir: AbsolutePath.optional().describe(
    'Optional isolated CLAUDE_CONFIG_DIR path for a separate Claude account.',
  ),
  claudeExecutable: AbsolutePath.optional().describe(
    'Optional CLAUDE_CODE_EXECUTABLE override path.',
  ),
});
export type ClaudeCodeCommandOptions = z.input<typeof ClaudeCodeCommandOptions>;

/**
 * Builds the Claude Code ACP adapter command preset (`node <adapterEntry>`, env
 * `CLAUDE_AGENT_ACP_PROTOCOL=v1`) measured in SPIKE-03 (docs/adr/0002-acp.md).
 * `adapterEntry` must come from app config (never hardcoded). Callers must also apply
 * `CLAUDE_CODE_SESSION_REQUIREMENTS` (`requiredMode: 'default'`, `CLAUDE_CODE_ISOLATION_META`).
 */
export function claudeCodeCommand(options: ClaudeCodeCommandOptions): ProviderCommandConfig {
  const { command, adapterEntry, configDir, claudeExecutable } =
    ClaudeCodeCommandOptions.parse(options);
  const env: Record<string, string> = { ...CLAUDE_CODE_PROTOCOL_ENV };
  if (configDir !== undefined) env.CLAUDE_CONFIG_DIR = configDir;
  if (claudeExecutable !== undefined) env.CLAUDE_CODE_EXECUTABLE = claudeExecutable;
  return ProviderCommandConfig.parse({
    command,
    args: [adapterEntry],
    env,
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
    requiredMode: RequiredSessionMode.optional().describe(
      'ACP session mode enforced after session/new (`default` fails closed if unavailable; null leaves modes alone).',
    ),
    requireModeReport: z
      .boolean()
      .optional()
      .describe(
        'When true, session/new must report its modes or fail closed (Claude Code starts in auto).',
      ),
    sessionMeta: SessionMeta.optional().describe(
      'Typed `_meta` payload passed to `session/new` (e.g. Claude Code isolation options).',
    ),
  })
  .describe('Configuration for a single ACP agent provider.');
export type ProviderConfig = z.infer<typeof ProviderConfig>;

// ---------------------------------------------------------------------------
// Capabilities and per-provider defaults (ADR 0002, SPIKE-02/03)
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
  quotaStatus: z
    .boolean()
    .describe('True for Claude Code (quota/status_update); false for agy acp (capability absent).'),
  thoughtLevel: z.boolean(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

export interface ProviderSessionDefaults {
  readonly capabilities: ProviderCapabilities;
  readonly requiredMode: RequiredSessionMode;
  readonly requireModeReport: boolean;
  readonly sessionMeta?: SessionMeta;
  readonly effortConfigId?: string;
}

/** Built-in per-provider capabilities and session defaults measured in SPIKE-02/03. */
export const PROVIDER_SESSION_DEFAULTS: Readonly<Record<ProviderId, ProviderSessionDefaults>> = {
  antigravity: {
    capabilities: {
      imagePrompts: true,
      embeddedContext: true,
      mcp: { stdio: true, http: false },
      usageReporting: true,
      quotaStatus: false,
      thoughtLevel: true,
    },
    requiredMode: 'default',
    requireModeReport: false,
    effortConfigId: 'thought_level',
  },
  'claude-code': {
    capabilities: {
      imagePrompts: true,
      mcp: { stdio: true, http: true },
      usageReporting: true,
      quotaStatus: true,
      thoughtLevel: true,
    },
    requiredMode: 'default',
    requireModeReport: true,
    sessionMeta: CLAUDE_CODE_ISOLATION_META,
    effortConfigId: 'effort',
  },
  codex: {
    capabilities: {
      imagePrompts: true,
      mcp: { stdio: true, http: true },
      usageReporting: false,
      quotaStatus: false,
      thoughtLevel: false,
    },
    requiredMode: null,
    requireModeReport: false,
  },
};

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

/** JSON-RPC error code returned by `agy acp` / `codex-acp` when no valid token is available. */
export const ACP_AUTH_REQUIRED_CODE = -32000;

/** JSON-RPC internal error code used by Claude Code for transient startup failures. */
export const ACP_INTERNAL_ERROR_CODE = -32603;

/** `data.startupFailureReason` reported by Claude Team accounts while org config loads. */
export const ACP_ORG_CONFIG_UNAVAILABLE_REASON = 'org_config_required_unavailable';

export const AcpRpcError = z.object({
  code: z.int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type AcpRpcError = z.infer<typeof AcpRpcError>;

export const AcpErrorKind = z.enum(['auth_required', 'transient', 'unknown']);
export type AcpErrorKind = z.infer<typeof AcpErrorKind>;

export const ClassifiedAcpError = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('auth_required'),
    auth: AuthRequiredStatus,
  }),
  z.strictObject({
    kind: z.literal('transient'),
    retryable: z.literal(true),
    reason: z.literal(ACP_ORG_CONFIG_UNAVAILABLE_REASON),
    message: z.string(),
  }),
  z.strictObject({
    kind: z.literal('unknown'),
    code: z.int(),
    message: z.string(),
  }),
]);
export type ClassifiedAcpError = z.infer<typeof ClassifiedAcpError>;

/**
 * Returns true for Claude Code's transient `-32603` error with
 * `data.startupFailureReason === "org_config_required_unavailable"` (retryable, NOT auth).
 */
export function isTransientAcpError(error: unknown): boolean {
  const parsed = AcpRpcError.safeParse(error);
  if (!parsed.success || parsed.data.code !== ACP_INTERNAL_ERROR_CODE) return false;
  return asRecord(parsed.data.data)?.startupFailureReason === ACP_ORG_CONFIG_UNAVAILABLE_REASON;
}

/**
 * Maps an ACP JSON-RPC error (specifically `-32000 Authentication required`) to `AuthStatus`
 * with `onboarding: 'login'` and an optional structured `loginCommand` for the UI to display.
 * Workspace-with-GCP-disabled is detected from the login failure itself and mapped to
 * `onboarding: 'workspace_gcp_disabled'`, not from `-32000`.
 * Returns `null` for unrelated errors (including transient `-32603 org_config_required_unavailable`).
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

/**
 * Classifies an ACP JSON-RPC error into `transient` (retryable), `auth_required`, or `unknown`.
 * Checks transient `-32603 org_config_required_unavailable` first so it is never misclassified
 * as an authentication failure. Returns `null` if the input is not a JSON-RPC error shape.
 */
export function classifyAcpError(
  error: unknown,
  options?: { loginCommand?: ProviderCommandConfig },
): ClassifiedAcpError | null {
  const parsed = AcpRpcError.safeParse(error);
  if (!parsed.success) return null;
  if (isTransientAcpError(parsed.data)) {
    return {
      kind: 'transient',
      retryable: true,
      reason: ACP_ORG_CONFIG_UNAVAILABLE_REASON,
      message: parsed.data.message,
    };
  }
  const auth = mapAcpAuthError(parsed.data, options);
  if (auth?.status === 'required') {
    return { kind: 'auth_required', auth };
  }
  return {
    kind: 'unknown',
    code: parsed.data.code,
    message: parsed.data.message,
  };
}

// ---------------------------------------------------------------------------
// Usage, context, and subscription quota reporting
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

export const QuotaWindowStatus = z.enum(['ok', 'warning', 'exhausted', 'unavailable']);
export type QuotaWindowStatus = z.infer<typeof QuotaWindowStatus>;

/** Single subscription quota window (e.g. `five_hour` or `seven_day` from Claude Code). */
export const QuotaWindow = z
  .strictObject({
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.string().trim().min(1).max(100).optional(),
    status: QuotaWindowStatus.optional(),
  })
  .describe('Single rate-limit/quota window counter with usedPercent and optional resetsAt.');
export type QuotaWindow = z.infer<typeof QuotaWindow>;

/** Subscription quota snapshot reported via `quota/status_update` (Claude Code plan pool). */
export const QuotaStatus = z
  .strictObject({
    five_hour: QuotaWindow.optional(),
    seven_day: QuotaWindow.optional(),
    extraUsageEnabled: z.boolean().optional(),
  })
  .describe(
    'Subscription quota status reported via quota/status_update (five_hour and seven_day windows).',
  );
export type QuotaStatus = z.infer<typeof QuotaStatus>;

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

const MCP_PERMISSION_LABEL_RE = /^mcp\(([a-z0-9][a-z0-9_-]{0,63})\/([a-z0-9][a-z0-9_-]{0,127})\)$/;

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

// Claude Code separates server and tool with `__`, so neither part may contain `__`.
const CLAUDE_MCP_NAME_RE =
  /^mcp__([a-z0-9](?:[a-z0-9-]|_(?!_)){0,63})__([a-z0-9](?:[a-z0-9-]|_(?!_)){0,127})$/;

/**
 * Parses Claude Code's exact MCP tool name `mcp__<server>__<tool>` (SPIKE-03, ADR 0002).
 * Returns `null` for non-MCP names, trailing underscores on server slug, `__` inside either part
 * (ambiguous split), or substrings.
 */
export function parseClaudeMcpToolName(name: string): ToolIdentity | null {
  const match = CLAUDE_MCP_NAME_RE.exec(name);
  const serverName = match?.[1];
  const toolName = match?.[2];
  if (
    !serverName ||
    !toolName ||
    serverName.endsWith('_') ||
    serverName.includes('__') ||
    toolName.includes('__')
  ) {
    return null;
  }
  return { serverName, toolName };
}

/** Extracts structured MCP identity from a provider-specific ACP `ToolCall` / `ToolCallUpdate`. */
export type ToolIdentityExtractor = (toolCall: unknown) => ToolIdentity | null;

/** ACP `name` of every MCP call in `agy` 1.6.x; the real tool is named in the call input. */
const AGY_MCP_CALL_NAME = 'call_mcp_tool';

/** Identity from the `{ServerName, ToolName, Arguments}` input of `call_mcp_tool`. */
function agyCallIdentity(input: unknown): ToolIdentity | null {
  const record = asRecord(input);
  const server = record?.ServerName;
  const tool = record?.ToolName;
  if (typeof server !== 'string' || typeof tool !== 'string') return null;
  // Same name limits as the title form: neither part may contain `/`, `(`, `)` or spaces.
  return parseMcpPermissionIdentity(`mcp(${server}/${tool})`);
}

/**
 * `agy acp` (ADR 0002). Two wire forms, chosen by the ACP `name` field:
 * - 1.6.x: `name === "call_mcp_tool"`, identity from `ServerName` and `ToolName` of `rawInput`
 *   and `args`. Whichever of the two is present must be valid, and both must agree (the ACP SDK
 *   drops the non-standard `args`, so usually only `rawInput` gets here). `title` and `Arguments`
 *   never give an identity; a title in the old `mcp(...)` form that disagrees is a denial.
 * - older versions: no `name`, identity from exact `title === "mcp(<server>/<tool>)"`.
 * Any other `name` is a built-in tool, whatever its title says.
 */
export const antigravityIdentity: ToolIdentityExtractor = (toolCall) => {
  const tc = asRecord(toolCall);
  if (!tc) return null;
  const title = tc.title ?? undefined;
  if (title !== undefined && typeof title !== 'string') return null;
  const name = tc.name ?? undefined;
  if (name === undefined) return title === undefined ? null : parseMcpPermissionIdentity(title);
  if (name !== AGY_MCP_CALL_NAME) return null;

  const inputs = [tc.rawInput, tc.args].filter((input) => input !== undefined);
  const [identity, other] = inputs.map(agyCallIdentity);
  if (!identity || other === null) return null;
  if (other && (other.serverName !== identity.serverName || other.toolName !== identity.toolName)) {
    return null;
  }
  if (title?.startsWith('mcp(') && title !== `mcp(${identity.serverName}/${identity.toolName})`) {
    return null;
  }
  return identity;
};

/**
 * `claude-agent-acp`: identity from `_meta.claudeCode.toolName` (`mcp__<server>__<tool>`),
 * else the ACP `name` field; if both are present they must agree. `title` is display text and
 * is NEVER consulted (prevents title spoofing).
 */
export const claudeCodeIdentity: ToolIdentityExtractor = (toolCall) => {
  const tc = asRecord(toolCall);
  if (!tc) return null;
  const claudeMeta = asRecord(asRecord(tc._meta)?.claudeCode);
  const rawMetaName = claudeMeta?.toolName;
  if (rawMetaName !== undefined && typeof rawMetaName !== 'string') return null;
  const rawName = tc.name;
  if (rawName !== undefined && typeof rawName !== 'string') return null;
  if (rawMetaName !== undefined && rawName !== undefined && rawMetaName !== rawName) return null;
  const structured = rawMetaName ?? rawName;
  return structured === undefined ? null : parseClaudeMcpToolName(structured);
};

/** `codex-acp`: identity format not verified yet (no login in SPIKE-03); always denies. */
export const codexIdentity: ToolIdentityExtractor = () => null;

/** Per-provider tool identity extractors keyed by `ProviderId`. */
export const TOOL_IDENTITY_EXTRACTORS: Readonly<Record<ProviderId, ToolIdentityExtractor>> = {
  antigravity: antigravityIdentity,
  'claude-code': claudeCodeIdentity,
  codex: codexIdentity,
};

/** Extracts MCP tool identity using the extractor assigned to `providerId`. */
export function extractToolIdentity(
  providerId: ProviderId,
  toolCall: unknown,
): ToolIdentity | null {
  return TOOL_IDENTITY_EXTRACTORS[providerId](toolCall);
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
  z.strictObject({ type: z.literal('quota_update'), quota: QuotaStatus }),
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
  /**
   * Absolute working directory for the agent session (supplied from app config).
   * Optional for contract-first compatibility: providers default to a safe directory when absent;
   * `agent-bridge` will pass it explicitly in its follow-up (AGENT-02).
   */
  readonly cwd?: AbsolutePath;
  readonly mcpServers: readonly McpServerConfig[];
  readonly thoughtLevel?: ThoughtLevel;
  /** ACP session mode required by permission policy; fail closed if unavailable. */
  readonly requiredMode?: RequiredSessionMode;
  /** If true, `session/new` must report its modes or fail closed (Claude starts in `auto`). */
  readonly requireModeReport?: boolean;
  /** Typed `_meta` payload sent on `session/new` (e.g. Claude Code isolation options). */
  readonly sessionMeta?: SessionMeta;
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
