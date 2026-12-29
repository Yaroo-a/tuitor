// JSON Schema export of the contracts, for MCP tool definitions and non-TS consumers.
// JSON Schema only *describes* the input to the model: refinements (year order, unique ids,
// relative paths) are not representable, so every boundary still parses with the zod schema.
import { z } from 'zod';
import {
  AddElementInput,
  AddElementResult,
  AnnotationPrimitive,
  AnswerFramePrimitive,
  BoardElement,
  BoardElementId,
  BoardElementWarning,
  BoardPrimitive,
  BoardWarningCode,
  CurvePrimitive,
  DiagramPrimitive,
  FramePrimitive,
  FrameSnapshot,
  ImagePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  SnapshotFrameInput,
  TextPrimitive,
  UpdateElementInput,
  UpdateElementResult,
} from './board.js';
import {
  AppConfig,
  AppConfigPatch,
  Backdrop,
  BoardConfig,
  ClockTime,
  ConfigLoadErrorReason,
  ConfigLoadErrorState,
  CourseConfig,
  DataSourcesConfig,
  ExternalToolsConfig,
  HotkeysConfig,
  LearningConfig,
  ManualDeadlineConfig,
  MotionPreference,
  PenColor,
  ProvidersConfig,
  ProvidersConfigPatch,
  RedactedAppConfig,
  RedactedProvidersConfig,
  TextScale,
  ThemeMode,
  ThemeSchedule,
} from './config.js';
import {
  AppEvent,
  ConceptFadingEvent,
  ConceptMasteredEvent,
  ConfigLoadFailedEvent,
  HintUsedEvent,
  LessonDoneEvent,
  LessonStageChangedEvent,
  LimitReachedEvent,
  MoodleReloginRequiredEvent,
  PetEvent,
  PlanUpdatedEvent,
  ServiceEvent,
  StuckEvent,
  SyncDoneEvent,
  TaskCorrectEvent,
  TaskWrongEvent,
} from './events.js';
import { IPC_CHANNEL_NAMES, ipcChannels } from './ipc.js';
import type { IpcChannelDefinition, IpcChannelName } from './ipc.js';
import {
  ConceptEdge,
  ConceptMastery,
  ConceptNode,
  ConceptState,
  ConceptsFile,
  Confidence,
  CoursePlanFile,
  MisconceptionRecord,
  PlanDeadlineLink,
  PlanItem,
  PlanItemStatus,
  PlanLesson,
  PlanTopic,
  ReviewFormat,
  ReviewItem,
} from './learning.js';
import {
  HintLevel,
  LessonStatus,
  LessonTemplate,
  LessonTemplateStage,
  MicroTask,
  PublicMicroTask,
  QuestionMoment,
  TutorAction,
  Verdict,
  VerdictComment,
  VerdictRegion,
} from './lesson.js';
import { LessonResumeRecord } from './lesson-control.js';
import { LessonHistoryState, LessonSummary, LessonSummaryStage } from './lesson-history.js';
import {
  LessonControl,
  LessonCurrentTask,
  LessonHintProgress,
  LessonNow,
  LessonPause,
  LessonPlanStage,
  LessonStageStatus,
  LessonStepProgress,
  LessonViewState,
} from './lesson-view.js';
import { CourseSource } from './source.js';
import { MCP_TOOL_NAMES, mcpTools } from './mcp.js';
import type { McpToolDefinition, McpToolName } from './mcp.js';

export type JsonSchema = Record<string, unknown>;

/** Converts a contract schema to JSON Schema (draft 2020-12) describing what a caller may send. */
export function toJsonSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'throw' });
}

/** Board schemas exported as JSON Schema; committed as `schemas/board.schema.json`. */
export const boardSchemas = {
  BoardElementId,
  FramePrimitive,
  TextPrimitive,
  CurvePrimitive,
  SeriesPrimitive,
  SlidePrimitive,
  ImagePrimitive,
  DiagramPrimitive,
  AnnotationPrimitive,
  AnswerFramePrimitive,
  BoardPrimitive,
  BoardElement,
  AddElementInput,
  AddElementResult,
  UpdateElementInput,
  UpdateElementResult,
  BoardWarningCode,
  BoardElementWarning,
  SnapshotFrameInput,
  FrameSnapshot,
} satisfies Record<string, z.ZodType>;

export function boardJsonSchemas(): Record<keyof typeof boardSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof boardSchemas, JsonSchema>;
  for (const name of Object.keys(boardSchemas) as (keyof typeof boardSchemas)[]) {
    out[name] = toJsonSchema(boardSchemas[name]);
  }
  return out;
}

export type McpToolJsonSchema = {
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
};

/** MCP tool catalog exported as JSON Schema; committed as `schemas/mcp.schema.json`. */
export function mcpJsonSchemas(): Record<McpToolName, McpToolJsonSchema> {
  const out = {} as Record<McpToolName, McpToolJsonSchema>;
  for (const name of MCP_TOOL_NAMES) {
    const tool: McpToolDefinition = mcpTools[name];
    out[name] = {
      description: tool.description,
      inputSchema: toJsonSchema(tool.inputSchema),
      outputSchema: toJsonSchema(tool.outputSchema),
    };
  }
  return out;
}

/** Lesson schemas exported as JSON Schema; committed as `schemas/lesson.schema.json`. */
export const lessonSchemas = {
  LessonTemplate,
  LessonTemplateStage,
  TutorAction,
  QuestionMoment,
  MicroTask,
  PublicMicroTask,
  Verdict,
  VerdictRegion,
  VerdictComment,
  HintLevel,
  LessonStatus,
  LessonViewState,
  LessonPlanStage,
  LessonStageStatus,
  LessonStepProgress,
  LessonCurrentTask,
  LessonHintProgress,
  LessonControl,
  LessonNow,
  LessonPause,
  LessonHistoryState,
  LessonSummaryStage,
  LessonSummary,
  LessonResumeRecord,
} satisfies Record<string, z.ZodType>;

export function lessonJsonSchemas(): Record<keyof typeof lessonSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof lessonSchemas, JsonSchema>;
  for (const name of Object.keys(lessonSchemas) as (keyof typeof lessonSchemas)[]) {
    out[name] = toJsonSchema(lessonSchemas[name]);
  }
  return out;
}

/** Learning schemas (`concepts.json`, `plan.json`, review items) exported as JSON Schema; committed as `schemas/learning.schema.json`. */
export const learningSchemas = {
  ConceptsFile,
  CoursePlanFile,
  PlanTopic,
  PlanLesson,
  PlanItem,
  PlanDeadlineLink,
  ConceptNode,
  ConceptEdge,
  ConceptMastery,
  MisconceptionRecord,
  ConceptState,
  Confidence,
  PlanItemStatus,
  ReviewFormat,
  ReviewItem,
} satisfies Record<string, z.ZodType>;

export function learningJsonSchemas(): Record<keyof typeof learningSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof learningSchemas, JsonSchema>;
  for (const name of Object.keys(learningSchemas) as (keyof typeof learningSchemas)[]) {
    out[name] = toJsonSchema(learningSchemas[name]);
  }
  return out;
}

/** Event bus schemas (7 pet events + service events) exported as JSON Schema; committed as `schemas/events.schema.json`. */
export const eventsSchemas = {
  TaskCorrectEvent,
  TaskWrongEvent,
  StuckEvent,
  HintUsedEvent,
  ConceptMasteredEvent,
  ConceptFadingEvent,
  LessonDoneEvent,
  PetEvent,
  SyncDoneEvent,
  LimitReachedEvent,
  LessonStageChangedEvent,
  PlanUpdatedEvent,
  MoodleReloginRequiredEvent,
  ConfigLoadFailedEvent,
  ServiceEvent,
  AppEvent,
} satisfies Record<string, z.ZodType>;

export function eventsJsonSchemas(): Record<keyof typeof eventsSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof eventsSchemas, JsonSchema>;
  for (const name of Object.keys(eventsSchemas) as (keyof typeof eventsSchemas)[]) {
    out[name] = toJsonSchema(eventsSchemas[name]);
  }
  return out;
}

export type IpcChannelJsonSchema =
  | {
      kind: 'invoke';
      description: string;
      request: JsonSchema;
      response: JsonSchema;
    }
  | {
      kind: 'push';
      description: string;
      request: JsonSchema;
      response: null;
    };

/** IPC channel registry exported as JSON Schema; committed as `schemas/ipc.schema.json`. */
export function ipcJsonSchemas(): Record<IpcChannelName, IpcChannelJsonSchema> {
  const out = {} as Record<IpcChannelName, IpcChannelJsonSchema>;
  for (const name of IPC_CHANNEL_NAMES) {
    const channel: IpcChannelDefinition = ipcChannels[name];
    if (channel.kind === 'invoke') {
      out[name] = {
        kind: 'invoke',
        description: channel.description,
        request: toJsonSchema(channel.request),
        response: toJsonSchema(channel.response),
      };
    } else {
      out[name] = {
        kind: 'push',
        description: channel.description,
        request: toJsonSchema(channel.request),
        response: null,
      };
    }
  }
  return out;
}

/** App config schemas exported as JSON Schema; committed as `schemas/config.schema.json`. */
export const configSchemas = {
  AppConfig,
  AppConfigPatch,
  RedactedAppConfig,
  ConfigLoadErrorReason,
  ConfigLoadErrorState,
  CourseConfig,
  CourseSource,
  ManualDeadlineConfig,
  ProvidersConfig,
  ProvidersConfigPatch,
  RedactedProvidersConfig,
  HotkeysConfig,
  ThemeMode,
  ClockTime,
  ThemeSchedule,
  TextScale,
  MotionPreference,
  PenColor,
  Backdrop,
  BoardConfig,
  ExternalToolsConfig,
  DataSourcesConfig,
  LearningConfig,
} satisfies Record<string, z.ZodType>;

export function configJsonSchemas(): Record<keyof typeof configSchemas, JsonSchema> {
  const out = {} as Record<keyof typeof configSchemas, JsonSchema>;
  for (const name of Object.keys(configSchemas) as (keyof typeof configSchemas)[]) {
    out[name] = toJsonSchema(configSchemas[name]);
  }
  return out;
}
