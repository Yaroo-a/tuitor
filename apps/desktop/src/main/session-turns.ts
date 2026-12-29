// One FIFO queue of model turns for one ACP session (SHELL-07, ADR 0015).
//
// `AgentSession` runs one turn at a time and rejects a second `prompt`. Stage, chat and check
// turns all go through this queue, so they run one after another.
//
// Invariants:
// - `agent:turn`: a turn that starts emits exactly one `started` and exactly one `finished`, also
//   when `prompt` throws or the session dies. A turn rejected in the queue before it starts emits
//   neither. `finished` is self-contained: a renderer that missed `started` must accept it.
// - `run()` rejects (`TurnNotStartedError`) only if the agent did not receive the turn, so
//   repeating a rejected prompt never sends it twice. After the hand-over to the session every
//   failure is a `PromptResult` with a `stopReason`.
// - No promise hangs: `close()` rejects the queue, `finishCurrent()` bounds the running turn.
//
// A queue belongs to one session and is never reused: a new session starts with an empty one.
// No `electron` import and no knowledge of lessons: unit-tested with a fake session.
import { randomUUID } from 'node:crypto';
import {
  PromptResult,
  type AgentSession,
  type AgentTurnFinishedPayload,
  type AgentTurnKind,
  type AgentTurnPayload,
  type PromptContentBlock,
} from '@tutor/contracts';
import { errorSummary, type Logger } from './logger.js';

/** How long `finishCurrent` waits for the session's own result of a dead or killed turn. */
export const DEFAULT_TURN_SETTLE_MS = 1000;
/**
 * Pause before the next turn after a failed one. When the CLI dies, its pipe can close slightly
 * before `process_exit`; the pause lets the exit reject the queue instead of feeding a dead agent.
 */
export const DEFAULT_FAILURE_PAUSE_MS = 100;

export type TurnNotStartedCode = 'session_ended' | 'images_not_supported' | 'withdrawn';

/** The agent did not receive this turn; sending it again is safe. The message is safe to show. */
export class TurnNotStartedError extends Error {
  constructor(
    readonly code: TurnNotStartedCode,
    message: string,
  ) {
    super(message);
    this.name = 'TurnNotStartedError';
  }
}

export type TurnRequest =
  | {
      readonly kind: 'stage';
      readonly blocks: readonly PromptContentBlock[];
      /** Read once when the turn finishes; sent as `taskReady` (ADR 0015). */
      readonly taskReady?: () => boolean | undefined;
    }
  | { readonly kind: 'chat' | 'check'; readonly blocks: readonly PromptContentBlock[] };

/** A queued turn as its owner sees it. */
export interface TurnHandle {
  /** The id of this turn in `agent:turn`. */
  readonly turnId: string;
  /** Resolves when the turn finishes; rejects only if it never reached the agent. */
  readonly result: Promise<PromptResult>;
  /** The agent works on this very turn now and nobody has asked to cancel it. */
  isRunning(): boolean;
  /** Takes the turn out of the queue; `false` (and no effect) once it has started. */
  withdraw(): boolean;
}

export interface SessionTurnsDeps {
  readonly session: AgentSession;
  readonly pushTurn: (payload: AgentTurnPayload) => void;
  readonly logger: Logger;
  readonly createTurnId?: () => string;
  readonly settleMs?: number;
  readonly failurePauseMs?: number;
}

interface QueuedTurn {
  readonly turnId: string;
  readonly request: TurnRequest;
  readonly result: Promise<PromptResult>;
  readonly resolve: (result: PromptResult) => void;
  readonly reject: (error: TurnNotStartedError) => void;
  cancelRequested: boolean;
}

const LOG = 'session-turns';

export class SessionTurns {
  readonly #deps: SessionTurnsDeps;
  #queue: QueuedTurn[] = [];
  #current: QueuedTurn | null = null;
  #pause: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(deps: SessionTurnsDeps) {
    this.#deps = deps;
  }

  /** The turn the agent is working on now; `null` between turns. */
  get current(): { readonly turnId: string; readonly kind: AgentTurnKind } | null {
    const turn = this.#current;
    return turn ? { turnId: turn.turnId, kind: turn.request.kind } : null;
  }

  /** Queues a turn; resolves when it finishes, rejects only if it never reached the agent. */
  async run(request: TurnRequest): Promise<PromptResult> {
    return this.enqueue(request).result;
  }

  /** Queues a turn and returns its handle; throws `TurnNotStartedError` if it cannot be queued. */
  enqueue(request: TurnRequest): TurnHandle {
    if (this.#closed) throw sessionEnded();
    if (
      request.blocks.some((block) => block.type === 'image') &&
      !this.#deps.session.capabilities.imagePrompts
    ) {
      throw new TurnNotStartedError('images_not_supported', 'the agent does not accept images');
    }
    const turnId = (this.#deps.createTurnId ?? randomUUID)();
    const { promise, resolve, reject } = deferred<PromptResult>();
    const turn: QueuedTurn = {
      turnId,
      request,
      result: promise,
      resolve,
      reject,
      cancelRequested: false,
    };
    this.#queue.push(turn);
    this.#pump();
    return {
      turnId,
      result: promise,
      isRunning: () => this.#current === turn && !turn.cancelRequested,
      withdraw: () => {
        const index = this.#queue.indexOf(turn);
        if (index === -1) return false;
        this.#queue.splice(index, 1);
        reject(new TurnNotStartedError('withdrawn', 'the turn was withdrawn before it started'));
        return true;
      },
    };
  }

  /** Asks the agent to stop the running turn of any kind; the queue goes on with the next one. */
  cancelCurrent(): Promise<void> {
    if (this.#current) this.#current.cancelRequested = true;
    return this.#deps.session.cancel();
  }

  /**
   * The session as `LessonRunner` sees it: `prompt` is a queued `stage` turn and events are
   * delivered only while its own turn runs (plus `process_exit`), because the runner subscribes
   * before its turn leaves the queue. `cancel` stops only its own running turn, never a chat or
   * check turn; it does nothing while the stage turn still waits.
   */
  stageSession(options: { readonly taskReady?: () => boolean | undefined } = {}): AgentSession {
    const { session } = this.#deps;
    const own = new WeakSet<TurnRequest>();
    const ownTurnRuns = (): boolean => this.#current !== null && own.has(this.#current.request);
    return {
      sessionId: session.sessionId,
      providerId: session.providerId,
      capabilities: session.capabilities,
      prompt: (blocks) => {
        const request: TurnRequest = { kind: 'stage', blocks, ...options };
        own.add(request);
        return this.run(request);
      },
      cancel: () => (ownTurnRuns() ? session.cancel() : Promise.resolve()),
      kill: () => session.kill(),
      onEvent: (listener) =>
        session.onEvent((event) => {
          if (event.type === 'process_exit' || ownTurnRuns()) listener(event);
        }),
    };
  }

  /** Rejects every waiting turn and refuses new ones. The running turn is not touched. */
  close(): void {
    this.#closed = true;
    if (this.#pause !== null) clearTimeout(this.#pause);
    this.#pause = null;
    for (const turn of this.#queue.splice(0)) turn.reject(sessionEnded());
  }

  /**
   * Waits for the running turn of a dead or killed session. The session's own result wins; if it
   * does not come within `settleMs`, the turn finishes with `fallback`.
   */
  async finishCurrent(fallback: PromptResult): Promise<void> {
    const turn = this.#current;
    if (!turn) return;
    const timer = setTimeout(
      () => this.#settle(turn, fallback),
      this.#deps.settleMs ?? DEFAULT_TURN_SETTLE_MS,
    );
    await turn.result;
    clearTimeout(timer);
  }

  #pump(): void {
    if (this.#closed || this.#current || this.#pause !== null) return;
    const turn = this.#queue.shift();
    if (!turn) return;
    this.#current = turn;
    this.#push({ ...this.#ids(turn), state: 'started' });
    void this.#prompt(turn).then((result) => this.#settle(turn, result));
  }

  async #prompt(turn: QueuedTurn): Promise<PromptResult> {
    try {
      const raw = await this.#deps.session.prompt(turn.request.blocks);
      // An invalid result would be rejected later at the IPC boundary, after the agent already
      // received the turn.
      const parsed = PromptResult.safeParse(raw);
      if (parsed.success) return parsed.data;
      this.#deps.logger.error(LOG, `${turn.request.kind} turn returned an invalid result`);
    } catch (error) {
      this.#deps.logger.error(LOG, `${turn.request.kind} turn failed: ${errorSummary(error)}`);
    }
    return { stopReason: 'error', errorMessage: 'turn failed' };
  }

  #settle(turn: QueuedTurn, result: PromptResult): void {
    // Late result of a turn that `finishCurrent` already ended.
    if (this.#current !== turn) return;
    const taskReady = this.#taskReady(turn.request);
    this.#current = null;
    const finished: AgentTurnFinishedPayload = {
      ...this.#ids(turn),
      state: 'finished',
      stopReason: result.stopReason,
      ...(taskReady === undefined ? {} : { taskReady }),
    };
    this.#push(finished);
    turn.resolve(result);
    if (this.#closed) return;
    if (['error', 'killed', 'timeout'].includes(result.stopReason)) {
      this.#pause = setTimeout(() => {
        this.#pause = null;
        this.#pump();
      }, this.#deps.failurePauseMs ?? DEFAULT_FAILURE_PAUSE_MS);
      return;
    }
    this.#pump();
  }

  #taskReady(request: TurnRequest): boolean | undefined {
    if (request.kind !== 'stage') return undefined;
    try {
      return request.taskReady?.();
    } catch (error) {
      this.#deps.logger.error(LOG, `taskReady failed: ${errorSummary(error)}`);
      return undefined;
    }
  }

  #ids(turn: QueuedTurn) {
    return {
      sessionId: this.#deps.session.sessionId,
      turnId: turn.turnId,
      kind: turn.request.kind,
    };
  }

  #push(payload: AgentTurnPayload): void {
    try {
      this.#deps.pushTurn(payload);
    } catch (error) {
      this.#deps.logger.error(LOG, `agent:turn push failed: ${errorSummary(error)}`);
    }
  }
}

function sessionEnded(): TurnNotStartedError {
  return new TurnNotStartedError('session_ended', 'the agent session has ended');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
