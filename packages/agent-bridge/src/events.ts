// ACP `session/update` -> contract `AgentSessionEvent`, plus the per-session event hub and an
// AsyncIterable view of it (what the IPC layer of SHELL-02 forwards to the renderer).
import {
  AgentSessionEvent,
  QuotaStatus,
  type SessionEventListener,
  type ToolIdentityExtractor,
} from '@tutor/contracts';
import type * as acp from '@agentclientprotocol/sdk/unstable';

const MAX_TITLE_CHARS = 500;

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
 *
 * Leak boundary (ADR 0014): a tool call carries only `callId`, identity and status. Its title,
 * content, `rawInput` and `rawOutput` are never forwarded, because agents put raw arguments and
 * results there (e.g. `expectedAnswer` of `lesson_set_micro_task`). This holds for every call:
 * a `tool_call_update` usually has no identity, and a foreign or unrecognised tool can echo the
 * same data, so there is nothing safe to keep selectively.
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
        { type: 'tool_call', callId: update.toolCallId, identity: extractIdentity(update) },
      ];
      if (update.status) {
        events.push({ type: 'tool_call_update', callId: update.toolCallId, status: update.status });
      }
      return valid(events);
    }
    case 'tool_call_update':
      return update.status
        ? valid([{ type: 'tool_call_update', callId: update.toolCallId, status: update.status }])
        : [];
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

// Claude's `quota/status_update` (SPIKE-03, ADR 0002): pool `plan` with meters `five_hour` and
// `seven_day` (`usedPercent`, `resetsAt`, `status`), and pool `extra_usage`.
const QUOTA_WINDOWS = ['five_hour', 'seven_day'] as const;
const QUOTA_PLAN_POOL = 'plan';
const QUOTA_EXTRA_POOL = 'extra_usage';

function quotaWindow(meter: acp.QuotaMeter): unknown {
  let usedPercent = meter.usedPercent ?? undefined;
  if (
    usedPercent === undefined &&
    typeof meter.used === 'number' &&
    typeof meter.limit === 'number'
  ) {
    usedPercent = meter.limit > 0 ? (meter.used / meter.limit) * 100 : undefined;
  }
  if (usedPercent === undefined || !Number.isFinite(usedPercent)) return undefined;
  const status =
    meter.status === 'exceeded'
      ? 'exhausted'
      : meter.status === 'ok' || meter.status === 'warning'
        ? meter.status
        : undefined;
  return {
    usedPercent: Math.min(100, Math.max(0, usedPercent)),
    ...(typeof meter.resetsAt === 'string' && meter.resetsAt.trim().length > 0
      ? { resetsAt: meter.resetsAt.trim().slice(0, 100) }
      : {}),
    ...(status === undefined ? {} : { status }),
  };
}

/**
 * Maps ACP `quota/status_update` to the contract `QuotaStatus` (`five_hour`, `seven_day`,
 * `extraUsageEnabled`). Meters are taken from pool `plan` first, then from any pool. Returns
 * `null` when nothing usable is in the payload. Labels, descriptions and URLs are dropped.
 */
export function mapQuotaStatus(params: acp.QuotaStatusUpdateNotification): QuotaStatus | null {
  const pools = Array.isArray(params.pools) ? params.pools : [];
  const ordered = [
    ...pools.filter((p) => p.poolId === QUOTA_PLAN_POOL),
    ...pools.filter((p) => p.poolId !== QUOTA_PLAN_POOL),
  ];
  const candidate: Record<string, unknown> = {};
  for (const id of QUOTA_WINDOWS) {
    for (const pool of ordered) {
      const meter = (Array.isArray(pool.meters) ? pool.meters : []).find((m) => m.meterId === id);
      const window = meter ? quotaWindow(meter) : undefined;
      if (window !== undefined) {
        candidate[id] = window;
        break;
      }
    }
  }
  const extra = pools.find((p) => p.poolId === QUOTA_EXTRA_POOL);
  if (extra?.state === 'available') candidate.extraUsageEnabled = true;
  else if (extra?.state === 'unavailable') candidate.extraUsageEnabled = false;
  if (Object.keys(candidate).length === 0) return null;
  const parsed = QuotaStatus.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Fan-out of one session's events. A throwing listener does not affect the others.
 * The latest `quota_update` is replayed to each new listener: the agent pushes quota unasked,
 * often before the host has subscribed. `process_exit` is replayed too (after the quota), so a
 * late subscriber still learns that the session is over.
 */
export class SessionEventHub {
  readonly #listeners = new Set<SessionEventListener>();
  #lastQuota: AgentSessionEvent | undefined;
  #exit: AgentSessionEvent | undefined;

  on(listener: SessionEventListener): () => void {
    this.#listeners.add(listener);
    for (const replay of [this.#lastQuota, this.#exit]) {
      if (!replay) continue;
      try {
        listener(replay);
      } catch {
        // see emit()
      }
    }
    return () => {
      this.#listeners.delete(listener);
    };
  }

  emit(event: AgentSessionEvent): void {
    if (event.type === 'quota_update') this.#lastQuota = event;
    if (event.type === 'process_exit') this.#exit = event;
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
