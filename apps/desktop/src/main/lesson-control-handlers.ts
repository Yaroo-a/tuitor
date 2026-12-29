// The student's control of the lesson (CONTRACT-25, ADR 0025). SHELL-23 replaces the first four,
// SHELL-24 the last two; until then every call is refused and no model turn is started.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedLessonControlHandlers(): Pick<
  InvokeHandlers,
  | 'lesson:leave-task'
  | 'lesson:next'
  | 'lesson:skip-known'
  | 'lesson:finish'
  | 'lesson:resume'
  | 'lesson:continue'
> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'control of the lesson is not implemented yet');
  };
  return {
    'lesson:leave-task': refuse,
    'lesson:next': refuse,
    'lesson:skip-known': refuse,
    'lesson:finish': refuse,
    'lesson:resume': refuse,
    'lesson:continue': refuse,
  };
}
