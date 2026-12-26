// `lesson:list` and `lesson:open` (CONTRACT-17). Refused until lessons are saved (LESSON-04): an
// empty list would say that there were none.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedLessonHistoryHandlers(): Pick<
  InvokeHandlers,
  'lesson:list' | 'lesson:open'
> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'the lesson history is not implemented yet');
  };
  return { 'lesson:list': refuse, 'lesson:open': refuse };
}
