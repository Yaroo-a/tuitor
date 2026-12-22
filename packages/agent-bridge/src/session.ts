// A live ACP session with an agent CLI: one turn at a time, streamed events, cooperative
// cancel, and the turn lifecycle from the contract:
//   turnMs -> session/cancel -> cancelGraceMs -> kill() (SIGTERM -> killGraceMs -> SIGKILL).
import {
  mapAcpAuthError,
  PromptContentBlock,
  TurnUsage,
  type AgentSession,
  type PromptResult,
  type ProviderCapabilities,
  type ProviderCommandConfig,
  type ProviderId,
  type SessionEventListener,
  type SessionTimeouts,
  type StopReason,
} from '@tutor/contracts';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { z } from 'zod';
import { rpcErrorInfo } from './errors.js';
import { isLimitError } from './limits.js';
import type { SessionEventHub } from './events.js';
import type { AgentProcess, ProcessExit } from './process.js';

const PromptBlocks = z.array(PromptContentBlock).min(1);
const AUTH_REQUIRED_MESSAGE = 'Authentication required';

function mapStopReason(reason: acp.StopReason): { stopReason: StopReason; note?: string } {
  switch (reason) {
    case 'end_turn':
    case 'cancelled':
    case 'max_tokens':
      return { stopReason: reason };
    default:
      // `max_turn_requests`, `refusal` and anything newer: the turn did not finish normally.
      // Only known values are passed on: the text comes from the agent.
      return {
        stopReason: 'error',
        note: reason === 'refusal' || reason === 'max_turn_requests' ? reason : 'unknown',
      };
  }
}

function mapUsage(usage: acp.Usage | null | undefined): TurnUsage | undefined {
  if (!usage) return undefined;
  const candidate: Record<string, number> = {};
  const fields = [
    'inputTokens',
    'outputTokens',
    'thoughtTokens',
    'cachedReadTokens',
    'cachedWriteTokens',
    'totalTokens',
  ] as const;
  for (const field of fields) {
    const value = usage[field];
    if (typeof value === 'number') candidate[field] = value;
  }
  const parsed = TurnUsage.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

interface TurnState {
  timedOut: boolean;
  timers: NodeJS.Timeout[];
}

export interface AcpAgentSessionInit {
  readonly sessionId: string;
  readonly providerId: ProviderId;
  readonly capabilities: ProviderCapabilities;
  readonly connection: acp.ClientConnection;
  readonly process: AgentProcess;
  readonly hub: SessionEventHub;
  readonly timeouts: SessionTimeouts;
  readonly killGraceMs: number;
  readonly loginCommand?: ProviderCommandConfig;
}

export class AcpAgentSession implements AgentSession {
  readonly sessionId: string;
  readonly providerId: ProviderId;
  readonly capabilities: ProviderCapabilities;

  readonly #connection: acp.ClientConnection;
  readonly #process: AgentProcess;
  readonly #hub: SessionEventHub;
  readonly #timeouts: SessionTimeouts;
  readonly #killGraceMs: number;
  readonly #loginCommand: ProviderCommandConfig | undefined;

  #turn: TurnState | undefined;
  #killing: Promise<void> | undefined;
  #exit: ProcessExit | undefined;

  constructor(init: AcpAgentSessionInit) {
    this.sessionId = init.sessionId;
    this.providerId = init.providerId;
    this.capabilities = init.capabilities;
    this.#connection = init.connection;
    this.#process = init.process;
    this.#hub = init.hub;
    this.#timeouts = init.timeouts;
    this.#killGraceMs = init.killGraceMs;
    this.#loginCommand = init.loginCommand;

    void this.#process.exited.then((exit) => {
      this.#exit = exit;
      this.#connection.close();
      // Helpers the agent started may outlive it (crash): terminate the rest of its tree.
      void this.#process.terminate(this.#killGraceMs);
      this.#hub.emit({ type: 'process_exit', code: exit.code, signal: exit.signal });
    });
  }

  onEvent(listener: SessionEventListener): () => void {
    return this.#hub.on(listener);
  }

  /** True while the agent process is running and the session can take a turn. */
  get alive(): boolean {
    return this.#exit === undefined && this.#killing === undefined;
  }

  async prompt(blocks: readonly PromptContentBlock[]): Promise<PromptResult> {
    const parsed = PromptBlocks.safeParse(blocks);
    if (!parsed.success) {
      throw new TypeError(`invalid prompt: ${z.prettifyError(parsed.error)}`);
    }
    if (!this.capabilities.imagePrompts && parsed.data.some((b) => b.type === 'image')) {
      throw new TypeError('this agent does not accept image prompts');
    }
    if (this.#turn) throw new Error('a turn is already in progress in this session');
    if (!this.alive) {
      return { stopReason: 'error', errorMessage: 'agent process is not running' };
    }

    const turn: TurnState = { timedOut: false, timers: [] };
    this.#turn = turn;
    turn.timers.push(
      setTimeout(() => {
        turn.timedOut = true;
        void this.#cancelTurn(turn);
      }, this.#timeouts.turnMs),
    );

    type Outcome =
      | { kind: 'response'; response: acp.PromptResponse }
      | { kind: 'error'; error: unknown }
      | { kind: 'exit' };
    const request = this.#connection.agent
      .request(acp.methods.agent.session.prompt, {
        sessionId: this.sessionId,
        prompt: parsed.data.map((b): acp.ContentBlock =>
          b.type === 'text'
            ? { type: 'text', text: b.text }
            : { type: 'image', mimeType: b.mimeType, data: b.data },
        ),
      })
      .then(
        (response): Outcome => ({ kind: 'response', response }),
        (error: unknown): Outcome => ({ kind: 'error', error }),
      );
    const exited = this.#process.exited.then((): Outcome => ({ kind: 'exit' }));

    try {
      const outcome = await Promise.race([request, exited]);
      return this.#result(outcome, turn);
    } finally {
      for (const timer of turn.timers) clearTimeout(timer);
      this.#turn = undefined;
    }
  }

  #result(
    outcome:
      | { kind: 'response'; response: acp.PromptResponse }
      | { kind: 'error'; error: unknown }
      | { kind: 'exit' },
    turn: TurnState,
  ): PromptResult {
    const killed = this.#killing !== undefined;
    // Turn timeout wins over how the turn was ended (agent's `cancelled` or our kill).
    if (turn.timedOut) {
      const usage = outcome.kind === 'response' ? mapUsage(outcome.response.usage) : undefined;
      return {
        stopReason: 'timeout',
        ...(usage ? { usage } : {}),
        errorMessage: killed
          ? `turn timed out after ${this.#timeouts.turnMs} ms; agent process killed`
          : `turn timed out after ${this.#timeouts.turnMs} ms; turn cancelled`,
      };
    }
    if (outcome.kind === 'response') {
      const usage = mapUsage(outcome.response.usage);
      const mapped = mapStopReason(outcome.response.stopReason);
      return {
        stopReason: mapped.stopReason,
        ...(usage ? { usage } : {}),
        ...(mapped.note ? { errorMessage: mapped.note } : {}),
      };
    }
    if (killed) {
      return { stopReason: 'killed', errorMessage: 'agent killed' };
    }
    if (outcome.kind === 'exit') {
      return { stopReason: 'error', errorMessage: 'agent process exited during the turn' };
    }
    // `errorMessage` reaches the chat. An agent's error text can quote raw tool input (ADR
    // 0014), so only our own wording and the numeric JSON-RPC code are reported.
    const info = rpcErrorInfo(outcome.error);
    if (info) {
      const auth = mapAcpAuthError(
        info,
        this.#loginCommand ? { loginCommand: this.#loginCommand } : undefined,
      );
      if (auth?.status === 'required') {
        this.#hub.emit({
          type: 'auth_required',
          status: { ...auth, reason: AUTH_REQUIRED_MESSAGE },
        });
        return { stopReason: 'error', errorMessage: AUTH_REQUIRED_MESSAGE };
      }
      if (isLimitError(info)) {
        return { stopReason: 'limit_reached', errorMessage: 'usage limit reached' };
      }
      return { stopReason: 'error', errorMessage: `agent error (code ${Math.trunc(info.code)})` };
    }
    if (this.#exit) {
      return { stopReason: 'error', errorMessage: 'agent process exited during the turn' };
    }
    return { stopReason: 'error', errorMessage: 'turn failed' };
  }

  async cancel(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    await this.#cancelTurn(turn);
  }

  /** Sends `session/cancel` and kills the agent if the turn is still open after the grace. */
  async #cancelTurn(turn: TurnState): Promise<void> {
    if (!this.alive) return;
    turn.timers.push(
      setTimeout(() => {
        if (this.#turn === turn) void this.kill();
      }, this.#timeouts.cancelGraceMs),
    );
    try {
      await this.#connection.agent.notify(acp.methods.agent.session.cancel, {
        sessionId: this.sessionId,
      });
    } catch {
      // Connection already closing; the grace timer still ends the turn.
    }
  }

  kill(): Promise<void> {
    this.#killing ??= (async () => {
      await this.#process.terminate(this.#killGraceMs);
      this.#connection.close();
    })();
    return this.#killing;
  }
}
