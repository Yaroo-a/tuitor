// ACP `session/update` -> contract `AgentSessionEvent`, plus the per-session event hub and an
// AsyncIterable view of it (what the IPC layer of SHELL-02 forwards to the renderer).
import { AgentSessionEvent, type SessionEventListener } from '@tutor/contracts';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { ToolIdentityExtractor } from './identity.js';

const MAX_TITLE_CHARS = 500;
const MAX_DETAIL_CHARS = 2000;

function textOf(content: readonly acp.ToolCallContent[] | null | undefined): string | undefined {
  if (!content) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (item.type === 'content' && item.content.type === 'text') parts.push(item.content.text);
  }
  const text = parts.join('\n');
  return text.length === 0 ? undefined : text.slice(0, MAX_DETAIL_CHARS);
}

function valid(candidates: unknown[]): AgentSessionEvent[] {
  const events: AgentSessionEvent[] = [];
  for (const candidate of candidates) {
    const parsed = AgentSessionEvent.safeParse(candidate);
    if (parsed.success) events.push(parsed.data);
  }
  return events;
}

/**
 * Maps one ACP session update to zero or more contract events. Updates the chat does not need
 * (plans, available commands, mode changes, ...) map to nothing; malformed ones are dropped.
 */
export function mapSessionUpdate(
  update: acp.SessionUpdate,
  extractIdentity: ToolIdentityExtractor,
): AgentSessionEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
      return update.content.type === 'text'
        ? valid([{ type: 'text_delta', text: update.content.text }])
        : [];
    case 'agent_thought_chunk':
      return update.content.type === 'text'
        ? valid([{ type: 'thought_delta', text: update.content.text }])
        : [];
    case 'tool_call': {
      const events: unknown[] = [
        {
          type: 'tool_call',
          callId: update.toolCallId,
          identity: extractIdentity(update),
          title: update.title.slice(0, MAX_TITLE_CHARS),
        },
      ];
      if (update.status) {
        const detail = textOf(update.content);
        events.push({
          type: 'tool_call_update',
          callId: update.toolCallId,
          status: update.status,
          ...(detail === undefined ? {} : { detail }),
        });
      }
      return valid(events);
    }
    case 'tool_call_update': {
      if (!update.status) return [];
      const detail = textOf(update.content);
      return valid([
        {
          type: 'tool_call_update',
          callId: update.toolCallId,
          status: update.status,
          ...(detail === undefined ? {} : { detail }),
        },
      ]);
    }
    case 'usage_update':
      return valid([{ type: 'usage_update', context: { used: update.used, size: update.size } }]);
    case 'session_info_update':
      return valid([
        {
          type: 'session_info',
          ...(typeof update.title === 'string'
            ? { title: update.title.slice(0, MAX_TITLE_CHARS) }
            : {}),
        },
      ]);
    default:
      return [];
  }
}

/** Fan-out of one session's events. A throwing listener does not affect the others. */
export class SessionEventHub {
  readonly #listeners = new Set<SessionEventListener>();

  on(listener: SessionEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  emit(event: AgentSessionEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // A broken consumer must not break the agent stream.
      }
    }
  }
}

/**
 * Async iterator over a session's events, in arrival order. It ends after `process_exit`
 * or when `signal` aborts. Events are buffered while the consumer is busy.
 *
 * It is a generator: it subscribes on the first `next()` call (the first step of
 * `for await`), not when it is created. Events emitted before that are not seen, so the
 * IPC layer must start iterating before it calls `prompt()`.
 */
export async function* sessionEventStream(
  session: { onEvent(listener: SessionEventListener): () => void },
  signal?: AbortSignal,
): AsyncGenerator<AgentSessionEvent, void, undefined> {
  const queue: AgentSessionEvent[] = [];
  let done = false;
  let wake: (() => void) | undefined;
  const notify = (): void => {
    wake?.();
    wake = undefined;
  };
  const unsubscribe = session.onEvent((event) => {
    if (done) return;
    queue.push(event);
    if (event.type === 'process_exit') done = true;
    notify();
  });
  const onAbort = (): void => {
    done = true;
    notify();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) done = true;
  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (done) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    unsubscribe();
    signal?.removeEventListener('abort', onAbort);
  }
}
