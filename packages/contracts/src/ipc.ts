// Typed main <-> renderer IPC contract for Electron preload (docs/SPEC.md, docs/TASKS.md section 2 & CONTRACT-02).
//
// Security and boundary rules enforced here:
// - Renderer must NOT send arbitrary images to the model: `agent:prompt` accepts ONLY
//   `RendererPromptBlock` (`type: "text"`). For "Check" on a `freehand` task, main requests the
//   answer-frame snapshot from the board (`board:command` `snapshotFrame`), attaches the single
//   PNG inside main, and sends it to the ACP session (CLAUDE.md).
// - Config returned to renderer (`config:get` / `config:update`) is always `RedactedAppConfig`;
//   secret-bearing fields (e.g. FRED API key) are never echoed back.
// - Main owns the event bus: renderer receives `app:event` push notifications and issues typed
//   commands via `invoke` channels — it cannot forge domain events like `concept_mastered`.
// - Channel registry maps every channel name -> `{ kind, description, request, response }`:
//   - For `invoke` channels: `request` is renderer -> main, `response` is main -> renderer.
//   - For `push` channels: `request` is the main -> renderer payload, `response` is `null`.
// - Scope is kept minimal to what M1 requires (see docs/adr/0010-events-ipc-config.md).
import { z } from 'zod';
import {
  AddElementInput,
  AddElementResult,
  AnnotateInput,
  AnnotateResult,
  AnswerValue,
  BoardElementId,
  FrameSnapshot,
  MicroTaskId,
  SnapshotFrameInput,
  UpdateElementInput,
  UpdateElementResult,
} from './board.js';
import {
  LessonBoardFlushedRequest,
  LessonBoardFlushedResponse,
  LessonBoardFlushPayload,
  LessonBoardLoadRequest,
  LessonBoardLoadResponse,
  LessonBoardSaveRequest,
  LessonBoardSaveResponse,
} from './board-save.js';
import {
  ChatCancelResponse,
  ChatConversationRequest,
  ChatEventPayload,
  ChatResetResponse,
  ChatSendRequest,
  ChatSendResponse,
} from './chat.js';
import { AppConfigPatch, RedactedAppConfig } from './config.js';
import {
  CourseArchiveRequest,
  CourseCreateRequest,
  CourseDeleteRequest,
  CourseDeleteResponse,
  CourseListRequest,
  CourseListResponse,
  CourseResponse,
  CourseUpdateRequest,
  MaterialListRequest,
  MaterialListResponse,
  MaterialResponse,
  MaterialUpdateRequest,
  SourceAddRequest,
  SourcePickRequest,
  SourcePickResponse,
  SourceRemoveRequest,
  SourceStatePayload,
  SourceSyncRequest,
  SourceSyncResponse,
  SourceUpdateRequest,
} from './course.js';
import {
  ImageDataRequest,
  ImageDataResponse,
  ImageSearchRequest,
  ImageSearchResponse,
  SeriesDataRequest,
  SeriesDataResponse,
} from './data.js';
import { AppEvent } from './events.js';
import { LessonHintRequest, LessonHintResponse } from './hint.js';
import {
  LessonListRequest,
  LessonListResponse,
  LessonOpenRequest,
  LessonOpenResponse,
} from './lesson-history.js';
import { Confidence } from './learning.js';
import { LessonId, LessonMode, LessonTemplateId, Verdict } from './lesson.js';
import {
  LessonContinueRequest,
  LessonContinueResponse,
  LessonFinishRequest,
  LessonFinishResponse,
  LessonLeaveTaskRequest,
  LessonLeaveTaskResponse,
  LessonNextRequest,
  LessonNextResponse,
  LessonResumeRequest,
  LessonResumeResponse,
  LessonSkipKnownRequest,
  LessonSkipKnownResponse,
} from './lesson-control.js';
import { IpcCorrelationId, LessonStartResponse } from './lesson-session.js';
import { LessonViewState } from './lesson-view.js';
import { CourseId } from './mcp.js';
import {
  MoodleCancelRequest,
  MoodleCoursesRequest,
  MoodleCoursesResponse,
  MoodlePasteLinkRequest,
  MoodleSignInRequest,
  MoodleSignOutRequest,
  MoodleState,
  MoodleStatusRequest,
} from './moodle.js';
import { AgentSessionEvent, PromptResult, StopReason } from './provider.js';
import { ToolsStatusRequest, ToolsStatusResponse } from './tools.js';
import { WindowTextScaleRequest, WindowTextScaleResponse } from './window.js';

// ---------------------------------------------------------------------------
// Limits and shared atoms
// ---------------------------------------------------------------------------

/** Maximum characters allowed in a single text prompt block from the renderer. */
export const MAX_RENDERER_PROMPT_TEXT_CHARS = 32_000;

// ---------------------------------------------------------------------------
// Agent channels (AGENT-01): push `agent:event`, invoke `agent:prompt` / `agent:cancel`
// ---------------------------------------------------------------------------

/**
 * Text-only prompt block accepted from the renderer over IPC.
 * Images are intentionally excluded: the answer-frame PNG for "Check" is fetched and attached
 * exclusively by main (CLAUDE.md: only the answer frame or explicit `get_slide_image` goes to
 * the model).
 */
export const RendererPromptBlock = z
  .strictObject({
    type: z.literal('text'),
    text: z.string().min(1).max(MAX_RENDERER_PROMPT_TEXT_CHARS),
  })
  .describe(
    'Text-only prompt block from renderer. Renderer cannot attach images; main attaches the answer-frame snapshot for "Check".',
  );
export type RendererPromptBlock = z.infer<typeof RendererPromptBlock>;

export const AgentEventPayload = z.strictObject({
  sessionId: IpcCorrelationId,
  event: AgentSessionEvent,
});
export type AgentEventPayload = z.infer<typeof AgentEventPayload>;

export const AGENT_TURN_KINDS = ['stage', 'chat', 'check'] as const;
export const AgentTurnKind = z.enum(AGENT_TURN_KINDS);
export type AgentTurnKind = z.infer<typeof AgentTurnKind>;

/** Emitted when a queued session turn starts (main -> renderer). */
export const AgentTurnStartedPayload = z.strictObject({
  sessionId: IpcCorrelationId,
  turnId: IpcCorrelationId,
  kind: AgentTurnKind,
  state: z.literal('started'),
});
export type AgentTurnStartedPayload = z.infer<typeof AgentTurnStartedPayload>;

/**
 * Emitted when a queued session turn finishes (main -> renderer).
 * `taskReady` tells the student whether the model has registered a micro-task and shown its
 * answer frame; it is allowed only on a finished turn of kind `"stage"`.
 */
export const AgentTurnFinishedPayload = z
  .strictObject({
    sessionId: IpcCorrelationId,
    turnId: IpcCorrelationId,
    kind: AgentTurnKind,
    state: z.literal('finished'),
    stopReason: StopReason,
    taskReady: z
      .boolean()
      .optional()
      .describe(
        'Whether the model registered a task and showed its answer frame. Allowed only on a finished turn of kind "stage".',
      ),
  })
  .superRefine((payload, ctx) => {
    if (payload.kind !== 'stage' && payload.taskReady !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'taskReady is allowed only on a finished turn of kind "stage"',
        path: ['taskReady'],
      });
    }
  });
export type AgentTurnFinishedPayload = z.infer<typeof AgentTurnFinishedPayload>;

/** Push payload for `agent:turn` (main -> renderer), discriminated by `state`. */
export const AgentTurnPayload = z.discriminatedUnion('state', [
  AgentTurnStartedPayload,
  AgentTurnFinishedPayload,
]);
export type AgentTurnPayload = z.infer<typeof AgentTurnPayload>;

export const AgentPromptRequest = z.strictObject({
  sessionId: IpcCorrelationId,
  blocks: z.array(RendererPromptBlock).min(1).max(20),
});
export type AgentPromptRequest = z.infer<typeof AgentPromptRequest>;

export const AgentCancelRequest = z.strictObject({
  sessionId: IpcCorrelationId,
});
export type AgentCancelRequest = z.infer<typeof AgentCancelRequest>;

export const AgentCancelResponse = z.strictObject({
  cancelled: z.boolean(),
});
export type AgentCancelResponse = z.infer<typeof AgentCancelResponse>;

// ---------------------------------------------------------------------------
// Config channels (SHELL-02, UI-05)
// ---------------------------------------------------------------------------

export const ConfigGetRequest = z.strictObject({});
export type ConfigGetRequest = z.infer<typeof ConfigGetRequest>;

export const ConfigUpdateRequest = z.strictObject({
  patch: AppConfigPatch,
});
export type ConfigUpdateRequest = z.infer<typeof ConfigUpdateRequest>;

// ---------------------------------------------------------------------------
// Board proxy channels (AGENT-03: main/MCP -> renderer <Board/> -> main)
// ---------------------------------------------------------------------------

/** `BoardApi` operation proxied from main (MCP server) to renderer `<Board/>`. */
export const BoardCommand = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('add'), input: AddElementInput }),
  z.strictObject({ method: z.literal('update'), input: UpdateElementInput }),
  z.strictObject({ method: z.literal('annotate'), input: AnnotateInput }),
  z.strictObject({ method: z.literal('snapshotFrame'), input: SnapshotFrameInput }),
]);
export type BoardCommand = z.infer<typeof BoardCommand>;

/**
 * Payload pushed from main to renderer on `board:command`.
 *
 * `expiresAt` is an optional positive integer (epoch milliseconds). Main sets it when dispatching
 * a command, and the renderer must not start a command whose `expiresAt` has passed. It is
 * optional because the MCP bridge uses the same schema before main stamps the deadline.
 */
export const BoardCommandPushPayload = z.strictObject({
  requestId: IpcCorrelationId,
  command: BoardCommand,
  expiresAt: z
    .int()
    .min(1)
    .optional()
    .describe(
      'Optional deadline in epoch milliseconds (positive integer). Main sets it; the renderer must not start a command whose expiresAt has passed. Optional because the MCP bridge uses the same schema.',
    ),
});
export type BoardCommandPushPayload = z.infer<typeof BoardCommandPushPayload>;

export const BoardCommandOutput = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('add'), output: AddElementResult }),
  z.strictObject({ method: z.literal('update'), output: UpdateElementResult }),
  z.strictObject({ method: z.literal('annotate'), output: AnnotateResult }),
  z.strictObject({ method: z.literal('snapshotFrame'), output: FrameSnapshot }),
]);
export type BoardCommandOutput = z.infer<typeof BoardCommandOutput>;

/**
 * Structured error returned for a proxied `BoardApi` command.
 * `'timeout'` means main gave up waiting (or the command expired before start); the state of the
 * board is unknown.
 */
export const BoardCommandError = z.strictObject({
  code: z.enum(['invalid_input', 'not_found', 'forbidden', 'internal', 'timeout']),
  message: z.string().trim().min(1).max(1000),
});
export type BoardCommandError = z.infer<typeof BoardCommandError>;

export const BoardCommandResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), data: BoardCommandOutput }),
  z.strictObject({ ok: z.literal(false), error: BoardCommandError }),
]);
export type BoardCommandResult = z.infer<typeof BoardCommandResult>;

export const BoardCommandResultRequest = z.strictObject({
  requestId: IpcCorrelationId,
  result: BoardCommandResult,
});
export type BoardCommandResultRequest = z.infer<typeof BoardCommandResultRequest>;

export const BoardCommandResultResponse = z.strictObject({
  accepted: z.boolean(),
});
export type BoardCommandResultResponse = z.infer<typeof BoardCommandResultResponse>;

// ---------------------------------------------------------------------------
// Lesson channels (M1 vertical slice: start, stop, check, verdict)
// ---------------------------------------------------------------------------

export const LessonStartRequest = z.strictObject({
  courseId: CourseId,
  templateId: LessonTemplateId.optional(),
  mode: LessonMode.optional(),
  title: z.string().trim().min(1).max(300).optional(),
});
export type LessonStartRequest = z.infer<typeof LessonStartRequest>;

export const LessonStopRequest = z.strictObject({
  lessonId: LessonId,
});
export type LessonStopRequest = z.infer<typeof LessonStopRequest>;

export const LessonStopResponse = z.strictObject({
  saved: z.boolean(),
});
export type LessonStopResponse = z.infer<typeof LessonStopResponse>;

/**
 * Sent after the student presses "Check" (chat button or hotkey) and then picks a confidence
 * level in the chat: that click submits. `taskId` and `frameId` come from `lesson:state.task`;
 * a request about an older task is refused with `task_mismatch` / `frame_mismatch`.
 * Main checks structured answers locally with `checkers`; for `freehand`, main fetches the
 * single answer-frame PNG via `board:command (snapshotFrame)` and sends it to the model.
 */
export const LessonCheckRequest = z.strictObject({
  lessonId: LessonId,
  taskId: MicroTaskId,
  frameId: BoardElementId,
  confidence: Confidence,
  answer: AnswerValue.nullable(),
});
export type LessonCheckRequest = z.infer<typeof LessonCheckRequest>;

export const LessonCheckResponse = z.strictObject({
  verdict: Verdict,
});
export type LessonCheckResponse = z.infer<typeof LessonCheckResponse>;

export const LessonVerdictPayload = z.strictObject({
  lessonId: LessonId,
  verdict: Verdict,
});
export type LessonVerdictPayload = z.infer<typeof LessonVerdictPayload>;

// ---------------------------------------------------------------------------
// Channel registry for typed preload (channel -> { kind, description, request, response })
// ---------------------------------------------------------------------------

export type IpcInvokeChannelDefinition = {
  readonly kind: 'invoke';
  readonly description: string;
  readonly request: z.ZodType;
  readonly response: z.ZodType;
};

export type IpcPushChannelDefinition = {
  readonly kind: 'push';
  readonly description: string;
  readonly request: z.ZodType;
  readonly response: null;
};

export type IpcChannelDefinition = IpcInvokeChannelDefinition | IpcPushChannelDefinition;

/**
 * Minimal M1 IPC channel registry mapping channel name to `{ kind, description, request, response }`.
 * Used by Electron main, preload, and renderer to stay strictly typed and zod-validated.
 */
export const ipcChannels = {
  'config:get': {
    kind: 'invoke',
    description:
      'Read current app configuration with secret-bearing fields stripped, plus optional loadError state when defaults are in use.',
    request: ConfigGetRequest,
    response: RedactedAppConfig,
  },
  'config:update': {
    kind: 'invoke',
    description:
      'Validate and apply a partial config patch; secret-bearing fields are persisted outside the repo.',
    request: ConfigUpdateRequest,
    response: RedactedAppConfig,
  },
  'app:event': {
    kind: 'push',
    description:
      'Relay events from the main event bus (7 pet events + service events) to renderer.',
    request: AppEvent,
    response: null,
  },
  'agent:event': {
    kind: 'push',
    description: 'Stream live ACP session events from main to renderer (AGENT-01).',
    request: AgentEventPayload,
    response: null,
  },
  'agent:turn': {
    kind: 'push',
    description:
      'Notify renderer when a queued session turn (stage, chat, or check) starts or finishes; finished stage turns optionally include taskReady.',
    request: AgentTurnPayload,
    response: null,
  },
  'agent:prompt': {
    kind: 'invoke',
    description:
      'Send text-only chat prompt blocks to an active ACP session. Images are rejected here; main attaches the answer-frame PNG for "Check".',
    request: AgentPromptRequest,
    response: PromptResult,
  },
  'agent:cancel': {
    kind: 'invoke',
    description: 'Cooperatively cancel the current turn of an active ACP session.',
    request: AgentCancelRequest,
    response: AgentCancelResponse,
  },
  'board:command': {
    kind: 'push',
    description: 'Proxy a BoardApi operation from main (MCP server) to renderer <Board/>.',
    request: BoardCommandPushPayload,
    response: null,
  },
  'board:command-result': {
    kind: 'invoke',
    description: 'Return the result or validation error of a proxied BoardApi command to main.',
    request: BoardCommandResultRequest,
    response: BoardCommandResultResponse,
  },
  'chat:send': {
    kind: 'invoke',
    description:
      'Send a text message of the course chat outside a lesson; the first one opens the conversation.',
    request: ChatSendRequest,
    response: ChatSendResponse,
  },
  'chat:reset': {
    kind: 'invoke',
    description: 'Close a course chat conversation ("new conversation").',
    request: ChatConversationRequest,
    response: ChatResetResponse,
  },
  'chat:cancel': {
    kind: 'invoke',
    description: 'Stop the answer being written in a course chat conversation.',
    request: ChatConversationRequest,
    response: ChatCancelResponse,
  },
  'chat:event': {
    kind: 'push',
    description: 'Text, end of turn with file references, or closing of a course chat.',
    request: ChatEventPayload,
    response: null,
  },
  'lesson:start': {
    kind: 'invoke',
    description: 'Start a lesson for a configured course and open its ACP session (M1).',
    request: LessonStartRequest,
    response: LessonStartResponse,
  },
  'lesson:stop': {
    kind: 'invoke',
    description: 'Stop and save the active lesson.',
    request: LessonStopRequest,
    response: LessonStopResponse,
  },
  'lesson:check': {
    kind: 'invoke',
    description:
      'Submit an answer for checking. Structured answers are checked by code; freehand snapshots are attached by main.',
    request: LessonCheckRequest,
    response: LessonCheckResponse,
  },
  'lesson:hint': {
    kind: 'invoke',
    description:
      'Open the next hint of the current task. Levels open one by one; no reference answer or rubric.',
    request: LessonHintRequest,
    response: LessonHintResponse,
  },
  'lesson:leave-task': {
    kind: 'invoke',
    description:
      'Give up the current task after an attempt: returns its solution, and the task is never passed.',
    request: LessonLeaveTaskRequest,
    response: LessonLeaveTaskResponse,
  },
  'lesson:next': {
    kind: 'invoke',
    description: 'The student has read the step or the solution: the tutor goes on.',
    request: LessonNextRequest,
    response: LessonNextResponse,
  },
  'lesson:skip-known': {
    kind: 'invoke',
    description: 'Skip the explanation of the current step and go straight to its task.',
    request: LessonSkipKnownRequest,
    response: LessonSkipKnownResponse,
  },
  'lesson:finish': {
    kind: 'invoke',
    description:
      'Finish the lesson early with a short summary; what was done is counted. lesson:stop ends it without a summary or a model turn, and it can be resumed.',
    request: LessonFinishRequest,
    response: LessonFinishResponse,
  },
  'lesson:resume': {
    kind: 'invoke',
    description:
      'Open an interrupted lesson at the same stage and task. Starts no model turn by itself.',
    request: LessonResumeRequest,
    response: LessonResumeResponse,
  },
  'lesson:continue': {
    kind: 'invoke',
    description:
      'The student lets the paused tutor go on, or tries again after a lost connection. Never sent automatically.',
    request: LessonContinueRequest,
    response: LessonContinueResponse,
  },
  'lesson:list': {
    kind: 'invoke',
    description: 'Lessons of a course, newest first.',
    request: LessonListRequest,
    response: LessonListResponse,
  },
  'lesson:open': {
    kind: 'invoke',
    description:
      'Read-only summary of one lesson with a small picture of its board; never file paths.',
    request: LessonOpenRequest,
    response: LessonOpenResponse,
  },
  'lesson:board-save': {
    kind: 'invoke',
    description:
      'Write the board of a lesson. Saves of one lesson are written in the order they were sent, so an older one never replaces a newer one.',
    request: LessonBoardSaveRequest,
    response: LessonBoardSaveResponse,
  },
  'lesson:board-load': {
    kind: 'invoke',
    description: 'Read the saved board of a lesson or its previous copy; never file paths.',
    request: LessonBoardLoadRequest,
    response: LessonBoardLoadResponse,
  },
  'lesson:board-flush': {
    kind: 'push',
    description:
      'The window is closing: save the board if it has unsaved changes, then always answer with lesson:board-flushed.',
    request: LessonBoardFlushPayload,
    response: null,
  },
  'lesson:board-flushed': {
    kind: 'invoke',
    description: 'The answer to lesson:board-flush, sent after the save has settled.',
    request: LessonBoardFlushedRequest,
    response: LessonBoardFlushedResponse,
  },
  'lesson:state': {
    kind: 'push',
    description:
      'Full lesson screen snapshot: plan stages, step of the current stage, the task "Check" is about and its hint step. No reference answers, hint texts or rubrics.',
    request: LessonViewState,
    response: null,
  },
  'lesson:verdict': {
    kind: 'push',
    description: 'Push a grading verdict to the board overlay (including from MCP submit_verdict).',
    request: LessonVerdictPayload,
    response: null,
  },
  'course:list': {
    kind: 'invoke',
    description: 'List courses with sources, sync state and deadlines; no file system paths.',
    request: CourseListRequest,
    response: CourseListResponse,
  },
  'course:create': {
    kind: 'invoke',
    description: 'Create a course from its name; main makes the id.',
    request: CourseCreateRequest,
    response: CourseResponse,
  },
  'course:update': {
    kind: 'invoke',
    description: 'Change title, colour, plant, syllabus or manual deadlines of a course.',
    request: CourseUpdateRequest,
    response: CourseResponse,
  },
  'course:archive': {
    kind: 'invoke',
    description: 'Archive a course or bring it back; data stays.',
    request: CourseArchiveRequest,
    response: CourseResponse,
  },
  'course:delete': {
    kind: 'invoke',
    description:
      'Delete a course and its DB data; keepFiles chooses whether library files stay or go to trash.',
    request: CourseDeleteRequest,
    response: CourseDeleteResponse,
  },
  'source:pick': {
    kind: 'invoke',
    description: 'Open the system dialog for a folder or files; returns grants, never paths.',
    request: SourcePickRequest,
    response: SourcePickResponse,
  },
  'source:add': {
    kind: 'invoke',
    description: 'Add a Moodle course, granted folder or files, or a link to a course.',
    request: SourceAddRequest,
    response: CourseResponse,
  },
  'source:update': {
    kind: 'invoke',
    description: 'Turn autosync of a source on or off.',
    request: SourceUpdateRequest,
    response: CourseResponse,
  },
  'source:remove': {
    kind: 'invoke',
    description: 'Disconnect a source and keep or delete its copies in the library.',
    request: SourceRemoveRequest,
    response: CourseResponse,
  },
  'source:sync': {
    kind: 'invoke',
    description: 'Queue a sync of some or all sources of a course. Never calls the model.',
    request: SourceSyncRequest,
    response: SourceSyncResponse,
  },
  'source:state': {
    kind: 'push',
    description: 'Sync state and report of one source.',
    request: SourceStatePayload,
    response: null,
  },
  'material:list': {
    kind: 'invoke',
    description: 'List the materials of a course with kind and hidden flag.',
    request: MaterialListRequest,
    response: MaterialListResponse,
  },
  'material:update': {
    kind: 'invoke',
    description: 'Change the kind of a material or hide it.',
    request: MaterialUpdateRequest,
    response: MaterialResponse,
  },
  'moodle:status': {
    kind: 'invoke',
    description: 'Moodle account and sign-in state. Local only: the site is not asked.',
    request: MoodleStatusRequest,
    response: MoodleState,
  },
  'moodle:sign-in': {
    kind: 'invoke',
    description: 'Open the Moodle sign-in page in the ordinary browser and wait for its link.',
    request: MoodleSignInRequest,
    response: MoodleState,
  },
  'moodle:paste-link': {
    kind: 'invoke',
    description:
      'Main reads the sign-in link from the system clipboard. The link never enters the page.',
    request: MoodlePasteLinkRequest,
    response: MoodleState,
  },
  'moodle:cancel': {
    kind: 'invoke',
    description: 'Stop waiting for the sign-in link.',
    request: MoodleCancelRequest,
    response: MoodleState,
  },
  'moodle:sign-out': {
    kind: 'invoke',
    description: 'Disconnect Moodle: erase the token. Courses and files stay.',
    request: MoodleSignOutRequest,
    response: MoodleState,
  },
  'moodle:state': {
    kind: 'push',
    description: 'Moodle account and sign-in state after a change; never a token or a link.',
    request: MoodleState,
    response: null,
  },
  'moodle:courses': {
    kind: 'invoke',
    description: 'Ask Moodle for the courses of the student, for the course wizard.',
    request: MoodleCoursesRequest,
    response: MoodleCoursesResponse,
  },
  'data:series': {
    kind: 'invoke',
    description:
      'Real numbers of a series from World Bank, FRED or NBU; main fetches or takes a cached copy.',
    request: SeriesDataRequest,
    response: SeriesDataResponse,
  },
  'data:image-search': {
    kind: 'invoke',
    description: 'Find freely licensed images on Wikimedia Commons.',
    request: ImageSearchRequest,
    response: ImageSearchResponse,
  },
  'data:image': {
    kind: 'invoke',
    description: 'Load one found image by the id main gave it.',
    request: ImageDataRequest,
    response: ImageDataResponse,
  },
  'tools:status': {
    kind: 'invoke',
    description:
      'Check yt-dlp, LibreOffice and the agent CLIs on this computer. Local only: no network, no model, agent CLIs are not started; no file system paths.',
    request: ToolsStatusRequest,
    response: ToolsStatusResponse,
  },
  'window:text-scale': {
    kind: 'invoke',
    description:
      'How much the text size of the system enlarges the page; the page cannot tell it from the screen scale.',
    request: WindowTextScaleRequest,
    response: WindowTextScaleResponse,
  },
} as const satisfies Record<string, IpcChannelDefinition>;

export type IpcChannelName = keyof typeof ipcChannels;

export const IPC_CHANNEL_NAMES = Object.keys(ipcChannels) as IpcChannelName[];

export type IpcInvokeChannelName = {
  [C in IpcChannelName]: (typeof ipcChannels)[C]['kind'] extends 'invoke' ? C : never;
}[IpcChannelName];

export type IpcPushChannelName = {
  [C in IpcChannelName]: (typeof ipcChannels)[C]['kind'] extends 'push' ? C : never;
}[IpcChannelName];

export type IpcRequest<C extends IpcChannelName> = z.output<(typeof ipcChannels)[C]['request']>;
export type IpcResponse<C extends IpcInvokeChannelName> = z.output<
  (typeof ipcChannels)[C]['response']
>;

// ---------------------------------------------------------------------------
// Boundary validation helpers
// ---------------------------------------------------------------------------

export type IpcValidationIssue = {
  path: string;
  message: string;
};

export type IpcParseError = {
  code: 'unknown_channel' | 'not_invoke_channel' | 'invalid_request' | 'invalid_response';
  channel: string;
  message: string;
  issues: IpcValidationIssue[];
};

export type IpcParseResult<T> = { ok: true; data: T } | { ok: false; error: IpcParseError };

/** Type guard checking own-property membership in `ipcChannels` (rejects prototype keys). */
export function isIpcChannelName(name: string): name is IpcChannelName {
  return Object.prototype.hasOwnProperty.call(ipcChannels, name);
}

/** Validates an invoke request or push payload against the channel's zod schema. */
export function parseIpcRequest<C extends IpcChannelName>(
  channel: C,
  raw: unknown,
): IpcParseResult<IpcRequest<C>>;
export function parseIpcRequest(
  channel: string,
  raw: unknown,
): IpcParseResult<IpcRequest<IpcChannelName>>;
export function parseIpcRequest(
  channel: string,
  raw: unknown,
): IpcParseResult<IpcRequest<IpcChannelName>> {
  if (!isIpcChannelName(channel)) {
    return {
      ok: false,
      error: {
        code: 'unknown_channel',
        channel,
        message: `Unknown IPC channel "${channel}"`,
        issues: [],
      },
    };
  }
  const schema: z.ZodType = ipcChannels[channel].request;
  const result = schema.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        channel,
        message: `Invalid payload for IPC channel "${channel}"`,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
    };
  }
  return { ok: true, data: result.data as IpcRequest<IpcChannelName> };
}

/** Validates an invoke response against the channel's zod schema. */
export function parseIpcResponse<C extends IpcInvokeChannelName>(
  channel: C,
  raw: unknown,
): IpcParseResult<IpcResponse<C>>;
export function parseIpcResponse(
  channel: string,
  raw: unknown,
): IpcParseResult<IpcResponse<IpcInvokeChannelName>>;
export function parseIpcResponse(
  channel: string,
  raw: unknown,
): IpcParseResult<IpcResponse<IpcInvokeChannelName>> {
  if (!isIpcChannelName(channel)) {
    return {
      ok: false,
      error: {
        code: 'unknown_channel',
        channel,
        message: `Unknown IPC channel "${channel}"`,
        issues: [],
      },
    };
  }
  const def: IpcChannelDefinition = ipcChannels[channel];
  if (def.kind !== 'invoke') {
    return {
      ok: false,
      error: {
        code: 'not_invoke_channel',
        channel,
        message: `IPC channel "${channel}" is a push channel and has no response schema`,
        issues: [],
      },
    };
  }
  const result = def.response.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        channel,
        message: `Invalid response for IPC channel "${channel}"`,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      },
    };
  }
  return { ok: true, data: result.data as IpcResponse<IpcInvokeChannelName> };
}
