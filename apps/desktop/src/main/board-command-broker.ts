// Pending `board:command` -> `board:command-result` correlation broker (SHELL-02, ADR 0010).
// No `electron` import: `PushTarget` and `logError` are injected for unit tests.
//
// Invariant (ADR 0010):
// - A `board:command-result` is accepted ONLY for a currently pending `requestId`, and ONLY ONCE.
// - Unknown, duplicate, or late (timed-out/disposed) results are ignored (`{ accepted: false }`)
//   and logged to stderr.
// - Every command carries `expiresAt`, the moment this broker stops waiting (ADR 0015): the
//   renderer must not start it later.
import { randomUUID } from 'node:crypto';
import type { BoardCommand, BoardCommandResult } from '@tutor/contracts';
import { sendPush, type PushTarget } from './ipc.js';

export const DEFAULT_BOARD_COMMAND_TIMEOUT_MS = 15_000;

export type BoardCommandErrorCode = 'timeout' | 'cancelled';

/** Typed rejection raised when a pending `board:command` times out or is cancelled on close. */
export class BoardCommandError extends Error {
  constructor(
    readonly code: BoardCommandErrorCode,
    message: string,
    readonly requestId: string,
  ) {
    super(message);
    this.name = 'BoardCommandError';
  }
}

type PendingEntry = {
  readonly resolve: (result: BoardCommandResult) => void;
  readonly reject: (error: BoardCommandError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

export type BoardCommandSendOptions = {
  readonly requestId?: string;
  readonly timeoutMs?: number;
};

export type BoardCommandBrokerOptions = {
  readonly defaultTimeoutMs?: number;
  readonly logError?: (line: string) => void;
};

function sanitizeForLog(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? '?' : value.charAt(i);
  }
  return out.slice(0, 128);
}

function assertPositiveTimeout(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite positive number`);
  }
  return value;
}

/** Tracks in-flight proxied `BoardApi` requests from main (MCP) to renderer `<Board/>`. */
export class BoardCommandBroker {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly defaultTimeoutMs: number;
  private readonly logError: (line: string) => void;

  constructor(options: BoardCommandBrokerOptions = {}) {
    this.defaultTimeoutMs = assertPositiveTimeout(
      options.defaultTimeoutMs ?? DEFAULT_BOARD_COMMAND_TIMEOUT_MS,
      'defaultTimeoutMs',
    );
    this.logError = options.logError ?? ((line) => console.error(line));
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Pushes a `board:command` to `target` and waits for a single matching `board:command-result`. */
  send(
    target: PushTarget,
    command: BoardCommand,
    options: BoardCommandSendOptions = {},
  ): Promise<BoardCommandResult> {
    const requestId = options.requestId ?? randomUUID();
    if (this.pending.has(requestId)) {
      throw new Error(`Duplicate pending board command requestId "${sanitizeForLog(requestId)}"`);
    }
    const timeoutMs = assertPositiveTimeout(
      options.timeoutMs ?? this.defaultTimeoutMs,
      'timeoutMs',
    );

    const expiresAt = Math.floor(Date.now() + timeoutMs);

    return new Promise<BoardCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(requestId);
        if (!entry) return;
        this.pending.delete(requestId);
        this.logError(
          `[board-command] requestId "${sanitizeForLog(requestId)}" timed out after ${timeoutMs} ms`,
        );
        entry.reject(new BoardCommandError('timeout', 'board command timed out', requestId));
      }, timeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });

      let sent: boolean;
      try {
        sent = sendPush(target, 'board:command', { requestId, command, expiresAt });
      } catch (error) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        throw error;
      }

      if (!sent) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        resolve({
          ok: false,
          error: { code: 'internal', message: 'renderer window is unavailable' },
        });
      }
    });
  }

  /**
   * Handles a `board:command-result` IPC call from the renderer. Accepts only a pending
   * `requestId` and only once; unknown, duplicate, or late results return `{ accepted: false }`
   * and are logged to stderr.
   */
  handleResult(requestId: string, result: BoardCommandResult): { accepted: boolean } {
    const entry = this.pending.get(requestId);
    if (!entry) {
      this.logError(
        `[board-command] ignored result for unknown, duplicate, or late requestId "${sanitizeForLog(requestId)}"`,
      );
      return { accepted: false };
    }
    // Remove before resolving so re-entrant calls cannot accept the same requestId twice.
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve(result);
    return { accepted: true };
  }

  /** Cancels all pending commands and timers (graceful shutdown / window close). */
  dispose(): void {
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [requestId, entry] of entries) {
      clearTimeout(entry.timer);
      entry.reject(new BoardCommandError('cancelled', 'board command cancelled', requestId));
    }
  }
}
