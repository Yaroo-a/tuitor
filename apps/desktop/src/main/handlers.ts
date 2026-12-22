// Main-process IPC invoke handlers (SHELL-02, ADR 0010).
// - `config:get` returns `RedactedAppConfig` (secrets and provider commands stripped).
// - `config:update` validates/verifies paths, persists atomically, and emits main change events.
// - `board:command-result` delegates to `BoardCommandBroker` (pending requestId, single-use).
// - `agent:prompt` / `agent:cancel` enforce active `sessionId` before running.
// - Remaining M1 channels stay explicit `not_implemented` stubs until SHELL-03 / AGENT-05.
import { redactConfigSecrets, type IpcRequest, type IpcResponse } from '@tutor/contracts';
import type { BoardCommandBroker } from './board-command-broker.js';
import { ConfigError, type ConfigStore } from './config-store.js';
import { IpcError, notImplemented, type InvokeHandlers } from './ipc.js';

export type AppHandlerDeps = {
  readonly configStore: ConfigStore;
  readonly boardCommands: BoardCommandBroker;
  readonly getActiveSessionId: () => string | null;
  readonly agentPrompt?: (
    request: IpcRequest<'agent:prompt'>,
  ) => IpcResponse<'agent:prompt'> | Promise<IpcResponse<'agent:prompt'>>;
  readonly agentCancel?: (
    request: IpcRequest<'agent:cancel'>,
  ) => IpcResponse<'agent:cancel'> | Promise<IpcResponse<'agent:cancel'>>;
  readonly lessonStart?: (
    request: IpcRequest<'lesson:start'>,
  ) => IpcResponse<'lesson:start'> | Promise<IpcResponse<'lesson:start'>>;
  readonly lessonStop?: (
    request: IpcRequest<'lesson:stop'>,
  ) => IpcResponse<'lesson:stop'> | Promise<IpcResponse<'lesson:stop'>>;
  readonly lessonCheck?: (
    request: IpcRequest<'lesson:check'>,
  ) => IpcResponse<'lesson:check'> | Promise<IpcResponse<'lesson:check'>>;
};

function assertActiveSession(activeSessionId: string | null, requestedSessionId: string): void {
  if (activeSessionId === null || activeSessionId !== requestedSessionId) {
    throw new IpcError('invalid_session', 'sessionId does not match the active agent session');
  }
}

function toIpcConfigError(error: ConfigError): IpcError {
  switch (error.code) {
    case 'invalid_path':
      return new IpcError('invalid_path', error.message);
    case 'invalid_patch':
      return new IpcError('invalid_request', error.message);
    case 'write_failed':
      return new IpcError('config_error', error.message);
  }
}

export function createAppHandlers(deps: AppHandlerDeps): InvokeHandlers {
  const promptStub = notImplemented('SHELL-03');
  const cancelStub = notImplemented('SHELL-03');
  const startStub = notImplemented('SHELL-03');
  const stopStub = notImplemented('SHELL-03');
  const checkStub = notImplemented('AGENT-05');

  return {
    'config:get': () => deps.configStore.getRedactedConfig(),
    'config:update': (request) => {
      try {
        const updated = deps.configStore.update(request.patch);
        return redactConfigSecrets(updated);
      } catch (error) {
        if (error instanceof ConfigError) throw toIpcConfigError(error);
        throw error;
      }
    },
    'agent:prompt': (request) => {
      assertActiveSession(deps.getActiveSessionId(), request.sessionId);
      return deps.agentPrompt ? deps.agentPrompt(request) : promptStub();
    },
    'agent:cancel': (request) => {
      assertActiveSession(deps.getActiveSessionId(), request.sessionId);
      return deps.agentCancel ? deps.agentCancel(request) : cancelStub();
    },
    'board:command-result': (request) =>
      deps.boardCommands.handleResult(request.requestId, request.result),
    'lesson:start': (request) => (deps.lessonStart ? deps.lessonStart(request) : startStub()),
    'lesson:stop': (request) => (deps.lessonStop ? deps.lessonStop(request) : stopStub()),
    'lesson:check': (request) => (deps.lessonCheck ? deps.lessonCheck(request) : checkStub()),
  };
}
