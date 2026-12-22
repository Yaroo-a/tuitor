// Transport-agnostic bridge between the MCP server and the renderer `<Board/>`.
//
// Follows ADR 0010 (`board:command` push + `board:command-result` invoke):
// - Every outgoing command gets a unique `requestId`.
// - A pending entry is resolved at most once, and ONLY for a valid `board:command-result`
//   payload matching an active pending `requestId`.
// - Unknown, duplicate, late (post-timeout), or malformed results are ignored and return
//   `{ accepted: false }`.
// - On timeout or disposal, the pending entry is removed and the promise rejects with a typed
//   `BoardBridgeError`.
import { randomUUID } from 'node:crypto';
import {
  parseIpcRequest,
  type BoardCommand,
  type BoardCommandPushPayload,
  type BoardCommandResult,
  type BoardCommandResultResponse,
} from '@tutor/contracts';

/** Default timeout waiting for the renderer to answer a `board:command`. */
export const DEFAULT_BOARD_BRIDGE_TIMEOUT_MS = 10_000;

export type BoardBridgeErrorCode = 'bridge_timeout' | 'bridge_error' | 'bridge_disposed';

export class BoardBridgeError extends Error {
  override readonly name = 'BoardBridgeError';
  readonly code: BoardBridgeErrorCode;
  readonly requestId: string | undefined;

  constructor(
    code: BoardBridgeErrorCode,
    message: string,
    options?: { requestId?: string; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.requestId = options?.requestId;
  }
}

/** Interface injected into MCP tool handlers to execute board commands in the renderer. */
export interface BoardBridge {
  request(command: BoardCommand): Promise<BoardCommandResult>;
}

/** Outgoing transport for `board:command` payloads (implemented by Electron IPC in SHELL-02/03). */
export interface BoardCommandTransport {
  send(payload: BoardCommandPushPayload): void | Promise<void>;
}

export interface PendingBoardBridgeOptions {
  transport: BoardCommandTransport;
  /** Per-command timeout in milliseconds. Defaults to `DEFAULT_BOARD_BRIDGE_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Optional correlation id generator (defaults to `crypto.randomUUID()`). */
  createRequestId?: () => string;
}

export interface PendingBoardBridge extends BoardBridge {
  /**
   * Delivers a `board:command-result` payload from the renderer.
   * Returns `{ accepted: true }` only if the payload is valid and matches an active pending
   * `requestId` (one-shot); otherwise returns `{ accepted: false }` and ignores it.
   */
  resolve(rawPayload: unknown): BoardCommandResultResponse;
  /** Number of currently pending board commands awaiting a renderer result. */
  pendingCount(): number;
  /** Rejects all pending commands and refuses new requests. */
  dispose(): void;
}

interface PendingEntry {
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: BoardCommandResult) => void;
  reject: (error: BoardBridgeError) => void;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createPendingBoardBridge(options: PendingBoardBridgeOptions): PendingBoardBridge {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BOARD_BRIDGE_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(
      `Board bridge timeoutMs must be a positive finite number, got ${timeoutMs}`,
    );
  }
  const createRequestId = options.createRequestId ?? randomUUID;
  const pending = new Map<string, PendingEntry>();
  let disposed = false;

  const takePending = (requestId: string): PendingEntry | undefined => {
    const entry = pending.get(requestId);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    pending.delete(requestId);
    return entry;
  };

  const settleError = (requestId: string, error: BoardBridgeError): void => {
    const entry = takePending(requestId);
    entry?.reject(error);
  };

  return {
    request(command: BoardCommand): Promise<BoardCommandResult> {
      if (disposed) {
        return Promise.reject(
          new BoardBridgeError('bridge_disposed', 'Board bridge has been disposed.'),
        );
      }

      const requestId = createRequestId();
      const outgoing = parseIpcRequest('board:command', { requestId, command });
      if (!outgoing.ok) {
        const detail = outgoing.error.issues
          .map((issue) => `${issue.path || '(root)'}: ${issue.message}`)
          .join('; ');
        return Promise.reject(
          new BoardBridgeError(
            'bridge_error',
            `Invalid outgoing board:command payload: ${detail || outgoing.error.message}`,
            { requestId },
          ),
        );
      }

      if (pending.has(requestId)) {
        return Promise.reject(
          new BoardBridgeError(
            'bridge_error',
            `Duplicate pending board command requestId "${requestId}".`,
            { requestId },
          ),
        );
      }

      return new Promise<BoardCommandResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          settleError(
            requestId,
            new BoardBridgeError(
              'bridge_timeout',
              `Board command "${command.method}" timed out after ${timeoutMs} ms (requestId: ${requestId}).`,
              { requestId },
            ),
          );
        }, timeoutMs);

        pending.set(requestId, { timer, resolve, reject });

        try {
          const sendResult = options.transport.send(outgoing.data);
          if (sendResult instanceof Promise) {
            void sendResult.catch((cause: unknown) => {
              settleError(
                requestId,
                new BoardBridgeError(
                  'bridge_error',
                  `Failed to send board command "${command.method}" (${requestId}): ${errorMessage(cause)}`,
                  { requestId, cause },
                ),
              );
            });
          }
        } catch (cause: unknown) {
          settleError(
            requestId,
            new BoardBridgeError(
              'bridge_error',
              `Failed to send board command "${command.method}" (${requestId}): ${errorMessage(cause)}`,
              { requestId, cause },
            ),
          );
        }
      });
    },

    resolve(rawPayload: unknown): BoardCommandResultResponse {
      const parsed = parseIpcRequest('board:command-result', rawPayload);
      if (!parsed.ok) {
        // Keep any matching pending entry intact until a valid response arrives (ADR 0010).
        return { accepted: false };
      }
      const entry = takePending(parsed.data.requestId);
      if (!entry) return { accepted: false };
      entry.resolve(parsed.data.result);
      return { accepted: true };
    },

    pendingCount(): number {
      return pending.size;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      const entries = [...pending.entries()];
      pending.clear();
      for (const [requestId, entry] of entries) {
        clearTimeout(entry.timer);
        entry.reject(
          new BoardBridgeError(
            'bridge_disposed',
            `Board bridge disposed while waiting for command result (requestId: ${requestId}).`,
            { requestId },
          ),
        );
      }
    },
  };
}

/**
 * Placeholder bridge used by the standalone stdio entry point until SHELL-02/03 connects it
 * to Electron main's IPC (`board:command` / `board:command-result` over a local socket/pipe).
 */
export function createUnconfiguredBoardBridge(
  message = 'Board IPC bridge is not connected yet (integration point for SHELL-02/03).',
): BoardBridge {
  return {
    request(): Promise<BoardCommandResult> {
      return Promise.reject(new BoardBridgeError('bridge_error', message));
    },
  };
}
