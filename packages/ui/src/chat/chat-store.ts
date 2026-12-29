// Chat state outside React: the agent event stream, the message queue and turn control.
//
// TEMPORARY BEHAVIOUR (until the human's design): a session runs one turn at a time, so a message
// written while any turn (stage, chat, check) is running is queued and sent (FIFO) when that turn
// ends. "Stop" cancels the current turn of any kind; the queue then continues. A message main
// refuses stays at the head of the queue until the student retries or removes it. Nothing is sent
// into a session that is being stopped or has ended; messages written then (also between lessons)
// or refused after a session change stay queued and are never auto-sent.
import type {
  AgentEventPayload,
  AgentSessionEvent,
  AgentTurnKind,
  AgentTurnPayload,
  PromptResult,
} from '@tutor/contracts';
import { formatCancelError, formatPromptError, PROMPT_SESSION_ENDED } from '../i18n/errors';
import type { Text } from '../i18n/messages';
import type { TutorApi } from '../theme/bridge';
import { TurnTools, type Activity, type Loss } from './tool-activity';

export type ChatItem =
  | { kind: 'user'; id: number; text: string }
  | { kind: 'assistant'; id: number; text: string; closed: boolean }
  | { kind: 'notice'; id: number; text: Text };

export interface QueuedMessage {
  id: number;
  text: string;
  /** Session this message was targeted at; prevents auto-sending it to a different session. */
  sessionId?: string;
}

export interface ChatState {
  items: readonly ChatItem[];
  queue: readonly QueuedMessage[];
  /** Any turn of the current session (stage, chat or check) or a chat prompt is running. */
  busy: boolean;
  /** What the tutor does while `busy`; it stays until the tutor does something else. */
  activity: Activity;
  sessionId: string | null;
  /** Why the head of the queue could not be sent (or is held after a session change). */
  sendError: Text | null;
  /** The session is stopped or dead: «Повторити» has nothing to send into yet. */
  sessionEnded: boolean;
}

interface InFlightPrompt {
  readonly generation: number;
  readonly sessionId: string;
  readonly message: QueuedMessage;
  turnId: string | null;
  finishedByEvent: boolean;
}

const SESSION_CHANGED: Text = (t) => t.turn.sessionChanged;
const LESSON_STOPPED: Text = (t) => t.turn.lessonStopped;

const STOP_NOTICES: Partial<Record<PromptResult['stopReason'], Text>> = {
  cancelled: (t) => t.turn.cancelled,
  max_tokens: (t) => t.turn.maxTokens,
  limit_reached: (t) => t.turn.limit,
  timeout: (t) => t.turn.timeout,
  killed: (t) => t.turn.killed,
  error: (t) => t.turn.error,
};

const LOSS_NOTICES: Record<Loss, Text> = {
  board: (t) => t.turn.boardIncomplete,
  materials: (t) => t.turn.materialsUnread,
  saving: (t) => t.turn.notSaved,
};

export class ChatStore {
  #state: ChatState = {
    items: [],
    queue: [],
    busy: false,
    activity: 'working',
    sessionId: null,
    sendError: null,
    sessionEnded: false,
  };
  readonly #listeners = new Set<() => void>();
  readonly #retired = new Set<string>();
  readonly #activeTurns = new Map<string, AgentTurnKind>();
  readonly #handledChatTurns = new Set<string>();
  readonly #finishedTurns = new Set<string>();
  readonly #tools = new TurnTools();
  readonly #api: TutorApi | undefined;
  #explicitSession: string | undefined;
  #inFlightPrompt: InFlightPrompt | null = null;
  /** The current session while it is stopped or dead, with the line shown over the queue. */
  #ended: { readonly sessionId: string; readonly line: Text } | null = null;
  /** `lesson:stop` is running: the queue waits for its outcome. */
  #held = false;
  /** Chat prompts answered before any `agent:turn` of theirs: their late turns are silent. */
  #unclaimedResults = 0;
  /** Bumped when the session changes: stale results are dropped (refused messages are kept). */
  #generation = 0;
  #nextId = 1;

  constructor(api: TutorApi | undefined) {
    this.#api = api;
  }

  readonly getState = (): ChatState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Subscribes to `agent:event` and `agent:turn`; returns the unsubscribe function. */
  connect(): () => void {
    if (!this.#api) return () => undefined;
    const offEvent = this.#api.on('agent:event', (payload) => this.#onEvent(payload));
    const offTurn = this.#api.on('agent:turn', (payload) => this.#onTurn(payload));
    return () => {
      offEvent();
      offTurn();
    };
  }

  /** `undefined`: follow the session of incoming events/turns. */
  setSessionId(sessionId: string | undefined): void {
    this.#explicitSession = sessionId;
    if (sessionId !== undefined) this.#switchSession(sessionId);
    this.#pump();
  }

  /** A stop of the session has been requested: send nothing until its outcome is known. */
  holdSending(): void {
    this.#held = true;
  }

  /** The stop failed: the session is still there. */
  resumeSending(): void {
    this.#held = false;
    this.#pump();
  }

  /**
   * Retires the current session (e.g. when a lesson stops) while keeping its transcript and
   * queued messages visible. Late events of the retired session are ignored, and the next
   * session can be followed immediately without missing an early `agent:turn` `started` event.
   */
  retireSession(): void {
    const current = this.#state.sessionId;
    if (current !== null) this.#retired.add(current);
    this.#explicitSession = undefined;
    this.#generation += 1;
    this.#activeTurns.clear();
    this.#handledChatTurns.clear();
    this.#finishedTurns.clear();
    this.#tools.clear();
    this.#inFlightPrompt = null;
    this.#unclaimedResults = 0;
    this.#held = false;
    if (current === null) {
      this.#set({ busy: false });
      return;
    }
    this.#end(current, LESSON_STOPPED);
    this.#set({ busy: false });
  }

  #end(sessionId: string, line: Text): void {
    this.#ended = { sessionId, line };
    this.#set({ sessionEnded: true, ...(this.#state.queue.length > 0 ? { sendError: line } : {}) });
  }

  /** Why this message must not be sent right now, if it must not. */
  #holdReason(message: QueuedMessage): Text | null {
    const { sessionId } = this.#state;
    if (this.#ended !== null && this.#ended.sessionId === sessionId) return this.#ended.line;
    return message.sessionId !== undefined && sessionId !== null && message.sessionId !== sessionId
      ? SESSION_CHANGED
      : null;
  }

  /** Appends a short notice line to the chat log. */
  addNotice(text: Text): void {
    this.#append({ kind: 'notice', text });
  }

  send(text: string): void {
    if (!text.trim()) return;
    const message: QueuedMessage = {
      id: this.#nextId++,
      text,
      ...(this.#state.sessionId === null ? {} : { sessionId: this.#state.sessionId }),
    };
    this.#set({
      queue: [...this.#state.queue, message],
    });
    this.#pump();
  }

  retry(): void {
    const { sessionId, queue, sessionEnded } = this.#state;
    if (sessionEnded) return;
    const retargeted =
      sessionId === null
        ? queue
        : queue.map((m) =>
            m.sessionId !== undefined && m.sessionId !== sessionId ? { ...m, sessionId } : m,
          );
    this.#set({ queue: retargeted, sendError: null });
    this.#pump();
  }

  removeQueued(id: number): void {
    const wasHead = this.#state.queue[0]?.id === id;
    const nextQueue = this.#state.queue.filter((m) => m.id !== id);
    const nextHead = nextQueue[0];
    this.#set({
      queue: nextQueue,
      ...(wasHead ? { sendError: nextHead === undefined ? null : this.#holdReason(nextHead) } : {}),
    });
    this.#pump();
  }

  cancel(): void {
    const { sessionId, busy } = this.#state;
    if (!this.#api || !sessionId || !busy) return;
    this.#api.invoke('agent:cancel', { sessionId }).catch((error: unknown) => {
      this.#append({ kind: 'notice', text: formatCancelError(error) });
    });
  }

  #isBusy(): boolean {
    return this.#activeTurns.size > 0 || this.#inFlightPrompt !== null;
  }

  #set(patch: Partial<ChatState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #append(item: DistributiveOmit<ChatItem, 'id'>): number {
    const id = this.#nextId++;
    this.#set({ items: [...this.#state.items, { ...item, id }] });
    return id;
  }

  /** What the turn ended without. A turn that was cut off says so itself. */
  #lossNotices(stopReason: PromptResult['stopReason']): ChatItem[] {
    const losses = this.#tools.takeLosses();
    if (stopReason !== 'end_turn') return [];
    return losses.map((loss) => ({
      kind: 'notice',
      id: this.#nextId++,
      text: LOSS_NOTICES[loss],
    }));
  }

  #closeAssistantItems(items: readonly ChatItem[]): readonly ChatItem[] {
    if (!items.some((item) => item.kind === 'assistant' && !item.closed)) return items;
    return items.map((item) =>
      item.kind === 'assistant' && !item.closed ? { ...item, closed: true } : item,
    );
  }

  #switchSession(sessionId: string): void {
    const previous = this.#state.sessionId;
    if (previous === sessionId) return;
    this.#retired.delete(sessionId);
    if (previous === null) {
      // Messages written before the first session existed stay in the queue and may auto-send.
      this.#set({ sessionId });
      return;
    }
    this.#retired.add(previous);
    this.#generation += 1;
    this.#activeTurns.clear();
    this.#handledChatTurns.clear();
    this.#finishedTurns.clear();
    this.#tools.clear();
    this.#inFlightPrompt = null;
    this.#unclaimedResults = 0;
    this.#held = false;
    this.#ended = null;
    const heldQueue = this.#state.queue.map((m) =>
      m.sessionId === undefined ? { ...m, sessionId: previous } : m,
    );
    const nextSendError = heldQueue.length > 0 ? SESSION_CHANGED : null;
    this.#set({
      sessionId,
      items: [],
      queue: heldQueue,
      busy: false,
      sendError: nextSendError,
      sessionEnded: false,
    });
  }

  /** A refused message was not delivered: it is queued again and is no longer a bubble. */
  #requeue(message: QueuedMessage, error: unknown): void {
    const queue = this.#state.queue.some((m) => m.id === message.id)
      ? this.#state.queue
      : [message, ...this.#state.queue];
    this.#set({
      busy: this.#isBusy(),
      items: this.#state.items.filter((item) => item.id !== message.id),
      queue,
      sendError: this.#holdReason(message) ?? formatPromptError(error),
    });
  }

  #onEvent({ sessionId, event }: AgentEventPayload): void {
    if (this.#explicitSession !== undefined) {
      if (sessionId !== this.#explicitSession) return;
      this.#apply(event);
      return;
    }
    if (this.#retired.has(sessionId)) return;
    const isNew = sessionId !== this.#state.sessionId;
    this.#switchSession(sessionId);
    this.#apply(event);
    if (isNew) this.#pump();
  }

  #onTurn(payload: AgentTurnPayload): void {
    if (this.#explicitSession !== undefined) {
      if (payload.sessionId !== this.#explicitSession) return;
      this.#applyTurn(payload);
      return;
    }
    if (this.#retired.has(payload.sessionId)) return;
    const isNew = payload.sessionId !== this.#state.sessionId;
    this.#switchSession(payload.sessionId);
    this.#applyTurn(payload);
    if (isNew) this.#pump();
  }

  #applyTurn(payload: AgentTurnPayload): void {
    if (payload.state === 'started') {
      if (this.#finishedTurns.has(payload.turnId) || this.#handledChatTurns.has(payload.turnId)) {
        return;
      }
      if (payload.kind === 'chat' && this.#claimLateTurn(payload.turnId)) return;
      this.#activeTurns.set(payload.turnId, payload.kind);
      if (
        payload.kind === 'chat' &&
        this.#inFlightPrompt !== null &&
        this.#inFlightPrompt.turnId === null
      ) {
        this.#inFlightPrompt.turnId = payload.turnId;
      }
      this.#set({
        busy: this.#isBusy(),
        activity: 'working',
        items: this.#closeAssistantItems(this.#state.items),
      });
      return;
    }

    // Finished turn (self-contained: accepted even if `started` was missed).
    if (this.#finishedTurns.has(payload.turnId)) return;
    this.#finishedTurns.add(payload.turnId);
    if (payload.kind === 'chat' && !this.#activeTurns.has(payload.turnId)) {
      this.#claimLateTurn(payload.turnId);
    }
    this.#activeTurns.delete(payload.turnId);

    let suppressStopNotice = false;
    if (payload.kind === 'chat') {
      const inFlight = this.#inFlightPrompt;
      if (this.#handledChatTurns.delete(payload.turnId)) {
        suppressStopNotice = true;
      } else if (inFlight && (inFlight.turnId === payload.turnId || inFlight.turnId === null)) {
        inFlight.turnId = payload.turnId;
        inFlight.finishedByEvent = true;
        suppressStopNotice = true;
      }
    }

    const notices = this.#lossNotices(payload.stopReason);
    if (!suppressStopNotice) {
      const stopNotice = STOP_NOTICES[payload.stopReason];
      if (stopNotice) {
        notices.push({ kind: 'notice', id: this.#nextId++, text: stopNotice });
      }
    }
    if (payload.kind === 'stage' && payload.taskReady === false) {
      notices.push({ kind: 'notice', id: this.#nextId++, text: (t) => t.turn.noTask });
    }

    const closedItems = this.#closeAssistantItems(this.#state.items);
    this.#set({
      busy: this.#isBusy(),
      items: notices.length > 0 ? [...closedItems, ...notices] : closedItems,
    });
    this.#pump();
  }

  /** The turn of a prompt that was answered before any event of it arrived: already reported. */
  #claimLateTurn(turnId: string): boolean {
    if (this.#unclaimedResults === 0 || this.#inFlightPrompt?.turnId === turnId) return false;
    this.#unclaimedResults -= 1;
    this.#handledChatTurns.add(turnId);
    return true;
  }

  #apply(event: AgentSessionEvent): void {
    const { items } = this.#state;
    switch (event.type) {
      case 'text_delta': {
        const last = items.at(-1);
        if (last?.kind === 'assistant' && !last.closed) {
          this.#set({ items: [...items.slice(0, -1), { ...last, text: last.text + event.text }] });
        } else {
          this.#append({ kind: 'assistant', text: event.text, closed: false });
        }
        break;
      }
      case 'tool_call':
        // The words after a tool are a new message.
        this.#set({
          activity: this.#tools.started(event.callId, event.identity),
          items: this.#closeAssistantItems(items),
        });
        break;
      case 'tool_call_update':
        if (event.status === 'completed' || event.status === 'failed') {
          this.#tools.finished(event.callId, event.status === 'completed');
        }
        break;
      case 'auth_required':
        this.#append({ kind: 'notice', text: (t) => t.turn.loginNeeded });
        break;
      case 'process_exit':
        this.#append({ kind: 'notice', text: (t) => t.turn.processExited });
        if (this.#state.sessionId !== null) {
          this.#end(this.#state.sessionId, PROMPT_SESSION_ENDED);
        }
        break;
      // Thoughts, usage, quota and session titles are not part of the chat.
      default:
        break;
    }
  }

  #pump(): void {
    const { sessionId, queue, sendError } = this.#state;
    const next = queue[0];
    if (!this.#api || !sessionId || !next || sendError !== null) return;
    const holdReason = this.#holdReason(next);
    if (holdReason !== null) {
      this.#set({ sendError: holdReason });
      return;
    }
    if (this.#held || this.#isBusy()) return;
    const message: QueuedMessage = next.sessionId === undefined ? { ...next, sessionId } : next;
    const generation = this.#generation;
    const promptState: InFlightPrompt = {
      generation,
      sessionId,
      message,
      turnId: null,
      finishedByEvent: false,
    };
    this.#inFlightPrompt = promptState;
    const items = this.#state.items.some((item) => item.id === message.id)
      ? this.#state.items
      : [...this.#state.items, { kind: 'user' as const, id: message.id, text: message.text }];
    this.#set({ busy: true, activity: 'working', queue: queue.slice(1), items });
    this.#api
      .invoke('agent:prompt', { sessionId, blocks: [{ type: 'text', text: message.text }] })
      .then(
        (result) => {
          this.#finishPrompt(promptState, result);
        },
        (error: unknown) => {
          if (this.#inFlightPrompt === promptState) {
            this.#inFlightPrompt = null;
          }
          // Also after a session change: main refuses only what the agent did not get, and events
          // that arrived meanwhile may belong to a turn main started («Перевір»).
          this.#requeue(message, error);
        },
      );
  }

  #finishPrompt(promptState: InFlightPrompt, { stopReason }: PromptResult): void {
    if (this.#inFlightPrompt === promptState) {
      this.#inFlightPrompt = null;
    }
    if (promptState.generation !== this.#generation) return;
    if (promptState.turnId === null) this.#unclaimedResults += 1;
    else if (!promptState.finishedByEvent) {
      this.#handledChatTurns.add(promptState.turnId);
      this.#activeTurns.delete(promptState.turnId);
    }
    const closedItems = this.#closeAssistantItems(this.#state.items);
    const notice = STOP_NOTICES[stopReason];
    const nextItems = [
      ...closedItems,
      ...this.#lossNotices(stopReason),
      ...(notice ? [{ kind: 'notice' as const, id: this.#nextId++, text: notice }] : []),
    ];
    this.#set({
      busy: this.#isBusy(),
      items: nextItems,
    });
    this.#pump();
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
