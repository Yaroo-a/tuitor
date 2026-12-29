// `lesson:list`, `lesson:open` and the board channels (SHELL-18). None of them calls the model.
import { IpcError, type InvokeHandlers } from '../ipc.js';
import type { BoardFlush } from './board-flush.js';
import type { LastSave } from './last-save.js';
import type { LessonBoards } from './lesson-boards.js';

export type LessonBoardHandlers = Pick<
  InvokeHandlers,
  'lesson:list' | 'lesson:open' | 'lesson:board-save' | 'lesson:board-load' | 'lesson:board-flushed'
>;

export function createLessonBoardHandlers(
  boards: LessonBoards,
  flush: BoardFlush,
  lastSave: Pick<LastSave, 'boardSaved'>,
): LessonBoardHandlers {
  return {
    'lesson:list': (request) => boards.list(request),
    'lesson:open': async ({ lessonId }) => {
      const opened = await boards.open(lessonId);
      if (opened === null) throw new IpcError('no_lesson', 'no such lesson');
      return opened;
    },
    'lesson:board-save': async (request) => {
      const response = await boards.save(request);
      if (response.saved) lastSave.boardSaved();
      return response;
    },
    'lesson:board-load': (request) => boards.load(request),
    'lesson:board-flushed': (request) => flush.answer(request),
  };
}
