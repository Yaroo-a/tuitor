// Typed main-process event bus over the contract `AppEvent` union (SHELL-02, ADR 0010).
// No `electron` import: `PushTarget` is injected so relaying is unit-tested without Electron.
//
// Direction per ADR 0010 (`packages/contracts/src/ipc.ts`):
// - `app:event` is MAIN -> RENDERER ONLY. Main owns the event bus; the renderer cannot forge
//   domain events (such as `concept_mastered` or `sync_done`) and communicates with main strictly
//   through typed `invoke` commands.
import { AppEvent, type AppEventType } from '@tutor/contracts';
import type { z } from 'zod';
import { toConfigLoadErrorState, type ConfigLoadErrorCode } from './config-store.js';
import { IpcError, sendPush, type PushTarget } from './ipc.js';

export type AppEventInput = z.input<typeof AppEvent>;
export type AppEventListener = (event: AppEvent) => void;
export type TypedAppEventListener<T extends AppEventType> = (
  event: Extract<AppEvent, { type: T }>,
) => void;

export type EventBusOptions = {
  readonly logError?: (line: string) => void;
};

/** Validated pub/sub bus for contract `AppEvent` payloads inside main. */
export class EventBus {
  private readonly listeners = new Set<AppEventListener>();
  private readonly byType = new Map<AppEventType, Set<AppEventListener>>();
  private readonly logError: (line: string) => void;

  constructor(options: EventBusOptions = {}) {
    this.logError = options.logError ?? ((line) => console.error(line));
  }

  /** Parses `input` with `AppEvent` (filling schema defaults) and dispatches to subscribers. */
  emit(input: AppEventInput): AppEvent {
    const parsed = AppEvent.safeParse(input);
    if (!parsed.success) {
      const where = parsed.error.issues
        .map((i) => i.path.map(String).join('.') || '(root)')
        .join(', ');
      throw new IpcError('invalid_request', `Invalid AppEvent payload: ${where}`);
    }
    const event = parsed.data;
    for (const listener of this.listeners) {
      this.invokeListener(event, listener);
    }
    const typed = this.byType.get(event.type);
    if (typed) {
      for (const listener of typed) {
        this.invokeListener(event, listener);
      }
    }
    return event;
  }

  /** Subscribes to all events; returns unsubscribe function. */
  on(listener: AppEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribes to a single `AppEvent` discriminant; returns unsubscribe function. */
  onType<T extends AppEventType>(type: T, listener: TypedAppEventListener<T>): () => void {
    let set = this.byType.get(type);
    if (!set) {
      set = new Set();
      this.byType.set(type, set);
    }
    const target = set;
    const wrapped: AppEventListener = (event) => {
      if (event.type === type) listener(event as Extract<AppEvent, { type: T }>);
    };
    target.add(wrapped);
    return () => {
      target.delete(wrapped);
      if (target.size === 0) this.byType.delete(type);
    };
  }

  /**
   * Relays every emitted `AppEvent` to a renderer `PushTarget` over the `app:event` push channel.
   * Returns a disposer that stops forwarding (call when the window closes).
   */
  attachPushTarget(target: PushTarget): () => void {
    return this.on((event) => {
      try {
        sendPush(target, 'app:event', event);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.logError(`[event-bus] failed to relay "${event.type}" to renderer: ${detail}`);
      }
    });
  }

  private invokeListener(event: AppEvent, listener: AppEventListener): void {
    try {
      listener(event);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logError(`[event-bus] listener error for "${event.type}": ${detail}`);
    }
  }
}

/**
 * Emits `config_load_failed` once from the error code alone via `toConfigLoadErrorState`, so file
 * paths, parser messages, and config content can never leak onto the event bus (ADR 0013).
 * Does nothing and returns `null` when `code` is `null`.
 */
export function emitConfigLoadFailed(
  bus: EventBus,
  code: ConfigLoadErrorCode | null,
  now: () => Date = () => new Date(),
): AppEvent | null {
  if (code === null) return null;
  return bus.emit({
    type: 'config_load_failed',
    timestamp: now().toISOString(),
    ...toConfigLoadErrorState(code),
  });
}
