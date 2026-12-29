// Main-process IPC invoke handlers (SHELL-02, ADR 0010).
// - `config:get` returns `RedactedAppConfig` (secrets and provider commands stripped).
// - `config:update` validates/verifies paths, persists atomically, and emits main change events.
// - `board:command-result` delegates to `BoardCommandBroker` (pending requestId, single-use).
// - `agent:prompt` / `agent:cancel` enforce active `sessionId` before running.
// - `agent:prompt` / `agent:cancel` run on the service host's active session (SHELL-03).
//   `agent:prompt` is a queued chat turn and rejects only if the agent did not get it (SHELL-07).
// - `lesson:start` / `lesson:stop` / `lesson:check` run on the `LessonHost` (SHELL-08, SHELL-09).
import type { IpcRequest, IpcResponse } from '@tutor/contracts';
import type { BoardCommandBroker } from './board-command-broker.js';
import { unimplementedBoardSaveHandlers } from './board-save-handlers.js';
import { ConfigError, toConfigLoadErrorState, type ConfigStore } from './config-store.js';
import { unimplementedHintHandlers } from './hint-handlers.js';
import { unimplementedChatHandlers } from './chat-handlers.js';
import type { CourseHandlers } from './course-handlers.js';
import { unimplementedDataHandlers } from './data-handlers.js';
import { IpcError, type InvokeHandlers } from './ipc.js';
import { LessonHostError } from './lesson-errors.js';
import { unimplementedLessonControlHandlers } from './lesson-control-handlers.js';
import { unimplementedLessonHistoryHandlers } from './lesson-history-handlers.js';
import type { LessonHost } from './lesson-host.js';
import { unimplementedMoodleHandlers } from './moodle-handlers.js';
import { ServiceHostError, type ServiceHost } from './service-host.js';
import { TurnNotStartedError } from './session-turns.js';
import type { ToolsHandlers } from './tools-handlers.js';
import type { WindowHandlers } from './window-handlers.js';

export type AppHandlerDeps = {
  readonly courses: CourseHandlers;
  readonly tools: ToolsHandlers;
  readonly window: WindowHandlers;
  readonly configStore: ConfigStore;
  readonly boardCommands: BoardCommandBroker;
  readonly getActiveSessionId: () => string | null;
  readonly agentPrompt: (
    request: IpcRequest<'agent:prompt'>,
  ) => IpcResponse<'agent:prompt'> | Promise<IpcResponse<'agent:prompt'>>;
  readonly agentCancel: (
    request: IpcRequest<'agent:cancel'>,
  ) => IpcResponse<'agent:cancel'> | Promise<IpcResponse<'agent:cancel'>>;
  readonly lessonStart: (
    request: IpcRequest<'lesson:start'>,
  ) => IpcResponse<'lesson:start'> | Promise<IpcResponse<'lesson:start'>>;
  readonly lessonStop: (
    request: IpcRequest<'lesson:stop'>,
  ) => IpcResponse<'lesson:stop'> | Promise<IpcResponse<'lesson:stop'>>;
  readonly lessonCheck: (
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
  return {
    'config:get': () => {
      const redacted = deps.configStore.getRedactedConfig();
      const loadError = deps.configStore.getLoadError();
      return loadError === null
        ? redacted
        : { ...redacted, loadError: toConfigLoadErrorState(loadError.code) };
    },
    'config:update': (request) => {
      try {
        deps.configStore.update(request.patch);
        return deps.configStore.getRedactedConfig();
      } catch (error) {
        if (error instanceof ConfigError) throw toIpcConfigError(error);
        throw error;
      }
    },
    'agent:prompt': (request) => {
      assertActiveSession(deps.getActiveSessionId(), request.sessionId);
      return deps.agentPrompt(request);
    },
    ...unimplementedChatHandlers(),
    'agent:cancel': (request) => {
      assertActiveSession(deps.getActiveSessionId(), request.sessionId);
      return deps.agentCancel(request);
    },
    'board:command-result': (request) =>
      deps.boardCommands.handleResult(request.requestId, request.result),
    'lesson:start': (request) => deps.lessonStart(request),
    'lesson:stop': (request) => deps.lessonStop(request),
    'lesson:check': (request) => deps.lessonCheck(request),
    ...unimplementedHintHandlers(),
    ...unimplementedLessonControlHandlers(),
    ...unimplementedLessonHistoryHandlers(),
    ...unimplementedBoardSaveHandlers(),
    ...unimplementedMoodleHandlers(),
    ...unimplementedDataHandlers(),
    ...deps.tools,
    ...deps.window,
    ...deps.courses,
  };
}

/** Maps service-host failures to IPC errors with safe messages (no paths, no values). */
function toIpcHostError(error: unknown): unknown {
  if (error instanceof ServiceHostError) {
    return error.code === 'no_session'
      ? new IpcError('invalid_session', error.message)
      : new IpcError('internal', error.message);
  }
  if (error instanceof TurnNotStartedError) {
    return error.code === 'session_ended'
      ? new IpcError('invalid_session', error.message)
      : new IpcError('invalid_request', error.message);
  }
  return error;
}

/** `agent:*` handler deps backed by the service host. "Stop" also ends a waiting check. */
export function serviceHostAgentDeps(
  host: Pick<ServiceHost, 'activeSessionId' | 'prompt' | 'cancel'>,
  lessons: Pick<LessonHost, 'cancelCheck'>,
): Pick<AppHandlerDeps, 'getActiveSessionId' | 'agentPrompt' | 'agentCancel'> {
  return {
    getActiveSessionId: () => host.activeSessionId(),
    agentPrompt: async (request) => {
      try {
        return await host.prompt(request.sessionId, request.blocks);
      } catch (error) {
        throw toIpcHostError(error);
      }
    },
    agentCancel: async (request) => {
      try {
        lessons.cancelCheck(request.sessionId);
        return await host.cancel(request.sessionId);
      } catch (error) {
        throw toIpcHostError(error);
      }
    },
  };
}

/** `lesson:*` handler deps; the IPC code is the lesson error code. */
export function lessonHostDeps(
  lessons: Pick<LessonHost, 'start' | 'stopLesson' | 'check'>,
): Pick<AppHandlerDeps, 'lessonStart' | 'lessonStop' | 'lessonCheck'> {
  const toIpc = (error: unknown): never => {
    if (error instanceof LessonHostError) throw new IpcError(error.code, error.message);
    throw error;
  };
  return {
    lessonStart: (request) => lessons.start(request).catch(toIpc),
    lessonStop: (request) => lessons.stopLesson(request.lessonId).catch(toIpc),
    lessonCheck: (request) => lessons.check(request).catch(toIpc),
  };
}
