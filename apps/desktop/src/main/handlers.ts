// IPC handlers of the SHELL-01 skeleton. Only `config:get` is real; the rest are stubs whose
// logic lands in the named tasks. `board:command-result` already follows ADR 0010: with no
// pending board command every `requestId` is unknown, so it is rejected (`accepted: false`).
import { redactConfigSecrets, type AppConfig } from '@tutor/contracts';
import { notImplemented, type InvokeHandlers } from './ipc.js';

export function createSkeletonHandlers(getConfig: () => AppConfig): InvokeHandlers {
  return {
    'config:get': () => redactConfigSecrets(getConfig()),
    'config:update': notImplemented('SHELL-02'),
    'agent:prompt': notImplemented('SHELL-03'),
    'agent:cancel': notImplemented('SHELL-03'),
    'board:command-result': () => ({ accepted: false }),
    'lesson:start': notImplemented('SHELL-03'),
    'lesson:stop': notImplemented('SHELL-03'),
    'lesson:check': notImplemented('AGENT-05'),
  };
}
