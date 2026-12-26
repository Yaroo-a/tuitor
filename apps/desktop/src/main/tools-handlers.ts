// `tools:status` (SHELL-04, ADR 0023). Refused until the search for programs is connected: an
// invented answer would say that something is missing.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedToolsHandlers(): Pick<InvokeHandlers, 'tools:status'> {
  return {
    'tools:status': () => {
      throw new IpcError('not_implemented', 'the search for programs is not implemented yet');
    },
  };
}
