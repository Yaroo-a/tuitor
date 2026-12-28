// `lesson:board-save`, `lesson:board-load` and `lesson:board-flushed` (CONTRACT-21, ADR 0024).
// Refused until main stores boards (SHELL-18): "no board yet" would be a lie.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedBoardSaveHandlers(): Pick<
  InvokeHandlers,
  'lesson:board-save' | 'lesson:board-load' | 'lesson:board-flushed'
> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'saving the board is not implemented yet');
  };
  return {
    'lesson:board-save': refuse,
    'lesson:board-load': refuse,
    'lesson:board-flushed': refuse,
  };
}
