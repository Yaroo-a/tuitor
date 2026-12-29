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
export { buildLessonFlow, buildStageTurns, DEFAULT_TUTOR_TOOLS, nextTurnIndex } from './flow.js';
export type { LessonFlow, LessonTurn } from './flow.js';
export {
  DEFAULT_PROMPTS_DIR,
  DEFAULT_TUTOR_LANGUAGE,
  buildCheckPrompt,
  buildStagePrompt,
  buildSystemPrompt,
  loadTutorPrompts,
  renderPromptText,
} from './prompts.js';
export type {
  CheckPromptInput,
  LessonPromptContext,
  PreviousTask,
  StageTurnContext,
  TutorPromptTexts,
} from './prompts.js';
export {
  FAILED_ATTEMPTS_BEFORE_NEXT,
  LessonRunner,
  LessonRunnerError,
  toPublicCheckResult,
} from './runner.js';
export type {
  AnswerFrameRef,
  EndCheckOutcome,
  EndCheckReason,
  LessonPhase,
  LessonPosition,
  LessonRunnerErrorCode,
  LessonRunnerOptions,
  LessonRunnerState,
  LessonRunnerView,
  NextOutcome,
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
