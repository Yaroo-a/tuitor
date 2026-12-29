// Service host of the main process (SHELL-03, ADR 0012).
//
// Start order: config (loaded before `ready`, see index.ts) -> storage (DB in `userData`,
// migrations) -> board IPC server (local socket for the MCP process). The ACP session is NOT
// started here: it starts only on an explicit student action (`startSession`, called by the
// lesson flow), never in the background. The agent CLI then spawns our MCP server
// (`mcpLaunch` + board socket address/token in its env).
//
// Shutdown (window closed / app quit): cancel the turn -> kill the CLI process tree -> revoke the
// board channel (the MCP process exits when it closes) -> close the server -> close the DB.
// Every step is guarded: one failing step never skips the next.
//
// All model turns of a session (stage, chat, check) go through one FIFO queue (`SessionTurns`,
// SHELL-07). The queue is created with the session and closed when it stops or dies.
//
// A dying CLI is reported to the renderer as the contract's `agent:event` `process_exit` (the
// session emits it); the host drops the session and the app keeps running.
// No `electron` import: unit-tested with a fake provider.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentEventPayload,
  AgentProvider,
  AgentSession,
  AgentSessionEvent,
  AgentTurnPayload,
  AppConfig,
  McpServerConfig,
  PromptContentBlock,
  PromptResult,
} from '@tutor/contracts';
import { BOARD_IPC_ADDRESS_ENV, BOARD_IPC_TOKEN_ENV } from './board-ipc-protocol.js';
import { sendPush, type PushTarget } from './ipc.js';
import { errorSummary, errorText, type Logger } from './logger.js';
import { SessionTurns, type TurnHandle } from './session-turns.js';

/** Name of our MCP server in `session/new`; permission policy allows only its tools. */
export const TUTOR_MCP_SERVER_NAME = 'tutor';
/** Empty working directory of agent sessions, under `userData`. */
export const AGENT_CWD_DIR = 'agent-session';
/** How long `stopSession` waits for a cooperative cancel before killing the CLI tree. */
export const DEFAULT_CANCEL_WAIT_MS = 2000;

export interface StorageLike {
  close(): void;
}

export interface BoardChannel {
  listen(): Promise<string>;
  openSession(): string;
  revokeSession(): void;
  close(): Promise<void>;
}

/** How to run our MCP server process (`<electron> <out/main/mcp-server.js>` as Node). */
export interface McpLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface ServiceHostDeps {
  readonly userDataDir: string;
  readonly getConfig: () => AppConfig;
  readonly logger: Logger;
  readonly openStorage: () => StorageLike;
  readonly boardChannel: BoardChannel;
  readonly mcpLaunch: McpLaunch;
  readonly createProvider: (config: AppConfig, cwd: string) => AgentProvider;
  readonly createPermissionHandler: (
    serverName: string,
  ) => Parameters<AgentProvider['spawn']>[0]['onPermissionRequest'];
  readonly pushAgentEvent: (payload: AgentEventPayload) => void;
  readonly pushAgentTurn: (payload: AgentTurnPayload) => void;
  readonly cancelWaitMs?: number;
}

export type ServiceHostErrorCode =
  'not_started' | 'shutting_down' | 'start_cancelled' | 'session_failed' | 'no_session';

/** Safe-to-show error (no paths, no config values). */
export class ServiceHostError extends Error {
  constructor(
    readonly code: ServiceHostErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceHostError';
  }
}

export interface ServiceHostStatus {
  readonly started: boolean;
  readonly storage: 'open' | 'failed' | 'closed' | 'none';
  readonly boardChannel: boolean;
  readonly sessionId: string | null;
}

interface ActiveSession {
  readonly session: AgentSession;
  readonly turns: SessionTurns;
  unsubscribe: () => void;
}

/**
 * Second line of defence at the desktop push boundary (ADR 0014): keeps only `callId`, `identity`
 * and `status` on tool events. `title` and `detail` are optional in the contract and unused by the
 * UI, and agents can place raw tool arguments (e.g. `expectedAnswer`) in them.
 */
export function sanitizeAgentSessionEvent(event: AgentSessionEvent): AgentSessionEvent | null {
  switch (event.type) {
    case 'tool_call':
      return { type: 'tool_call', callId: event.callId, identity: event.identity };
    case 'tool_call_update':
      return { type: 'tool_call_update', callId: event.callId, status: event.status };
    case 'text_delta':
    case 'thought_delta':
    case 'usage_update':
    case 'quota_update':
    case 'session_info':
    case 'auth_required':
    case 'process_exit':
      return event;
    default:
      return unknownEvent(event);
  }
}

/** A new event type does not compile here until someone decides what the renderer may see. */
function unknownEvent(_event: never): null {
  return null;
}

/**
 * Strips optional tool payloads (`title`, `detail`) from an `agent:event` IPC payload; `null` for
 * an event type this boundary does not know.
 */
export function sanitizeAgentEventPayload(payload: AgentEventPayload): AgentEventPayload | null {
  const event = sanitizeAgentSessionEvent(payload.event);
  return event === null ? null : { sessionId: payload.sessionId, event };
}

/** Creates the main-process `agent:event` pusher used by `index.ts` (and boundary tests). */
export function createAgentEventPusher(
  getTarget: () => PushTarget | null,
): (payload: AgentEventPayload) => void {
  return (payload) => {
    const target = getTarget();
    const sanitized = sanitizeAgentEventPayload(payload);
    if (sanitized && target && !target.isDestroyed()) {
      sendPush(target, 'agent:event', sanitized);
    }
  };
}

/** Creates the main-process `agent:turn` pusher used by `index.ts` (and boundary tests). */
export function createAgentTurnPusher(
  getTarget: () => PushTarget | null,
): (payload: AgentTurnPayload) => void {
  return (payload) => {
    const target = getTarget();
    if (target && !target.isDestroyed()) sendPush(target, 'agent:turn', payload);
  };
}

const LOG = 'service-host';
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class ServiceHost {
  readonly #deps: ServiceHostDeps;
  #storage: StorageLike | null = null;
  #storageState: ServiceHostStatus['storage'] = 'none';
  #boardAddress: string | null = null;
  #started: Promise<void> | null = null;
  #startSettled = false;
  #shutdown: Promise<void> | null = null;
  #active: ActiveSession | null = null;
  #starting: Promise<string> | null = null;
  #stopping: Promise<void> | null = null;
  /** Grows with every stop request; a start requested before the latest stop must not spawn. */
  #stopRequests = 0;
  /** Last turn of a crashed session that is still finishing. */
  #draining: Promise<void> | null = null;

  constructor(deps: ServiceHostDeps) {
    this.#deps = deps;
  }

  status(): ServiceHostStatus {
    return {
      started: this.#started !== null && this.#shutdown === null,
      storage: this.#storageState,
      boardChannel: this.#boardAddress !== null,
      sessionId: this.activeSessionId(),
    };
  }

  activeSessionId(): string | null {
    return this.#active?.session.sessionId ?? null;
  }

  /** Storage, then the board channel. Storage failure is logged; the app keeps running. */
  start(): Promise<void> {
    this.#started ??= this.#start();
    return this.#started;
  }

  async #start(): Promise<void> {
    const { logger } = this.#deps;
    try {
      this.#storage = this.#deps.openStorage();
      this.#storageState = 'open';
    } catch (error) {
      this.#storageState = 'failed';
      logger.error(LOG, `storage failed to open: ${errorText(error)}`);
    }
    try {
      this.#boardAddress = await this.#deps.boardChannel.listen();
      logger.info(LOG, 'board channel listening');
    } catch (error) {
      logger.error(LOG, `board channel failed to listen: ${errorSummary(error)}`);
    }
    this.#startSettled = true;
  }

  /**
   * Starts (or returns) the one ACP session. Only on an explicit student action.
   * Serialized with any in-flight start or stop: callers wait for `#stopping` to finish before
   * starting a new session so the old stop cannot revoke the new session's board token.
   * A stop requested while the start still waits wins: the start rejects with `start_cancelled`
   * and no CLI is spawned.
   */
  startSession(): Promise<string> {
    return this.#requestStart(this.#stopRequests);
  }

  #requestStart(intent: number): Promise<string> {
    if (this.#shutdown) {
      return Promise.reject(new ServiceHostError('shutting_down', 'the app is shutting down'));
    }
    if (intent !== this.#stopRequests) return Promise.reject(startCancelled());
    if (this.#active && !this.#stopping) {
      return Promise.resolve(this.#active.session.sessionId);
    }
    if (this.#stopping) {
      return this.#stopping.catch(() => undefined).then(() => this.#requestStart(intent));
    }
    this.#starting ??= this.#startSession(intent).finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #startSession(intent: number): Promise<string> {
    const { logger } = this.#deps;
    if (this.#started === null) {
      throw new ServiceHostError('not_started', 'services are not started');
    }
    // Skip awaiting once start() has settled so a synchronous shutdown() races with an
    // in-flight spawn() rather than aborting before spawn() is called.
    if (!this.#startSettled) {
      await this.#started;
    }
    // Turn events of a crashed session end before the next session begins.
    if (this.#draining) await this.#draining;
    if (this.#shutdown) {
      throw new ServiceHostError('shutting_down', 'the app is shutting down');
    }
    if (intent !== this.#stopRequests) throw startCancelled();
    if (this.#boardAddress === null) {
      throw new ServiceHostError('session_failed', 'the board channel is not available');
    }
    const config = this.#deps.getConfig();
    const cwd = join(this.#deps.userDataDir, AGENT_CWD_DIR);
    mkdirSync(cwd, { recursive: true });

    const token = this.#deps.boardChannel.openSession();
    const launch = this.#deps.mcpLaunch;
    const mcpServer: McpServerConfig = {
      name: TUTOR_MCP_SERVER_NAME,
      transport: 'stdio',
      command: {
        command: launch.command,
        args: [...launch.args],
        env: {
          ...launch.env,
          [BOARD_IPC_ADDRESS_ENV]: this.#boardAddress,
          [BOARD_IPC_TOKEN_ENV]: token,
        },
      },
    };

    let session: AgentSession;
    try {
      const provider = this.#deps.createProvider(config, cwd);
      session = await provider.spawn({
        cwd,
        mcpServers: [mcpServer],
        onPermissionRequest: this.#deps.createPermissionHandler(TUTOR_MCP_SERVER_NAME),
      });
    } catch (error) {
      // Log before revokeSession so the logger still redacts the session token if present.
      logger.error(LOG, `agent session failed to start: ${errorText(error)}`);
      this.#deps.boardChannel.revokeSession();
      throw new ServiceHostError('session_failed', 'the agent session could not be started');
    }

    if (this.#shutdown) {
      // Quit raced with the start: do not leave the CLI behind.
      await this.#killQuietly(session);
      throw new ServiceHostError('shutting_down', 'the app is shutting down');
    }

    const sessionId = session.sessionId;
    // Register #active before subscribing so a synchronous `process_exit` replay during
    // `onEvent()` still drops the session, revokes its token and unsubscribes.
    const turns = new SessionTurns({ session, pushTurn: this.#deps.pushAgentTurn, logger });
    const active: ActiveSession = { session, turns, unsubscribe: () => undefined };
    this.#active = active;
    logger.info(LOG, `agent session ${sessionId} started (provider ${session.providerId})`);
    try {
      active.unsubscribe = session.onEvent((event) => {
        try {
          const payload = sanitizeAgentEventPayload({ sessionId, event });
          if (payload) this.#deps.pushAgentEvent(payload);
          else logger.warn(LOG, 'dropped an agent event of an unknown type');
        } catch (error) {
          logger.error(LOG, `agent event relay failed: ${errorSummary(error)}`);
        }
        if (event.type === 'process_exit') this.#onProcessExit(session, event.code, event.signal);
      });
    } catch (error) {
      if (this.#active === active) this.#active = null;
      turns.close();
      logger.error(LOG, `agent event subscription failed: ${errorSummary(error)}`);
      this.#deps.boardChannel.revokeSession();
      await this.#killQuietly(session);
      throw new ServiceHostError('session_failed', 'the agent session could not be started');
    }
    return sessionId;
  }

  #onProcessExit(session: AgentSession, code: number | null, signal: string | null): void {
    const active = this.#active;
    if (!active || active.session !== session) return;
    this.#active = null;
    active.turns.close();
    if (active.turns.current) {
      const draining = active.turns
        .finishCurrent({
          stopReason: 'error',
          errorMessage: 'agent process exited during the turn',
        })
        .finally(() => {
          if (this.#draining === draining) this.#draining = null;
        });
      this.#draining = draining;
    }
    this.#deps.boardChannel.revokeSession();
    // The session terminates the rest of the CLI tree itself after an exit.
    const level = this.#shutdown ? 'info' : 'warn';
    this.#deps.logger[level](
      LOG,
      `agent process of session ${session.sessionId} exited (code ${String(code)}, signal ${String(signal)})`,
    );
    // Keep listening until the end: the relay already delivered `process_exit`.
    queueMicrotask(() => active.unsubscribe());
  }

  #activeFor(sessionId: string): ActiveSession {
    const active = this.#active;
    if (!active || active.session.sessionId !== sessionId) {
      throw new ServiceHostError('no_session', 'no such agent session');
    }
    return active;
  }

  /**
   * Queues a chat or check turn. Rejects only if the agent did not receive it (`ServiceHostError`
   * or `TurnNotStartedError`); any later failure is a `PromptResult` with its `stopReason`.
   */
  async prompt(
    sessionId: string,
    blocks: readonly PromptContentBlock[],
    kind: 'chat' | 'check' = 'chat',
  ): Promise<PromptResult> {
    return this.queueTurn(sessionId, blocks, kind).result;
  }

  /**
   * `prompt` for a caller that must recognise its own turn or take it back while it waits. Throws
   * if the turn cannot be queued.
   */
  queueTurn(
    sessionId: string,
    blocks: readonly PromptContentBlock[],
    kind: 'chat' | 'check',
  ): TurnHandle {
    return this.#activeFor(sessionId).turns.enqueue({ kind, blocks });
  }

  /**
   * Session for `LessonRunner`: its `prompt` is a queued `stage` turn. `taskReady` is read when
   * the turn finishes and goes to the renderer in `agent:turn`.
   */
  stageSession(
    sessionId: string,
    options: { readonly taskReady?: () => boolean | undefined } = {},
  ): AgentSession {
    return this.#activeFor(sessionId).turns.stageSession(options);
  }

  /** The running turn of the active session, `null` when the agent is idle. */
  currentTurn(): SessionTurns['current'] {
    return this.#active?.turns.current ?? null;
  }

  /** Cancels the running turn of any kind; the queue goes on with the next one. */
  async cancel(sessionId: string): Promise<{ cancelled: boolean }> {
    await this.#activeFor(sessionId).turns.cancelCurrent();
    return { cancelled: true };
  }

  /**
   * Reject the waiting turns -> cancel -> kill the CLI tree -> finish the running turn -> revoke
   * the board channel. Safe to call any time; cancels a start that has not spawned the CLI yet.
   */
  stopSession(): Promise<void> {
    this.#stopRequests += 1;
    // Window close and quit may both ask: the second caller waits for the same stop.
    this.#stopping ??= this.#stopSession().finally(() => {
      this.#stopping = null;
    });
    return this.#stopping;
  }

  async #stopSession(): Promise<void> {
    if (this.#starting) await this.#starting.catch(() => undefined);
    const active = this.#active;
    if (!active) {
      await this.#draining;
      return;
    }
    this.#active = null;
    const { session, turns } = active;
    turns.close();
    const wait_ = this.#deps.cancelWaitMs ?? DEFAULT_CANCEL_WAIT_MS;
    try {
      await Promise.race([session.cancel(), wait(wait_)]);
    } catch (error) {
      this.#deps.logger.warn(LOG, `cancel before stop failed: ${errorSummary(error)}`);
    }
    await this.#killQuietly(session);
    await turns.finishCurrent({ stopReason: 'killed', errorMessage: 'agent killed' });
    active.unsubscribe();
    this.#deps.boardChannel.revokeSession();
    this.#deps.logger.info(LOG, `agent session ${session.sessionId} stopped`);
  }

  async #killQuietly(session: AgentSession): Promise<void> {
    try {
      await session.kill();
    } catch (error) {
      this.#deps.logger.error(LOG, `killing the agent failed: ${errorSummary(error)}`);
    }
  }

  /** Graceful shutdown; idempotent. Resolves when every child process is gone and the DB closed. */
  shutdown(): Promise<void> {
    this.#shutdown ??= this.#doShutdown();
    return this.#shutdown;
  }

  async #doShutdown(): Promise<void> {
    const { logger } = this.#deps;
    logger.info(LOG, 'shutting down');
    await this.stopSession();
    try {
      await this.#deps.boardChannel.close();
    } catch (error) {
      logger.error(LOG, `board channel close failed: ${errorSummary(error)}`);
    }
    this.#boardAddress = null;
    if (this.#storage) {
      try {
        this.#storage.close();
        this.#storageState = 'closed';
      } catch (error) {
        logger.error(LOG, `database close failed: ${errorSummary(error)}`);
      }
      this.#storage = null;
    }
    logger.info(LOG, 'shutdown complete');
  }
}

function startCancelled(): ServiceHostError {
  return new ServiceHostError('start_cancelled', 'the session was stopped before it started');
}
