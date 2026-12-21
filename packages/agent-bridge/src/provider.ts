// `AgentProvider` over ACP: spawn the CLI, `initialize`, `session/new` with our MCP server(s),
// force the permission-asking mode, set reasoning effort, hand back an `AcpAgentSession`.
import {
  AbsolutePath,
  mapAcpAuthError,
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
import { AgentBridgeError, rpcErrorInfo } from './errors.js';
import { mapSessionUpdate, SessionEventHub } from './events.js';
import { decidePermission } from './permission.js';
import { spawnAgentProcess, type AgentProcess } from './process.js';
import { PROVIDER_PROFILES, type ProviderProfile } from './profiles.js';
import { AcpAgentSession } from './session.js';
import { delay, TimeoutError, withTimeout } from './timing.js';

/** Retry policy for the transient `-32603 org_config_required_unavailable` of Claude Code. */
export interface SessionNewRetry {
  readonly attempts: number;
  /** Pause before the 2nd attempt; doubles for each next one. */
  readonly initialDelayMs: number;
}

export interface AcpProviderOptions {
  /** Provider config from app config (validated here). */
  readonly config: z.input<typeof ProviderConfig>;
  /** Absolute working directory for the agent session (an empty dir from app config). */
  readonly cwd: string;
  /** Behaviour profile; defaults to the built-in one for `config.id`. */
  readonly profile?: ProviderProfile;
  /**
   * Parent environment to filter through the allowlist (see `env.ts`). Defaults to
   * `process.env`. Proxy/CA variables (HTTPS_PROXY, SSL_CERT_FILE, NODE_EXTRA_CA_CERTS) are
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
const DEFAULT_RETRY: SessionNewRetry = { attempts: 5, initialDelayMs: 1500 };
const ORG_CONFIG_UNAVAILABLE = 'org_config_required_unavailable';
const REQUIRED_MODE_FALLBACK_MS = 10_000;

function isOrgConfigUnavailable(error: unknown): boolean {
  const info = rpcErrorInfo(error);
  if (!info || info.code !== -32603) return false;
  const data = info.data as { startupFailureReason?: unknown } | null | undefined;
  return data?.startupFailureReason === ORG_CONFIG_UNAVAILABLE;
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
  profile: ProviderProfile,
  init: acp.InitializeResponse,
): ProviderCapabilities {
  const caps = init.agentCapabilities;
  const prompt = caps?.promptCapabilities;
  return {
    ...profile.capabilities,
    imagePrompts: prompt?.image === true,
    ...(prompt?.embeddedContext === undefined ? {} : { embeddedContext: prompt.embeddedContext }),
    mcp: { stdio: true, http: caps?.mcpCapabilities?.http === true },
  };
}

export class AcpAgentProvider implements AgentProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;

  readonly #config: ProviderConfig;
  readonly #cwd: string;
  readonly #profile: ProviderProfile;
  readonly #parentEnv: Readonly<Record<string, string | undefined>>;
  readonly #killGraceMs: number;
  readonly #retry: SessionNewRetry;
  readonly #loginCommand: ProviderCommandConfig | undefined;
  readonly #clientInfo: { readonly name: string; readonly version: string };
  readonly #diagnostic: (message: string) => void;

  constructor(options: AcpProviderOptions) {
    this.#config = ProviderConfig.parse(options.config);
    this.#cwd = AbsolutePath.parse(options.cwd);
    this.#profile = options.profile ?? PROVIDER_PROFILES[this.#config.id];
    if (this.#profile.id !== this.#config.id) {
      throw new TypeError(`profile ${this.#profile.id} does not match provider ${this.#config.id}`);
    }
    this.id = this.#config.id;
    this.capabilities = this.#profile.capabilities;
    this.#parentEnv = options.parentEnv ?? process.env;
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.#retry = options.sessionNewRetry ?? DEFAULT_RETRY;
    this.#loginCommand = options.loginCommand;
    this.#clientInfo = options.clientInfo ?? { name: 'tutor', version: '0.0.0' };
    this.#diagnostic = options.onDiagnostic ?? (() => {});
  }

  /**
   * Starts a throwaway session (`initialize` + `session/new`, no prompt, no model turn) and
   * reports whether the CLI is installed and logged in.
   */
  async getAuthStatus(): Promise<AuthStatus> {
    try {
      const session = await this.spawn({ mcpServers: [], onPermissionRequest: () => deny() });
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
    const timeouts = this.#config.timeouts;
    const profile = this.#profile;
    const proc = spawnAgentProcess({
      command: this.#config.command,
      cwd: this.#cwd,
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
        for (const event of mapSessionUpdate(update, profile.extractIdentity)) hub.emit(event);
      })
      .onRequest(acp.methods.client.session.requestPermission, async ({ params, requestId }) => {
        const outcome = await decidePermission(params, {
          extractIdentity: profile.extractIdentity,
          handler: options.onPermissionRequest,
          mcpServerNames: bound.sessionId === params.sessionId ? serverNames : new Set(),
          requestId: String(requestId),
        });
        return outcome.response;
      })
      // `auth/status_update` (Claude: plan, org, e-mail) and `quota/status_update` are not
      // logged or forwarded here; usage indicators come in AGENT-08.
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
    const capabilities = capabilitiesFrom(profile, init);
    if (mcpServers.some((s) => s.transport === 'http') && !capabilities.mcp.http) {
      return fail(
        new AgentBridgeError('policy_unsupported', 'agent does not declare HTTP MCP transport'),
      );
    }

    // --- session/new (retry on Claude's transient org-config error) ----------------------
    let created: acp.NewSessionResponse;
    try {
      created = await this.#newSessionWithRetry(() =>
        withTimeout(
          connection.agent.request(acp.methods.agent.session.new, {
            cwd: this.#cwd,
            mcpServers: mcpServers.map(toAcpMcpServer),
            ...(profile.sessionMeta ? { _meta: { ...profile.sessionMeta } } : {}),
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
    const requiredMode = profile.requiredMode;
    if (requiredMode) {
      const modes = created.modes;
      if (!modes) {
        if (profile.requireModeReport) {
          return fail(
            new AgentBridgeError('policy_unsupported', 'agent did not report its session modes'),
          );
        }
      } else if (modes.currentModeId !== requiredMode) {
        if (!modes.availableModes.some((m) => m.id === requiredMode)) {
          return fail(
            new AgentBridgeError('policy_unsupported', `agent has no "${requiredMode}" mode`),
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
              cause: error,
            }),
          );
        }
      }
    }

    // --- reasoning effort (non-fatal) --------------------------------------------------
    const effortId = profile.effortConfigId;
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

  async #newSessionWithRetry<T>(create: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await create();
      } catch (error) {
        if (!isOrgConfigUnavailable(error) || attempt >= this.#retry.attempts) throw error;
        await delay(this.#retry.initialDelayMs * 2 ** (attempt - 1));
      }
    }
  }

  #startError(error: unknown, proc: AgentProcess, step: string): AgentBridgeError {
    const spawnError = proc.spawnError();
    if (spawnError) {
      const code = (spawnError as NodeJS.ErrnoException).code;
      return new AgentBridgeError(
        'spawn_failed',
        code === 'ENOENT'
          ? `agent CLI not found: ${this.#config.command.command}`
          : `agent CLI could not start (${code ?? spawnError.message})`,
        { cause: spawnError },
      );
    }
    if (error instanceof TimeoutError) {
      return new AgentBridgeError('timeout', error.message, { cause: error });
    }
    const info = rpcErrorInfo(error);
    if (info) {
      const auth = mapAcpAuthError(
        info,
        this.#loginCommand ? { loginCommand: this.#loginCommand } : undefined,
      );
      if (auth) {
        return new AgentBridgeError('auth_required', `${step}: ${info.message}`, {
          auth,
          cause: error,
        });
      }
      return new AgentBridgeError('protocol', `${step} failed: ${info.code} ${info.message}`, {
        cause: error,
      });
    }
    if (proc.hasExited()) {
      return new AgentBridgeError('protocol', `agent process exited during ${step}`, {
        cause: error,
      });
    }
    return new AgentBridgeError('protocol', `${step} failed`, { cause: error });
  }
}

function deny(): Promise<'deny'> {
  return Promise.resolve('deny');
}
