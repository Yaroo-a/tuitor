// `AgentProvider` over ACP: check the CLI is installed, spawn it, `initialize`, `session/new`
// with our MCP server(s), force the permission-asking mode, set reasoning effort, hand back an
// `AcpAgentSession`.
import {
  AbsolutePath,
  classifyAcpError,
  CLAUDE_ORG_CONFIG_RETRY,
  McpServerConfig,
  ProviderConfig,
  type AgentProvider,
  type AuthStatus,
  type ProviderCapabilities,
  type ProviderCommandConfig,
  type ProviderId,
  type SpawnSessionOptions,
} from '@tutor/contracts';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { z } from 'zod';
import { detectCli, type CliDetection } from './detect.js';
import { agentEnv } from './env.js';
import { AgentBridgeError } from './errors.js';
import { mapQuotaStatus, mapSessionUpdate, SessionEventHub } from './events.js';
import { decidePermission } from './permission.js';
import { spawnAgentProcess, type AgentProcess } from './process.js';
import { assertSupportedProvider, resolveSessionPolicy, type SessionPolicy } from './profiles.js';
import { AcpAgentSession } from './session.js';
import { delay, TimeoutError, withTimeout } from './timing.js';

/**
 * Retry of the transient `-32603 org_config_required_unavailable` (Claude Team accounts).
 * `attempts` is capped by `CLAUDE_ORG_CONFIG_RETRY.attempts` (hard limit from the contract).
 */
export interface SessionNewRetry {
  readonly attempts?: number;
  /** Fixed pause between attempts. Default `CLAUDE_ORG_CONFIG_RETRY.delayMs`. */
  readonly delayMs?: number;
}

export interface AcpProviderOptions {
  /** Provider config from app config (validated here). */
  readonly config: z.input<typeof ProviderConfig>;
  /**
   * Default absolute working directory for agent sessions (an empty dir from app config).
   * `SpawnSessionOptions.cwd` overrides it per session.
   */
  readonly cwd: string;
  /**
   * Parent environment to filter through the contract allowlist (`buildAgentEnv`). Defaults
   * to `process.env`. Proxy/CA variables (HTTPS_PROXY, SSL_CERT_FILE, NODE_EXTRA_CA_CERTS) are
   * not inherited: put them into `config.command.env`.
   */
  readonly parentEnv?: Readonly<Record<string, string | undefined>>;
  /** SIGTERM -> SIGKILL grace when killing the agent. Default 3000 ms. */
  readonly killGraceMs?: number;
  readonly sessionNewRetry?: SessionNewRetry;
  /** Shown by the UI when the agent needs a login (e.g. `antigravityCommand({login: true})`). */
  readonly loginCommand?: ProviderCommandConfig;
  readonly clientInfo?: { readonly name: string; readonly version: string };
  /** Non-fatal problems (effort not set, mode re-assert failed). Never contains secrets. */
  readonly onDiagnostic?: (message: string) => void;
}

const DEFAULT_KILL_GRACE_MS = 3000;
const REQUIRED_MODE_FALLBACK_MS = 10_000;

function parseConfig(config: z.input<typeof ProviderConfig>): ProviderConfig {
  const parsed = ProviderConfig.safeParse(config);
  if (!parsed.success) {
    const where = parsed.error.issues
      .map((i) => (i.path.length > 0 ? i.path.join('.') : '(root)'))
      .join(', ');
    throw new AgentBridgeError('config_invalid', `invalid provider config: ${where}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

function toAcpMcpServer(server: McpServerConfig): acp.McpServer {
  if (server.transport === 'stdio') {
    return {
      name: server.name,
      command: server.command.command,
      args: [...server.command.args],
      env: Object.entries(server.command.env ?? {}).map(([name, value]) => ({ name, value })),
    };
  }
  return {
    type: 'http',
    name: server.name,
    url: server.url,
    headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })),
  };
}

function capabilitiesFrom(
  policy: SessionPolicy,
  init: acp.InitializeResponse,
): ProviderCapabilities {
  const caps = init.agentCapabilities;
  const prompt = caps?.promptCapabilities;
  return {
    ...policy.capabilities,
    imagePrompts: prompt?.image === true,
    ...(prompt?.embeddedContext === undefined ? {} : { embeddedContext: prompt.embeddedContext }),
    mcp: { stdio: true, http: caps?.mcpCapabilities?.http === true },
  };
}

export class AcpAgentProvider implements AgentProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;

  readonly #config: ProviderConfig;
  readonly #cwd: AbsolutePath;
  readonly #parentEnv: Readonly<Record<string, string | undefined>>;
  readonly #killGraceMs: number;
  readonly #retry: { readonly attempts: number; readonly delayMs: number };
  readonly #loginCommand: ProviderCommandConfig | undefined;
  readonly #clientInfo: { readonly name: string; readonly version: string };
  readonly #diagnostic: (message: string) => void;

  constructor(options: AcpProviderOptions) {
    this.#config = parseConfig(options.config);
    assertSupportedProvider(this.#config.id);
    const cwd = AbsolutePath.safeParse(options.cwd);
    if (!cwd.success) {
      throw new AgentBridgeError('config_invalid', 'session cwd must be an absolute path', {
        providerId: this.#config.id,
      });
    }
    this.#cwd = cwd.data;
    // Validates the config's session overrides against the provider defaults (fail early).
    const policy = resolveSessionPolicy(this.#config.id, this.#config);
    this.id = this.#config.id;
    this.capabilities = policy.capabilities;
    this.#parentEnv = options.parentEnv ?? process.env;
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const cap = CLAUDE_ORG_CONFIG_RETRY.attempts;
    this.#retry = {
      attempts: Math.max(1, Math.min(cap, Math.floor(options.sessionNewRetry?.attempts ?? cap))),
      delayMs: Math.max(0, options.sessionNewRetry?.delayMs ?? CLAUDE_ORG_CONFIG_RETRY.delayMs),
    };
    this.#loginCommand = options.loginCommand;
    this.#clientInfo = options.clientInfo ?? { name: 'tutor', version: '0.0.0' };
    this.#diagnostic = options.onDiagnostic ?? (() => {});
  }

  /**
   * Checks that the CLI (and Claude's adapter entry when run via `node`) is installed, without
   * spawning it. Looks the command up only in absolute directories of the `PATH` the agent will
   * get, never through a shell. On Windows, `.cmd`/`.bat` shims are rejected (`unsupported_shim`):
   * config must point to a real `.exe` binary or `node <adapterEntry>`.
   */
  detectCli(): Promise<CliDetection> {
    return detectCli(this.id, this.#config.command, {
      env: agentEnv(this.#parentEnv, this.#config.command.env),
    });
  }

  /**
   * Reports whether the CLI is installed and logged in without a model turn: CLI lookup, then
   * a throwaway session (`initialize` + `session/new`, no prompt) in the configured `cwd`.
   */
  async getAuthStatus(): Promise<AuthStatus> {
    const cli = await this.detectCli();
    if (cli.status !== 'found') {
      return { status: 'unavailable', reason: cli.message, onboarding: 'other' };
    }
    try {
      const session = await this.spawn({
        cwd: this.#cwd,
        mcpServers: [],
        onPermissionRequest: () => deny(),
      });
      await session.kill();
      return { status: 'ok' };
    } catch (error) {
      if (error instanceof AgentBridgeError) {
        if (error.auth) return error.auth;
        return { status: 'unavailable', reason: error.message, onboarding: 'other' };
      }
      throw error;
    }
  }

  async spawn(options: SpawnSessionOptions): Promise<AcpAgentSession> {
    const mcpServers = z.array(McpServerConfig).parse(options.mcpServers);
    const serverNames = new Set(mcpServers.map((s) => s.name));
    if (serverNames.size !== mcpServers.length) {
      throw new TypeError('MCP server names must be unique within a session');
    }
    const cwd = options.cwd === undefined ? this.#cwd : AbsolutePath.parse(options.cwd);
    // Missing fields fall back to PROVIDER_SESSION_DEFAULTS; weaker overrides are rejected.
    const policy = resolveSessionPolicy(this.id, this.#config, options);
    const timeouts = this.#config.timeouts;

    const cli = await this.detectCli();
    if (cli.status === 'unsupported_shim') {
      throw new AgentBridgeError('cli_unsupported_shim', cli.message, { providerId: this.id });
    }
    if (cli.status === 'invalid') {
      throw new AgentBridgeError('config_invalid', cli.message, { providerId: this.id });
    }
    if (cli.status === 'missing') {
      throw new AgentBridgeError(
        cli.what === 'adapter' ? 'config_invalid' : 'cli_missing',
        cli.message,
        { providerId: this.id },
      );
    }
    // Spawn the resolved absolute path so libuv never searches `cwd` before `PATH` on Windows.
    const proc = spawnAgentProcess({
      command: { ...this.#config.command, command: cli.path },
      cwd,
      parentEnv: this.#parentEnv,
    });

    const hub = new SessionEventHub();
    // Set once `session/new` answers; updates and permission requests before that are ignored.
    const bound: { sessionId?: string } = {};
    let modeGuard: ((modeId: string) => void) | undefined;

    const app = acp
      .client({ name: this.#clientInfo.name })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        if (bound.sessionId === undefined || params.sessionId !== bound.sessionId) return;
        const update = params.update;
        if (update.sessionUpdate === 'current_mode_update') {
          modeGuard?.(update.currentModeId);
          return;
        }
        for (const event of mapSessionUpdate(update, policy.extractIdentity)) hub.emit(event);
      })
      .onRequest(acp.methods.client.session.requestPermission, async ({ params, requestId }) => {
        const outcome = await decidePermission(params, {
          extractIdentity: policy.extractIdentity,
          handler: options.onPermissionRequest,
          mcpServerNames: bound.sessionId === params.sessionId ? serverNames : new Set(),
          requestId: String(requestId),
        });
        return outcome.response;
      })
      // Claude pushes plan quota (5-hour / weekly meters) unasked, once per connection.
      .onNotification(acp.methods.client.quota.statusUpdate, ({ params }) => {
        if (!policy.capabilities.quotaStatus) return;
        const quota = mapQuotaStatus(params);
        if (quota) hub.emit({ type: 'quota_update', quota });
      })
      // `auth/status_update` (Claude: plan, org, e-mail) is never logged or forwarded.
      .onNotification('*', () => {});
    const connection = app.connect(acp.ndJsonStream(proc.stdin, proc.stdout));

    const fail = async (error: AgentBridgeError): Promise<never> => {
      await proc.terminate(this.#killGraceMs);
      connection.close();
      throw error;
    };

    // --- initialize --------------------------------------------------------------------
    let init: acp.InitializeResponse;
    try {
      init = await withTimeout(
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { ...this.#clientInfo },
        }),
        timeouts.initializeMs,
        'initialize',
      );
    } catch (error) {
      // A failed spawn (ENOENT) is reported by an `error` event right after the stream closes.
      if (!(error instanceof TimeoutError)) await Promise.race([proc.exited, delay(100)]);
      return fail(this.#startError(error, proc, 'initialize'));
    }
    const capabilities = capabilitiesFrom(policy, init);
    if (mcpServers.some((s) => s.transport === 'http') && !capabilities.mcp.http) {
      return fail(
        new AgentBridgeError('policy_unsupported', 'agent does not declare HTTP MCP transport', {
          providerId: this.id,
        }),
      );
    }

    // --- session/new (retry on Claude's transient org-config error) ----------------------
    let created: acp.NewSessionResponse;
    try {
      created = await this.#newSessionWithRetry(() =>
        withTimeout(
          connection.agent.request(acp.methods.agent.session.new, {
            cwd,
            mcpServers: mcpServers.map(toAcpMcpServer),
            ...(policy.sessionMeta ? { _meta: structuredClone(policy.sessionMeta) } : {}),
          }),
          timeouts.sessionNewMs,
          'session/new',
        ),
      );
    } catch (error) {
      return fail(this.#startError(error, proc, 'session/new'));
    }
    bound.sessionId = created.sessionId;
    const id = created.sessionId;

    // --- permission mode ---------------------------------------------------------------
    const requiredMode = policy.requiredMode;
    if (requiredMode) {
      const modes = created.modes;
      if (!modes) {
        if (policy.requireModeReport) {
          return fail(
            new AgentBridgeError('policy_unsupported', 'agent did not report its session modes', {
              providerId: this.id,
            }),
          );
        }
      } else if (modes.currentModeId !== requiredMode) {
        if (!modes.availableModes.some((m) => m.id === requiredMode)) {
          return fail(
            new AgentBridgeError('policy_unsupported', `agent has no "${requiredMode}" mode`, {
              providerId: this.id,
            }),
          );
        }
        try {
          await withTimeout(
            connection.agent.request(acp.methods.agent.session.setMode, {
              sessionId: id,
              modeId: requiredMode,
            }),
            Math.min(timeouts.sessionNewMs, REQUIRED_MODE_FALLBACK_MS),
            'session/set_mode',
          );
        } catch (error) {
          return fail(
            new AgentBridgeError('policy_unsupported', `could not switch to "${requiredMode}"`, {
              providerId: this.id,
              cause: error,
            }),
          );
        }
      }
    }

    // --- reasoning effort (non-fatal) --------------------------------------------------
    const effortId = policy.effortConfigId;
    const thoughtLevel = options.thoughtLevel ?? this.#config.thoughtLevel;
    if (effortId && created.configOptions?.some((o) => o.id === effortId)) {
      try {
        await withTimeout(
          connection.agent.request(acp.methods.agent.session.setConfigOption, {
            sessionId: id,
            configId: effortId,
            value: thoughtLevel,
          }),
          Math.min(timeouts.sessionNewMs, REQUIRED_MODE_FALLBACK_MS),
          'session/set_config_option',
        );
      } catch {
        this.#diagnostic(`could not set ${effortId}=${thoughtLevel}; agent default kept`);
      }
    }

    const session = new AcpAgentSession({
      sessionId: id,
      providerId: this.id,
      capabilities,
      connection,
      process: proc,
      hub,
      timeouts,
      killGraceMs: this.#killGraceMs,
      ...(this.#loginCommand ? { loginCommand: this.#loginCommand } : {}),
    });

    // The agent may leave the required mode later (e.g. after a plan). Switch back, or kill.
    if (requiredMode) {
      modeGuard = (modeId) => {
        if (modeId === requiredMode) return;
        void connection.agent
          .request(acp.methods.agent.session.setMode, { sessionId: id, modeId: requiredMode })
          .catch(() => {
            this.#diagnostic(`agent left "${requiredMode}" mode; session killed`);
            void session.kill();
          });
      };
    }
    return session;
  }

  /** Retries only the transient org-config error, never more than the contract's hard cap. */
  async #newSessionWithRetry<T>(create: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await create();
      } catch (error) {
        const transient = classifyAcpError(error)?.kind === 'transient';
        if (!transient || attempt >= this.#retry.attempts) throw error;
        await delay(this.#retry.delayMs);
      }
    }
  }

  #startError(error: unknown, proc: AgentProcess, step: string): AgentBridgeError {
    const providerId = this.id;
    const spawnError = proc.spawnError();
    if (spawnError) {
      const code = (spawnError as NodeJS.ErrnoException).code;
      // The pre-flight lookup found it, but it vanished or is not runnable after all.
      return code === 'ENOENT'
        ? new AgentBridgeError(
            'cli_missing',
            `agent CLI not found: "${this.#config.command.command}". Install it or fix the provider command in settings.`,
            { providerId, cause: spawnError },
          )
        : new AgentBridgeError(
            'spawn_failed',
            `agent CLI could not start (${code ?? spawnError.message})`,
            { providerId, cause: spawnError },
          );
    }
    if (error instanceof TimeoutError) {
      return new AgentBridgeError('timeout', error.message, { providerId, cause: error });
    }
    const classified = classifyAcpError(
      error,
      this.#loginCommand ? { loginCommand: this.#loginCommand } : undefined,
    );
    if (classified?.kind === 'auth_required') {
      return new AgentBridgeError('auth_required', `${step}: ${classified.auth.reason}`, {
        auth: classified.auth,
        providerId,
        cause: error,
      });
    }
    if (classified?.kind === 'transient') {
      return new AgentBridgeError(
        'protocol',
        `${step} failed after ${this.#retry.attempts} attempts: ${classified.reason}`,
        { providerId, cause: error },
      );
    }
    if (classified) {
      return new AgentBridgeError(
        'protocol',
        `${step} failed: ${classified.code} ${classified.message}`,
        { providerId, cause: error },
      );
    }
    if (proc.hasExited()) {
      return new AgentBridgeError('protocol', `agent process exited during ${step}`, {
        providerId,
        cause: error,
      });
    }
    return new AgentBridgeError('protocol', `${step} failed`, { providerId, cause: error });
  }
}

function deny(): Promise<'deny'> {
  return Promise.resolve('deny');
}
