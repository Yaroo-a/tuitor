// `lesson:hint` (CONTRACT-13). Refused until the lesson runner gives out hints (LESSON-03): no hint
// is ever made up here.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedHintHandlers(): Pick<InvokeHandlers, 'lesson:hint'> {
  return {
    'lesson:hint': () => {
      throw new IpcError('not_implemented', 'hints are not implemented yet');
    },
  };
}
