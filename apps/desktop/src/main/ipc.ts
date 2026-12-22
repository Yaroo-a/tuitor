// Typed IPC host over the contract registry `ipcChannels` (ADR 0010). No `electron` import:
// `ipcMain` and the sender check are injected, so the boundary is unit-tested without Electron.
//
// Every invoke channel of the registry gets exactly one handler (the `InvokeHandlers` type
// makes a missing one a compile error). On each call main:
//   1. rejects senders that are not the app's own top-level page;
//   2. validates the request with zod (`parseIpcRequest`);
//   3. runs the handler and validates its response (`parseIpcResponse`) before it leaves main.
// Push payloads are validated before `webContents.send`.
import {
  IPC_CHANNEL_NAMES,
  ipcChannels,
  parseIpcRequest,
  parseIpcResponse,
  type IpcInvokeChannelName,
  type IpcPushChannelName,
  type IpcRequest,
  type IpcResponse,
} from '@tutor/contracts';
import type { z } from 'zod';
import { errorSummary } from './logger.js';

export type InvokeHandlers = {
  [C in IpcInvokeChannelName]: (request: IpcRequest<C>) => IpcResponse<C> | Promise<IpcResponse<C>>;
};

/** Subset of `Electron.IpcMain` used here. */
export type IpcMainLike = {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
};

/** Subset of `Electron.WebContents` used for push channels. */
export type PushTarget = {
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
};

export type IpcErrorCode =
  | 'untrusted_sender'
  | 'invalid_request'
  | 'invalid_response'
  | 'invalid_session'
  | 'invalid_path'
  | 'config_error'
  | 'not_implemented'
  // Lesson flow (SHELL-08):
  | 'lesson_active'
  | 'no_lesson'
  | 'unknown_course'
  | 'template_error'
  | 'start_cancelled'
  | 'session_failed'
  | 'internal';

export type RegisterIpcOptions = {
  /** Logger for non-IpcError handler exceptions (defaults to `console.error`). */
  readonly logError?: (line: string) => void;
};

/**
 * Error thrown to the renderer. Electron serialises only `message`, so the code is its prefix:
 * `[invalid_request] …`. Messages carry zod paths, never payload values.
 */
export class IpcError extends Error {
  constructor(
    readonly code: IpcErrorCode,
    message: string,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'IpcError';
  }
}

export const INVOKE_CHANNELS = IPC_CHANNEL_NAMES.filter(
  (c): c is IpcInvokeChannelName => ipcChannels[c].kind === 'invoke',
);

/** Registers one validated handler per invoke channel; returns a disposer. */
export function registerIpcHandlers(
  ipcMain: IpcMainLike,
  handlers: InvokeHandlers,
  isTrustedSender: (event: unknown) => boolean,
  options: RegisterIpcOptions = {},
): () => void {
  const logError = options.logError ?? ((line) => console.error(line));
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, (event, raw) =>
      handleInvoke(channel, handlers, event, raw, isTrustedSender, logError),
    );
  }
  return () => {
    for (const channel of INVOKE_CHANNELS) ipcMain.removeHandler(channel);
  };
}

async function handleInvoke(
  channel: IpcInvokeChannelName,
  handlers: InvokeHandlers,
  event: unknown,
  raw: unknown,
  isTrustedSender: (event: unknown) => boolean,
  logError: (line: string) => void,
): Promise<unknown> {
  if (!isTrustedSender(event)) {
    throw new IpcError('untrusted_sender', `IPC "${channel}" from a page that is not the app`);
  }
  const request = parseIpcRequest(channel, raw);
  if (!request.ok) {
    const where = request.error.issues.map((i) => i.path || '(root)').join(', ');
    throw new IpcError('invalid_request', `${request.error.message}: ${where}`);
  }
  const handler = handlers[channel] as (request: unknown) => unknown;
  let rawResponse: unknown;
  try {
    rawResponse = await handler(request.data);
  } catch (error) {
    if (error instanceof IpcError) throw error;
    // Never the message: a lesson handler's error may quote task content (ADR 0014).
    logError(`[ipc] unhandled error in "${channel}": ${errorSummary(error, { frames: true })}`);
    throw new IpcError('internal', `internal error in "${channel}"`);
  }
  const response = parseIpcResponse(channel, rawResponse);
  if (!response.ok) {
    const where = response.error.issues.map((i) => i.path || '(root)').join(', ');
    throw new IpcError('invalid_response', `${response.error.message}: ${where}`);
  }
  return response.data;
}

/** Push payload before parsing (zod defaults may still be missing). */
export type IpcPushInput<C extends IpcPushChannelName> = z.input<
  (typeof ipcChannels)[C]['request']
>;

/** Validates (and fills defaults of) a push payload, then sends it; false if the target is gone. */
export function sendPush<C extends IpcPushChannelName>(
  target: PushTarget,
  channel: C,
  payload: IpcPushInput<C>,
): boolean {
  const parsed = parseIpcRequest(channel, payload);
  if (!parsed.ok) {
    throw new IpcError('invalid_request', `${parsed.error.message} (push from main)`);
  }
  if (target.isDestroyed()) return false;
  target.send(channel, parsed.data);
  return true;
}

/** Handler for channels whose logic lands in a later task. */
export function notImplemented(task: string): () => never {
  return () => {
    throw new IpcError('not_implemented', `implemented in ${task}`);
  };
}
