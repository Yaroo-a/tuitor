// Test-only helpers of the main process (never imported by the app).
import type { AppHandlerDeps } from './handlers.js';

const unwired = (): never => {
  throw new Error('this test does not wire the channel');
};

/** `AppHandlerDeps` of the agent, lesson, course and tools channels for tests that do not use them. */
export const unwiredChannels = {
  courses: {
    'course:list': unwired,
    'course:create': unwired,
    'course:update': unwired,
    'course:archive': unwired,
    'course:delete': unwired,
    'source:pick': unwired,
    'source:add': unwired,
    'source:update': unwired,
    'source:remove': unwired,
    'source:sync': unwired,
    'material:list': unwired,
    'material:update': unwired,
  },
  lessonBoards: {
    'lesson:list': unwired,
    'lesson:open': unwired,
    'lesson:board-save': unwired,
    'lesson:board-load': unwired,
    'lesson:board-flushed': unwired,
  },
  tools: { 'tools:status': unwired },
  window: { 'window:text-scale': unwired },
  getActiveSessionId: () => null,
  agentPrompt: unwired,
  agentCancel: unwired,
  lessonStart: unwired,
  lessonStop: unwired,
  lessonCheck: unwired,
  lessonNext: unwired,
} satisfies Partial<AppHandlerDeps>;
