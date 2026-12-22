// Transport-agnostic bridge for host-executed MCP tools: lesson_set_micro_task, submit_verdict.
//
// In desktop (SHELL-08, ADR 0015) these calls travel over the authenticated local socket to
// Electron main (`LessonHost`), which owns `LessonRunner`. This module only defines the injected
// interface, validation helpers for open host refusal codes/messages, and a pending/timeout
// helper reusing the shared tracker in `./pending.ts`.
import { randomUUID } from 'node:crypto';
import {
  parseToolInput,
  type McpToolInput,
  type McpToolName,
  type McpToolOutput,
} from '@tutor/contracts';
import { createPendingRequests } from './pending.js';

/** Catalog tools executed by the host (`LessonHost`) rather than the renderer board. */
export const HOST_TOOL_NAMES = [
  'lesson_set_micro_task',
  'submit_verdict',
] as const satisfies readonly McpToolName[];

export type HostToolName = (typeof HOST_TOOL_NAMES)[number];

const HOST_TOOL_SET: ReadonlySet<string> = new Set(HOST_TOOL_NAMES);

export function isHostToolName(name: string): name is HostToolName {
  return HOST_TOOL_SET.has(name);
}

/** Default timeout waiting for the host to answer a host tool call. */
export const DEFAULT_HOST_TOOL_BRIDGE_TIMEOUT_MS = 10_000;

/** Maximum trimmed character length allowed in a host tool refusal message. */
export const MAX_HOST_TOOL_ERROR_MESSAGE_CHARS = 500;

/** Maximum character length allowed for a host tool refusal code. */
export const MAX_HOST_TOOL_ERROR_CODE_CHARS = 64;

/** Open short snake_case code format (e.g. `no_active_check`, `verdict_already_submitted`). */
export const HOST_TOOL_ERROR_CODE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export function isValidHostToolErrorCode(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    code.length > 0 &&
    code.length <= MAX_HOST_TOOL_ERROR_CODE_CHARS &&
    HOST_TOOL_ERROR_CODE_RE.test(code)
  );
}

export interface HostToolError {
  /** Open validated short snake_case code defined by the host (e.g. `no_active_turn`). */
  readonly code: string;
  /** Bounded safe refusal text intended for the model. */
  readonly message: string;
}

export type HostToolRequestFor<N extends HostToolName> = {
  readonly toolName: N;
  readonly input: McpToolInput<N>;
};

export type HostToolRequest = {
  [N in HostToolName]: HostToolRequestFor<N>;
}[HostToolName];

export type HostToolResultFor<N extends HostToolName> =
  | { readonly ok: true; readonly output: McpToolOutput<N> }
  | { readonly ok: false; readonly error: HostToolError };

export type HostToolResult = {
  [N in HostToolName]: HostToolResultFor<N>;
}[HostToolName];

export type HostToolBridgeErrorCode = 'bridge_timeout' | 'bridge_error' | 'bridge_disposed';

export class HostToolBridgeError extends Error {
  override readonly name = 'HostToolBridgeError';
  readonly code: HostToolBridgeErrorCode;
  readonly requestId: string | undefined;

  constructor(
    code: HostToolBridgeErrorCode,
    message: string,
    options?: { requestId?: string; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.requestId = options?.requestId;
  }
}

/** Interface injected into MCP tool handlers to execute host tools in Electron main. */
export interface HostToolBridge {
  request(request: HostToolRequest): Promise<HostToolResult>;
}

export interface HostToolPushPayload {
  readonly requestId: string;
  readonly request: HostToolRequest;
}

/** Outgoing transport for host tool calls (implemented by desktop's local socket in SHELL-08). */
export interface HostToolTransport {
  send(payload: HostToolPushPayload): void | Promise<void>;
}

export interface PendingHostToolBridgeOptions {
  transport: HostToolTransport;
  /** Per-call timeout in milliseconds. Defaults to `DEFAULT_HOST_TOOL_BRIDGE_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Optional correlation id generator (defaults to `crypto.randomUUID()`). */
  createRequestId?: () => string;
}

export interface HostToolResultResponse {
  readonly accepted: boolean;
}

export interface PendingHostToolBridge extends HostToolBridge {
  /**
   * Delivers a `{ requestId, result }` response from the host.
   * Returns `{ accepted: true }` only if the envelope is valid and matches an active pending
   * `requestId` (one-shot); otherwise returns `{ accepted: false }` and ignores it.
   */
  resolve(rawPayload: unknown): HostToolResultResponse;
  /** Number of currently pending host tool calls awaiting a host result. */
  pendingCount(): number;
  /** Rejects all pending calls and refuses new requests. */
  dispose(): void;
}

const MAX_REQUEST_ID_CHARS = 128;

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates a host tool refusal object `{ code, message }` (strict own keys).
 * Returns a normalized copy with trimmed message, or `null` if invalid.
 */
export function parseHostToolError(raw: unknown): HostToolError | null {
  if (!isPlainObject(raw)) return null;
  if (!hasOwn(raw, 'code') || !hasOwn(raw, 'message')) return null;
  if (!Object.keys(raw).every((key) => key === 'code' || key === 'message')) return null;
  const code = raw.code;
  const message = raw.message;
  if (!isValidHostToolErrorCode(code)) return null;
  if (typeof message !== 'string') return null;
  const trimmed = message.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_HOST_TOOL_ERROR_MESSAGE_CHARS) return null;
  return { code, message: trimmed };
}

function isValidResultEnvelope(raw: unknown): raw is HostToolResult {
  if (!isPlainObject(raw) || !hasOwn(raw, 'ok')) return false;
  if (raw.ok === true) {
    if (!hasOwn(raw, 'output')) return false;
    return Object.keys(raw).every((key) => key === 'ok' || key === 'output');
  }
  if (raw.ok === false) {
    if (!hasOwn(raw, 'error')) return false;
    if (!Object.keys(raw).every((key) => key === 'ok' || key === 'error')) return false;
    return parseHostToolError(raw.error) !== null;
  }
  return false;
}

function parseHostToolResultPayload(
  raw: unknown,
): { requestId: string; result: HostToolResult } | null {
  if (!isPlainObject(raw)) return null;
  if (!hasOwn(raw, 'requestId') || !hasOwn(raw, 'result')) return null;
  if (!Object.keys(raw).every((key) => key === 'requestId' || key === 'result')) return null;
  const requestId = raw.requestId;
  if (
    typeof requestId !== 'string' ||
    requestId.length === 0 ||
    requestId.length > MAX_REQUEST_ID_CHARS
  ) {
    return null;
  }
  if (!isValidResultEnvelope(raw.result)) return null;
  return { requestId, result: raw.result };
}

export function createPendingHostToolBridge(
  options: PendingHostToolBridgeOptions,
): PendingHostToolBridge {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOST_TOOL_BRIDGE_TIMEOUT_MS;
  const tracker = createPendingRequests<HostToolResult, HostToolBridgeError>(
    'Host tool bridge',
    timeoutMs,
  );
  const createRequestId = options.createRequestId ?? randomUUID;

  const disposedError = (requestId?: string): HostToolBridgeError =>
    new HostToolBridgeError(
      'bridge_disposed',
      requestId === undefined
        ? 'Host tool bridge has been disposed.'
        : `Host tool bridge disposed while waiting for tool result (requestId: ${requestId}).`,
      requestId === undefined ? undefined : { requestId },
    );

  return {
    request(request: HostToolRequest): Promise<HostToolResult> {
      if (tracker.isDisposed) {
        return Promise.reject(disposedError());
      }

      const requestId = createRequestId();
      if (!isHostToolName(request.toolName)) {
        return Promise.reject(
          new HostToolBridgeError('bridge_error', 'Unsupported host tool.', { requestId }),
        );
      }

      let validatedRequest: HostToolRequest;
      if (request.toolName === 'lesson_set_micro_task') {
        const parsed = parseToolInput('lesson_set_micro_task', request.input);
        if (!parsed.ok) {
          return Promise.reject(
            new HostToolBridgeError('bridge_error', 'Invalid outgoing host tool request.', {
              requestId,
            }),
          );
        }
        validatedRequest = { toolName: 'lesson_set_micro_task', input: parsed.data };
      } else {
        const parsed = parseToolInput('submit_verdict', request.input);
        if (!parsed.ok) {
          return Promise.reject(
            new HostToolBridgeError('bridge_error', 'Invalid outgoing host tool request.', {
              requestId,
            }),
          );
        }
        validatedRequest = { toolName: 'submit_verdict', input: parsed.data };
      }

      const outgoing: HostToolPushPayload = { requestId, request: validatedRequest };
      return tracker.enqueue({
        requestId,
        send: () => options.transport.send(outgoing),
        onDisposed: () => disposedError(),
        onDuplicate: () =>
          new HostToolBridgeError(
            'bridge_error',
            `Duplicate pending host tool requestId "${requestId}".`,
            { requestId },
          ),
        onTimeout: () =>
          new HostToolBridgeError(
            'bridge_timeout',
            `Host tool "${request.toolName}" timed out after ${timeoutMs} ms (requestId: ${requestId}).`,
            { requestId },
          ),
        onSendError: (cause) => {
          const reason = cause instanceof Error ? cause.name : typeof cause;
          return new HostToolBridgeError(
            'bridge_error',
            `Failed to send host tool "${request.toolName}" (${requestId}): ${reason}`,
            { requestId, cause },
          );
        },
      });
    },

    resolve(rawPayload: unknown): HostToolResultResponse {
      const parsed = parseHostToolResultPayload(rawPayload);
      if (!parsed) {
        // Keep any matching pending entry intact until a valid response arrives.
        return { accepted: false };
      }
      return { accepted: tracker.resolve(parsed.requestId, parsed.result) };
    },

    pendingCount(): number {
      return tracker.pendingCount();
    },

    dispose(): void {
      tracker.dispose((requestId) => disposedError(requestId));
    },
  };
}
