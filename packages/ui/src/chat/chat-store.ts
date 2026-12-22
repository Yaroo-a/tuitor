// Chat state outside React: the agent event stream, the message queue and turn control.
//
// TEMPORARY BEHAVIOUR (until the human's design): a session runs one turn at a time, so a message
// written while a turn is running is queued and sent (FIFO) when that turn ends. "Stop" cancels
// only the current turn; the queue then continues. A message main refuses stays at the head of
// the queue until the student retries or removes it.
import type { AgentEventPayload, AgentSessionEvent, PromptResult } from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';
import { redactSecrets } from './redact';

export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export type ChatItem =
  | { kind: 'user'; id: number; text: string }
  | { kind: 'assistant'; id: number; text: string; closed: boolean }
  | {
      kind: 'tool';
      id: number;
      callId: string;
      name: string;
      title?: string;
      status: ToolStatus;
      detail?: string;
    }
  | { kind: 'notice'; id: number; text: string };

export interface QueuedMessage {
  id: number;
  text: string;
}

export interface ChatState {
  items: readonly ChatItem[];
  queue: readonly QueuedMessage[];
  /** A turn started by this chat is running. */
  busy: boolean;
  sessionId: string | null;
  /** Why the head of the queue could not be sent. */
  sendError: string | null;
}

const STOP_NOTICES: Partial<Record<PromptResult['stopReason'], string>> = {
  cancelled: 'Відповідь зупинено.',
  max_tokens: 'Відповідь обірвано: досягнуто ліміт довжини.',
  limit_reached: 'Досягнуто ліміт провайдера.',
  timeout: 'Агент не відповів вчасно.',
  killed: 'Сесію агента завершено.',
  error: 'Помилка агента.',
};

export class ChatStore {
  #state: ChatState = { items: [], queue: [], busy: false, sessionId: null, sendError: null };
  readonly #listeners = new Set<() => void>();
  readonly #retired = new Set<string>();
  readonly #api: TutorApi | undefined;
  #explicitSession: string | undefined;
  /** Bumped when the session changes: results of the previous session are dropped. */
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

  /** Subscribes to `agent:event`; returns the unsubscribe function. */
  connect(): () => void {
    return this.#api?.on('agent:event', (payload) => this.#onEvent(payload)) ?? (() => undefined);
  }

  /** `undefined`: follow the session of the incoming events. */
  setSessionId(sessionId: string | undefined): void {
    this.#explicitSession = sessionId;
    if (sessionId !== undefined) this.#switchSession(sessionId);
    this.#pump();
  }

  send(text: string): void {
    if (!text.trim()) return;
    this.#set({
      queue: [...this.#state.queue, { id: this.#nextId++, text }],
      sendError: null,
    });
    this.#pump();
  }

  retry(): void {
    this.#set({ sendError: null });
    this.#pump();
  }

  removeQueued(id: number): void {
    const wasHead = this.#state.queue[0]?.id === id;
    this.#set({
      queue: this.#state.queue.filter((m) => m.id !== id),
      ...(wasHead ? { sendError: null } : {}),
    });
    this.#pump();
  }

  cancel(): void {
    const { sessionId, busy } = this.#state;
    if (!this.#api || !sessionId || !busy) return;
    this.#api.invoke('agent:cancel', { sessionId }).catch((error: unknown) => {
      this.#append({ kind: 'notice', text: `Не вдалося зупинити: ${errorText(error)}` });
    });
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

  #switchSession(sessionId: string): void {
    const previous = this.#state.sessionId;
    if (previous === sessionId) return;
    this.#retired.delete(sessionId);
    if (previous === null) {
      // Messages written before the first session existed stay in the queue.
      this.#set({ sessionId });
      return;
    }
    this.#retired.add(previous);
    this.#generation += 1;
    this.#set({ sessionId, items: [], queue: [], busy: false, sendError: null });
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
        this.#append({
          kind: 'tool',
          callId: event.callId,
          name: event.identity
            ? `${event.identity.serverName}/${event.identity.toolName}`
            : redactSecrets(event.title ?? 'невідомий інструмент'),
          ...(event.title === undefined ? {} : { title: redactSecrets(event.title) }),
          status: 'pending',
        });
        break;
      case 'tool_call_update': {
        const patch = {
          status: event.status,
          ...(event.detail === undefined ? {} : { detail: redactSecrets(event.detail) }),
        };
        const index = items.findLastIndex((i) => i.kind === 'tool' && i.callId === event.callId);
        if (index < 0) {
          this.#append({ kind: 'tool', callId: event.callId, name: 'інструмент', ...patch });
        } else {
          this.#set({
            items: items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
          });
        }
        break;
      }
      case 'auth_required':
        this.#append({ kind: 'notice', text: 'Агент потребує повторного входу.' });
        break;
      case 'process_exit':
        this.#append({ kind: 'notice', text: 'Процес агента завершився.' });
        break;
      // Thoughts, usage, quota and session titles are not part of the chat.
      default:
        break;
    }
  }

  #pump(): void {
    const { sessionId, queue, busy, sendError } = this.#state;
    const next = queue[0];
    if (!this.#api || !sessionId || !next || busy || sendError !== null) return;
    const generation = this.#generation;
    const userItem: ChatItem = { kind: 'user', id: next.id, text: next.text };
    this.#set({ busy: true, queue: queue.slice(1), items: [...this.#state.items, userItem] });
    this.#api
      .invoke('agent:prompt', { sessionId, blocks: [{ type: 'text', text: next.text }] })
      .then(
        (result) => {
          if (generation !== this.#generation) return;
          this.#finishTurn(result);
        },
        (error: unknown) => {
          if (generation !== this.#generation) return;
          // Nothing was answered: put the message back so it is neither lost nor shown as sent.
          const delivered = this.#state.items.at(-1)?.id !== next.id;
          this.#set({
            busy: false,
            sendError: delivered ? null : errorText(error),
            ...(delivered
              ? {}
              : {
                  items: this.#state.items.slice(0, -1),
                  queue: [next, ...this.#state.queue],
                }),
          });
          if (delivered) {
            this.#append({ kind: 'notice', text: `Помилка: ${errorText(error)}` });
            this.#pump();
          }
        },
      );
  }

  #finishTurn({ stopReason, errorMessage }: PromptResult): void {
    this.#set({
      busy: false,
      items: this.#state.items.map((item) =>
        item.kind === 'assistant' && !item.closed ? { ...item, closed: true } : item,
      ),
    });
    const notice = STOP_NOTICES[stopReason];
    if (notice) {
      const reason = errorMessage ? ` ${redactSecrets(errorMessage)}` : '';
      this.#append({ kind: 'notice', text: notice + reason });
    }
    this.#pump();
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function errorText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}
