// @tutor/lesson — learning-engine: lesson templates, runner, hints, prompts.
export {
  DEFAULT_TEMPLATES_DIR,
  LessonTemplateError,
  listLessonTemplateIds,
  loadLessonTemplate,
  parseLessonTemplate,
  selectPracticalStage,
} from './template-loader.js';
export type { LessonTemplateErrorCode } from './template-loader.js';
export {
  DEFAULT_PROMPTS_DIR,
  DEFAULT_TUTOR_LANGUAGE,
  buildCheckPrompt,
  buildStagePrompt,
  buildSystemPrompt,
  loadTutorPrompts,
  renderPromptText,
} from './prompts.js';
export type { CheckPromptInput, LessonPromptContext, TutorPromptTexts } from './prompts.js';
export { LessonRunner, LessonRunnerError, toPublicCheckResult } from './runner.js';
export type {
  AnswerFrameRef,
  EndCheckOutcome,
  EndCheckReason,
  LessonPhase,
  LessonRunnerErrorCode,
  LessonRunnerOptions,
  LessonRunnerState,
  PreflightToolName,
  PublicCheckResult,
  PublicNeedsModelResult,
  StallReason,
  ToolPreflightOutcome,
  ToolPreflightRejectionCode,
  ToolReportOutcome,
  ToolReportRejectionCode,
  VerdictOutcome,
  VerdictRejectionCode,
} from './runner.js';
