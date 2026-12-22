// In-memory `AgentSession` driven by the same JSON scenario as the fake ACP agent process.
// For unit tests of packages that consume a session (lesson runner, chat stream, ...): no child
// process, no ACP. Tool steps do not talk to an MCP server; they call `onTool` instead.
import {
  PROVIDER_SESSION_DEFAULTS,
  type AgentSession,
  type AgentSessionEvent,
  type PermissionDecision,
  type PermissionRequest,
  type PromptContentBlock,
  type PromptResult,
  type ProviderId,
  type SessionEventListener,
} from '@tutor/contracts';
import { matchTurn, parseScenario, promptText } from './scenario.ts';
import type { Scenario, ScenarioInput, Step } from './scenario.ts';

export interface FakeToolCall {
  readonly callId: string;
  readonly server: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}

export interface FakeSessionOptions {
  readonly providerId?: ProviderId;
  readonly sessionId?: string;
  /**
   * Called for an allowed `tool` step with `call: "mcp"` (the in-memory stand-in for the MCP
   * server call); a
   * throw becomes a `failed` update. Use it to report the call to the code under test.
   */
  readonly onTool?: (call: FakeToolCall) => void;
  /** Decides `permission: true` steps. Default: allow only our own (non-foreign) tools. */
  readonly onPermission?: (request: PermissionRequest) => PermissionDecision;
}

/** Turns the next prompt could not play (scenario exhausted or `when` mismatch) fail loudly. */
export class FakeSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FakeSessionError';
  }
}

export class FakeAgentSession implements AgentSession {
  readonly sessionId: string;
  readonly providerId: ProviderId;
  readonly capabilities;
  /** Every prompt received, in order (block lists as passed). */
  readonly prompts: PromptContentBlock[][] = [];
  /** Every event emitted, in order (also delivered to listeners). */
  readonly events: AgentSessionEvent[] = [];
  /** `true` after `kill()`. */
  killed = false;
  /** Number of `cancel()` calls. */
  cancelCount = 0;

  readonly #scenario: Scenario;
  readonly #options: FakeSessionOptions;
  readonly #listeners = new Set<SessionEventListener>();
  #turn = 0;
  #cancel: (() => void) | undefined;

  constructor(scenario: ScenarioInput | Scenario, options: FakeSessionOptions = {}) {
    this.#scenario = parseScenario(scenario);
    this.#options = options;
    this.providerId = options.providerId ?? 'claude-code';
    this.sessionId = options.sessionId ?? 'fake-session';
    this.capabilities = PROVIDER_SESSION_DEFAULTS[this.providerId].capabilities;
  }

  /** Text of the prompts received, joined per prompt. */
  get promptTexts(): string[] {
    return this.prompts.map((blocks) => promptText(blocks));
  }

  /** Number of image blocks across all prompts. */
  get imageCount(): number {
    return this.prompts.reduce(
      (n, blocks) => n + blocks.filter((b) => b.type === 'image').length,
      0,
    );
  }

  onEvent(listener: SessionEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  cancel(): Promise<void> {
    this.cancelCount += 1;
    this.#cancel?.();
    return Promise.resolve();
  }

  kill(): Promise<void> {
    this.killed = true;
    this.#cancel?.();
    return Promise.resolve();
  }

  async prompt(blocks: readonly PromptContentBlock[]): Promise<PromptResult> {
    this.prompts.push([...blocks]);
    const turn = this.#turn;
    this.#turn += 1;
    const planned = this.#scenario.turns[turn];
    if (!planned) throw new FakeSessionError(`scenario has no turn ${turn} for this prompt`);
    const mismatch = matchTurn(planned.when, {
      text: promptText(blocks),
      images: blocks.filter((b) => b.type === 'image').length,
    });
    if (mismatch) throw new FakeSessionError(`scenario turn ${turn}: ${mismatch}`);

    let cancelled = false;
    let wake!: () => void;
    const cancelledPromise = new Promise<void>((resolve) => {
      wake = () => {
        cancelled = true;
        resolve();
      };
    });
    this.#cancel = wake;
    try {
      return await this.#play(turn, planned.steps, cancelledPromise, () => cancelled);
    } finally {
      this.#cancel = undefined;
    }
  }

  #emit(event: AgentSessionEvent): void {
    this.events.push(event);
    for (const listener of this.#listeners) listener(event);
  }

  async #play(
    turn: number,
    steps: readonly Step[],
    cancelledPromise: Promise<void>,
    isCancelled: () => boolean,
  ): Promise<PromptResult> {
    let counter = 0;
    for (const step of steps) {
      if (isCancelled()) return { stopReason: 'cancelled' };
      switch (step.do) {
        case 'say':
          this.#emit({ type: 'text_delta', text: step.text });
          break;
        case 'think':
          this.#emit({ type: 'thought_delta', text: step.text });
          break;
        case 'wait':
          await Promise.race([new Promise<void>((r) => setTimeout(r, step.ms)), cancelledPromise]);
          break;
        case 'usage':
          this.#emit({ type: 'usage_update', context: { used: step.used, size: step.size } });
          break;
        case 'title':
          this.#emit({ type: 'session_info', title: step.title });
          break;
        case 'quota':
          // Quota windows are provider-specific; the in-memory fake does not translate them.
          break;
        case 'end':
          return { stopReason: mapStop(step.stopReason) };
        case 'fail':
          return { stopReason: 'error', errorMessage: step.message };
        case 'hang':
          if (step.ignoreCancel) await new Promise<never>(() => {});
          await cancelledPromise;
          return { stopReason: 'cancelled' };
        case 'crash':
          this.#emit({ type: 'process_exit', code: step.exitCode, signal: null });
          return { stopReason: 'error', errorMessage: `agent exited with code ${step.exitCode}` };
        case 'tool': {
          counter += 1;
          const callId = `call-${turn}-${counter}`;
          const identity = step.foreign ? null : { serverName: step.server, toolName: step.name };
          this.#emit({
            type: 'tool_call',
            callId,
            identity,
            title: step.foreign
              ? `mcp(other-server/${step.name})`
              : `mcp(${step.server}/${step.name})`,
          });
          if (step.permission) {
            const request: PermissionRequest = {
              requestId: callId,
              identity,
              options: ['allow', 'deny'],
            };
            const decision = this.#options.onPermission
              ? this.#options.onPermission(request)
              : identity
                ? 'allow'
                : 'deny';
            if (decision !== 'allow') {
              this.#emit({
                type: 'tool_call_update',
                callId,
                status: 'failed',
                detail: 'user denied permission',
              });
              break;
            }
          }
          this.#emit({ type: 'tool_call_update', callId, status: 'in_progress' });
          try {
            if (!step.foreign && step.call === 'mcp') {
              this.#options.onTool?.({
                callId,
                server: step.server,
                name: step.name,
                input: step.input,
              });
            }
            this.#emit({ type: 'tool_call_update', callId, status: 'completed' });
          } catch (error) {
            this.#emit({
              type: 'tool_call_update',
              callId,
              status: 'failed',
              detail: error instanceof Error ? error.message : String(error),
            });
          }
          break;
        }
      }
    }
    return { stopReason: 'end_turn' };
  }
}

function mapStop(
  reason: 'end_turn' | 'max_tokens' | 'cancelled' | 'refusal' | 'max_turn_requests',
) {
  return reason === 'max_turn_requests' ? 'limit_reached' : reason === 'refusal' ? 'error' : reason;
}

/** Convenience: a session that plays `scenario`. */
export function fakeSession(
  scenario: ScenarioInput | Scenario,
  options?: FakeSessionOptions,
): FakeAgentSession {
  return new FakeAgentSession(scenario, options);
}
