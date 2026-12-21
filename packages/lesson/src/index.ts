// @tutor/lesson — learning-engine: lesson templates, runner, hints, prompts.
export {
  LessonTemplateError,
  listLessonTemplateIds,
  loadLessonTemplate,
  parseLessonTemplate,
} from './template-loader.js';
export type { LessonTemplateErrorCode } from './template-loader.js';
export {
  buildStagePrompt,
  buildSystemPrompt,
  loadTutorPrompts,
  renderPromptText,
} from './prompts.js';
export type { LessonPromptContext, TutorPromptTexts } from './prompts.js';
export { LessonRunner } from './runner.js';
export type {
  AnswerFrameRef,
  LessonPhase,
  LessonRunnerOptions,
  LessonRunnerState,
  StallReason,
  ToolResultReport,
} from './runner.js';
