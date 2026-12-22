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
import { createPendingRequests } from './pending.js';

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

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createPendingBoardBridge(options: PendingBoardBridgeOptions): PendingBoardBridge {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BOARD_BRIDGE_TIMEOUT_MS;
  const tracker = createPendingRequests<BoardCommandResult, BoardBridgeError>(
    'Board bridge',
    timeoutMs,
  );
  const createRequestId = options.createRequestId ?? randomUUID;

  const disposedError = (requestId?: string): BoardBridgeError =>
    new BoardBridgeError(
      'bridge_disposed',
      requestId === undefined
        ? 'Board bridge has been disposed.'
        : `Board bridge disposed while waiting for command result (requestId: ${requestId}).`,
      requestId === undefined ? undefined : { requestId },
    );

  return {
    request(command: BoardCommand): Promise<BoardCommandResult> {
      if (tracker.isDisposed) {
        return Promise.reject(disposedError());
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

      return tracker.enqueue({
        requestId,
        send: () => options.transport.send(outgoing.data),
        onDisposed: () => disposedError(),
        onDuplicate: () =>
          new BoardBridgeError(
            'bridge_error',
            `Duplicate pending board command requestId "${requestId}".`,
            { requestId },
          ),
        onTimeout: () =>
          new BoardBridgeError(
            'bridge_timeout',
            `Board command "${command.method}" timed out after ${timeoutMs} ms (requestId: ${requestId}).`,
            { requestId },
          ),
        onSendError: (cause) =>
          new BoardBridgeError(
            'bridge_error',
            `Failed to send board command "${command.method}" (${requestId}): ${errorMessage(cause)}`,
            { requestId, cause },
          ),
      });
    },

    resolve(rawPayload: unknown): BoardCommandResultResponse {
      const parsed = parseIpcRequest('board:command-result', rawPayload);
      if (!parsed.ok) {
        // Keep any matching pending entry intact until a valid response arrives (ADR 0010).
        return { accepted: false };
      }
      return { accepted: tracker.resolve(parsed.data.requestId, parsed.data.result) };
    },

    pendingCount(): number {
      return tracker.pendingCount();
    },

    dispose(): void {
      tracker.dispose((requestId) => disposedError(requestId));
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
