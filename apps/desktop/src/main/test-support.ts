// Test-only helpers of the main process (never imported by the app).
import type { AppHandlerDeps } from './handlers.js';

const unwired = (): never => {
  throw new Error('this test does not wire the channel');
};

/** `AppHandlerDeps` of the agent and lesson channels for tests that do not use them. */
export const unwiredChannels = {
  getActiveSessionId: () => null,
  agentPrompt: unwired,
  agentCancel: unwired,
  lessonStart: unwired,
  lessonStop: unwired,
  lessonCheck: unwired,
} satisfies Partial<AppHandlerDeps>;
