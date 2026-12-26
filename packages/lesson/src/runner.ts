// Lesson runner (LESSON-01, updated for CONTRACT-08 in LESSON-07, check lifecycle in LESSON-08).
//
// Flow: runStage() sends the stage prompt (system prompt only on the first turn) to the agent
// session; before drawing an answer frame or registering a task, main asks preflightToolCall()
// (read-only). After executing the tool, the app's MCP host reports validated tool results via
// reportToolResult(). When an answer frame and its micro-task are matched (in either order), the
// runner waits for the student's answer (phase `awaiting_answer`). submitAnswer() checks
// number/direction/choice with @tutor/checkers; freehand starts an active model check (phase
// `needs_model`). acceptVerdict() completes the check (`checked`); cancelActiveCheck() /
// failActiveCheck() return to `awaiting_answer` without incrementing attempts. After `partial` or
// `wrong`, the same task may be submitted again until `correct`.
//
// Trust & leakage boundary (docs/adr/0014-micro-task-registration.md):
// - reportToolResult() MUST be called only by the app's own MCP host after zod validation of
//   tool input and output — NEVER from ACP `tool_call` / `tool_call_update` events, display
//   titles, or agent text.
// - Full `MicroTask` objects (expectedAnswer, tolerance, hints, rubric) stay private inside the
//   runner. getState() (meant for IPC/renderer) exposes only `PublicMicroTask` (via
//   `toPublicMicroTask`) and `PublicCheckResult` (via `toPublicCheckResult`, omits `rubric`).
// - submitAnswer() returns the internal `CheckResult` (including `rubric` for main/model grading
//   of freehand tasks). Never send it directly to renderer or logs; project with
//   `toPublicCheckResult()` or read `getState().lastCheck`.
// - Error messages and rejection outcomes never echo raw task contents or validation inputs.
import { checkAnswer, normalizeUnit } from '@tutor/checkers';
import type { CheckResult, CodeVerdictResult, NeedsModelResult } from '@tutor/checkers';
import {
  AnswerValue,
  SubmitVerdictInput,
  Verdict,
  parseToolInput,
  parseToolResultReport,
  toPublicMicroTask,
} from '@tutor/contracts';
import type {
  AgentSession,
  AnswerFramePrimitive,
  BoardElementId,
  CheckType,
  ChoiceOption,
  HintLevel,
  LessonId,
  LessonTemplate,
  LessonTemplateStage,
  McpToolInput,
  MicroTask,
  MicroTaskId,
  PromptResult,
  PublicMicroTask,
  StageId,
  ToolResultReport,
} from '@tutor/contracts';
import { buildStagePrompt, buildSystemPrompt } from './prompts.js';
import type { LessonPromptContext, TutorPromptTexts } from './prompts.js';

export type LessonPhase =
  'idle' | 'agent_turn' | 'awaiting_answer' | 'checked' | 'needs_model' | 'stalled' | 'failed';

export type StallReason = 'no_answer_frame' | 'task_not_registered' | 'task_frame_mismatch';

/** Tools checked by `preflightToolCall()` before main registers a task or draws an answer frame. */
export type PreflightToolName = 'lesson_set_micro_task' | 'board_add_answer_frame';

/** Typed refusal codes returned by `preflightToolCall()` without mutating runner state. */
export type ToolPreflightRejectionCode =
  | 'invalid_input'
  | 'no_active_turn'
  | 'lesson_mismatch'
  | 'task_already_submitted'
  | 'stage_task_already_set'
  | 'task_not_registered'
  | 'task_frame_mismatch';

export type ToolPreflightOutcome =
  | { readonly accepted: true }
  | {
      readonly accepted: false;
      readonly code: ToolPreflightRejectionCode;
      readonly message: string;
    };

/**
 * Rejection codes returned by `reportToolResult()` so the MCP host can turn rejections into
 * safe tool errors without exposing task contents.
 */
export type ToolReportRejectionCode =
  | 'invalid_report'
  | 'no_active_turn'
  | 'lesson_mismatch'
  | 'task_already_submitted'
  | 'stage_task_already_set'
  | 'task_frame_mismatch';

/**
 * Outcome returned by `reportToolResult()`.
 *
 * Note on `task_frame_mismatch`: this rejection is returned **after** the runner has already
 * updated state (recorded the task or answer frame and set `activeTask: null` with
 * `stallReason: 'task_frame_mismatch'`). It only happens before a complete pair exists; the host
 * should tell the model to fix the mismatched field, not to repeat the same call blindly.
 *
 * Note on `stage_task_already_set`: returned **without** mutating state so the first complete
 * checkable pair remains intact.
 */
export type ToolReportOutcome =
  | { readonly accepted: true }
  | {
      readonly accepted: false;
      readonly code: ToolReportRejectionCode;
      readonly message: string;
    };

/** Typed refusal codes returned by `acceptVerdict()`. */
export type VerdictRejectionCode =
  'invalid_verdict' | 'no_active_check' | 'verdict_mismatch' | 'verdict_already_submitted';

export type VerdictOutcome =
  | { readonly accepted: true; readonly verdict: Verdict }
  | {
      readonly accepted: false;
      readonly code: VerdictRejectionCode;
      readonly message: string;
    };

export type EndCheckReason = 'cancelled' | 'failed' | 'no_verdict';

export type EndCheckOutcome =
  | {
      readonly ended: true;
      readonly reason: EndCheckReason;
      readonly state: LessonRunnerState;
    }
  | {
      readonly ended: false;
      readonly code: 'no_active_check';
      readonly message: string;
    };

export type LessonRunnerErrorCode =
  'check_in_progress' | 'task_already_correct' | 'cannot_submit' | 'invalid_answer';

/** Typed error thrown when `submitAnswer()` fails due to runner lifecycle or invalid answer. */
export class LessonRunnerError extends Error {
  override readonly name = 'LessonRunnerError';
  constructor(
    readonly code: LessonRunnerErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Student-safe `needs_model` projection: omits model-only `rubric`. */
export type PublicNeedsModelResult = Omit<NeedsModelResult, 'rubric'>;

/** Student-safe check result stored in public runner state (never carries `rubric`). */
export type PublicCheckResult = CodeVerdictResult | PublicNeedsModelResult;

export interface AnswerFrameRef {
  readonly frameId: BoardElementId;
  readonly taskId: MicroTaskId;
  readonly check: CheckType;
}

/**
 * Public runner state safe for IPC/renderer. Contains only `PublicMicroTask` and
 * `PublicCheckResult` — never `expectedAnswer`, `tolerance`, `hints`, or `rubric`.
 */
export interface LessonRunnerState {
  readonly phase: LessonPhase;
  readonly stageId: StageId | null;
  readonly activeFrameId: BoardElementId | null;
  readonly answerFrame: AnswerFrameRef | null;
  readonly activeTask: PublicMicroTask | null;
  readonly hintLevel: HintLevel;
  /** Number of checks on the current task that produced a verdict (0 before the first verdict). */
  readonly attempt: number;
  readonly stallReason: StallReason | null;
  readonly stopReason: PromptResult['stopReason'] | null;
  /** Names of this lesson's MCP tools the agent called during the current stage. */
  readonly toolsCalled: readonly string[];
  /** Tool calls that were not from our MCP server (should be impossible under permission policy). */
  readonly foreignToolCalls: number;
  readonly lastCheck: PublicCheckResult | null;
}

export interface LessonRunnerOptions {
  readonly session: AgentSession;
  readonly template: LessonTemplate;
  /** Also fixes the tutor language of the lesson, for code verdicts too. */
  readonly prompts: TutorPromptTexts;
  readonly context: LessonPromptContext;
  /** Name under which our MCP server is registered in the session (from app config). */
  readonly mcpServerName: string;
  /** Optional lesson id used to reject `lesson_set_micro_task` reports targeting another lesson. */
  readonly lessonId?: LessonId;
}

interface ActiveModelCheck {
  readonly taskId: MicroTaskId;
  readonly frameId: BoardElementId;
}

type TaskFrameMismatchField = 'check' | 'unit' | 'directions' | 'options';

const ADD_ANSWER_FRAME = 'board_add_answer_frame';
const ADD_FRAME = 'board_add_frame';
const SET_MICRO_TASK = 'lesson_set_micro_task';

const ACCEPTED: ToolReportOutcome = { accepted: true };
const PREFLIGHT_ACCEPTED: ToolPreflightOutcome = { accepted: true };

const HINT_RANK: Readonly<Record<HintLevel, number>> = {
  none: 0,
  hint: 1,
  direction: 2,
  solved_step: 3,
};

const STAGE_TASK_ALREADY_SET_MESSAGE =
  'This stage already has a registered micro-task and answer frame. Stop now and wait for the student to answer; do not register another task or add another answer frame.';

const MISMATCH_MESSAGES: Readonly<Record<TaskFrameMismatchField, string>> = {
  check: 'Answer frame field "check" does not match the registered micro-task.',
  unit: 'Answer frame field "unit" does not match the registered micro-task.',
  directions: 'Answer frame field "directions" does not match the registered micro-task.',
  options: 'Answer frame field "options" does not match the registered micro-task.',
};

function preflightReject(code: ToolPreflightRejectionCode, message: string): ToolPreflightOutcome {
  return { accepted: false, code, message };
}

function reject(code: ToolReportRejectionCode, message: string): ToolReportOutcome {
  return { accepted: false, code, message };
}

function rejectVerdict(code: VerdictRejectionCode, message: string): VerdictOutcome {
  return { accepted: false, code, message };
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== a.length) return false;
  const seen = new Set<string>();
  for (const item of b) {
    if (seen.has(item) || !setA.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function sameOptions(a: readonly ChoiceOption[], b: readonly ChoiceOption[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map<string, string>();
  for (const option of a) {
    if (byId.has(option.id)) return false;
    byId.set(option.id, option.label);
  }
  const seen = new Set<string>();
  for (const option of b) {
    if (seen.has(option.id) || byId.get(option.id) !== option.label) return false;
    seen.add(option.id);
  }
  return true;
}

function sameUnit(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return normalizeUnit(a) === normalizeUnit(b);
}

/**
 * Compares a registered micro-task against an answer-frame element.
 * Order of `directions` and `options` is not significant; options match by both `id` and `label`.
 * Numeric units are compared via `normalizeUnit` from `@tutor/checkers` (absent differs from
 * present, case-sensitive).
 * Returns the first mismatched field name, or `null` when compatible.
 */
function compareTaskAndAnswerFrame(
  task: MicroTask,
  element: AnswerFramePrimitive,
): TaskFrameMismatchField | null {
  if (task.check !== element.check) return 'check';
  switch (task.check) {
    case 'number':
      if (element.check !== 'number') return 'check';
      return sameUnit(task.unit, element.unit) ? null : 'unit';
    case 'direction':
      if (element.check !== 'direction') return 'check';
      return sameStringSet(task.directions, element.directions) ? null : 'directions';
    case 'choice':
      if (element.check !== 'choice') return 'check';
      return sameOptions(task.options, element.options) ? null : 'options';
    case 'freehand':
      return null;
  }
}

/**
 * Whether an abnormal stage stop reason leaves an already complete task/frame pair answerable.
 * Code-checked tasks need no model, and `stopReason` stays recorded on the state for the host.
 */
function keepsReadyTaskAwaiting(stopReason: PromptResult['stopReason']): boolean {
  switch (stopReason) {
    case 'cancelled':
    case 'timeout':
    case 'limit_reached':
    case 'max_tokens':
    case 'error':
    case 'killed':
      return true;
    case 'end_turn':
      return false;
  }
}

function validateSubmittedAnswer(
  task: MicroTask,
  answer: AnswerValue | null | undefined,
): AnswerValue | undefined {
  if (task.check === 'freehand') {
    if (answer !== undefined && answer !== null) {
      throw new LessonRunnerError(
        'invalid_answer',
        'Freehand task does not accept a structured answer.',
      );
    }
    return undefined;
  }
  if (answer === undefined || answer === null) {
    throw new LessonRunnerError('invalid_answer', 'An answer is required for this task.');
  }
  const parsedAnswer = AnswerValue.safeParse(answer);
  if (!parsedAnswer.success) {
    throw new LessonRunnerError('invalid_answer', 'Invalid answer format for this task.');
  }
  if (parsedAnswer.data.check !== task.check) {
    throw new LessonRunnerError(
      'invalid_answer',
      `Answer type "${parsedAnswer.data.check}" does not match task type "${task.check}".`,
    );
  }
  return parsedAnswer.data;
}

function toPublicTask(task: MicroTask): PublicMicroTask {
  try {
    return toPublicMicroTask(task);
  } catch {
    throw new Error('Failed to project micro-task to public form.');
  }
}

function toPublicVerdict(verdict: Verdict): Verdict {
  return {
    taskId: verdict.taskId,
    status: verdict.status,
    summary: verdict.summary,
    checkedBy: verdict.checkedBy,
    ...(verdict.frameId !== undefined ? { frameId: verdict.frameId } : {}),
    ...(verdict.comments !== undefined
      ? {
          comments: verdict.comments.map((comment) => ({
            text: comment.text,
            ...(comment.targetId !== undefined ? { targetId: comment.targetId } : {}),
            ...(comment.region !== undefined
              ? {
                  region: {
                    x: comment.region.x,
                    y: comment.region.y,
                    width: comment.region.width,
                    height: comment.region.height,
                  },
                }
              : {}),
          })),
        }
      : {}),
    ...(verdict.nextHintAvailable !== undefined
      ? { nextHintAvailable: verdict.nextHintAvailable }
      : {}),
  };
}

/**
 * Strict-allowlist projection from an internal `CheckResult` to a student-safe
 * `PublicCheckResult`. Never uses rest/spread so `rubric` or future private fields cannot leak.
 */
export function toPublicCheckResult(result: CheckResult): PublicCheckResult {
  if (result.kind === 'verdict') {
    return { kind: 'verdict', verdict: toPublicVerdict(result.verdict) };
  }
  return {
    kind: 'needs_model',
    taskId: result.taskId,
    check: result.check,
    reason: result.reason,
    ...(result.frameId !== undefined ? { frameId: result.frameId } : {}),
  };
}

export class LessonRunner {
  readonly #opts: LessonRunnerOptions;
  /** Private tasks for the current stage (keeps expectedAnswer, tolerance, hints, rubric private). */
  readonly #stageTasks = new Map<string, MicroTask>();
  /** Task ids whose answer has already been submitted in this lesson (cannot be re-registered). */
  readonly #submittedTaskIds = new Set<string>();
  /** Count of checks that produced a verdict, keyed by task id. */
  readonly #attemptsByTask = new Map<string, number>();
  /** Full validated element of the current stage's answer frame (for full field comparison). */
  #answerFrameElement: AnswerFramePrimitive | null = null;
  /** Active freehand model check awaiting a verdict, if any. */
  #activeCheck: ActiveModelCheck | null = null;
  /** Last check that already accepted a verdict (so duplicates return `verdict_already_submitted`). */
  #acceptedVerdictForCheck: ActiveModelCheck | null = null;
  /** Previous public `lastCheck` restored when a retry check is cancelled or fails without verdict. */
  #previousLastCheck: PublicCheckResult | null = null;
  #systemSent = false;
  #state: LessonRunnerState = {
    phase: 'idle',
    stageId: null,
    activeFrameId: null,
    answerFrame: null,
    activeTask: null,
    hintLevel: 'none',
    attempt: 0,
    stallReason: null,
    stopReason: null,
    toolsCalled: [],
    foreignToolCalls: 0,
    lastCheck: null,
  };

  constructor(options: LessonRunnerOptions) {
    this.#opts = options;
  }

  getState(): LessonRunnerState {
    return this.#state;
  }

  #patch(patch: Partial<LessonRunnerState>): void {
    this.#state = { ...this.#state, ...patch };
  }

  #incrementAttempt(taskId: string): number {
    const next = (this.#attemptsByTask.get(taskId) ?? 0) + 1;
    this.#attemptsByTask.set(taskId, next);
    return next;
  }

  #hasCompletePair(): boolean {
    return (
      this.#state.answerFrame !== null &&
      this.#state.activeTask !== null &&
      this.#answerFrameElement !== null &&
      this.#stageTasks.has(this.#state.activeTask.id)
    );
  }

  /**
   * Read-only check called by main BEFORE registering a task (`lesson_set_micro_task`) or
   * drawing an answer frame (`board_add_answer_frame`). Never mutates runner state.
   */
  preflightToolCall(
    toolName: 'lesson_set_micro_task',
    input: McpToolInput<'lesson_set_micro_task'>,
  ): ToolPreflightOutcome;
  preflightToolCall(
    toolName: 'board_add_answer_frame',
    input: McpToolInput<'board_add_answer_frame'>,
  ): ToolPreflightOutcome;
  preflightToolCall(
    toolName: PreflightToolName,
    input: McpToolInput<'lesson_set_micro_task'> | McpToolInput<'board_add_answer_frame'>,
  ): ToolPreflightOutcome {
    if (toolName === SET_MICRO_TASK) {
      const parsed = parseToolInput(SET_MICRO_TASK, input);
      if (!parsed.ok) {
        return preflightReject('invalid_input', 'Invalid input for lesson_set_micro_task.');
      }
      const { lessonId, task } = parsed.data;
      if (
        this.#opts.lessonId !== undefined &&
        lessonId !== undefined &&
        lessonId !== this.#opts.lessonId
      ) {
        return preflightReject('lesson_mismatch', 'Micro-task targets a different lesson.');
      }
      if (this.#submittedTaskIds.has(task.id)) {
        return preflightReject(
          'task_already_submitted',
          'Micro-task answer has already been submitted.',
        );
      }
      if (this.#state.phase !== 'agent_turn') {
        return preflightReject('no_active_turn', 'No stage turn is active.');
      }
      if (this.#hasCompletePair()) {
        return preflightReject('stage_task_already_set', STAGE_TASK_ALREADY_SET_MESSAGE);
      }
      if (this.#answerFrameElement !== null && this.#state.answerFrame?.taskId === task.id) {
        const mismatch = compareTaskAndAnswerFrame(task, this.#answerFrameElement);
        if (mismatch !== null) {
          return preflightReject('task_frame_mismatch', MISMATCH_MESSAGES[mismatch]);
        }
      }
      return PREFLIGHT_ACCEPTED;
    }

    const parsed = parseToolInput(ADD_ANSWER_FRAME, input);
    if (!parsed.ok) {
      return preflightReject('invalid_input', 'Invalid input for board_add_answer_frame.');
    }
    const { element } = parsed.data;
    if (this.#submittedTaskIds.has(element.answer)) {
      return preflightReject(
        'task_already_submitted',
        'Micro-task answer has already been submitted.',
      );
    }
    if (this.#state.phase !== 'agent_turn') {
      return preflightReject('no_active_turn', 'No stage turn is active.');
    }
    if (this.#hasCompletePair()) {
      return preflightReject('stage_task_already_set', STAGE_TASK_ALREADY_SET_MESSAGE);
    }
    const task = this.#stageTasks.get(element.answer);
    if (!task) {
      return preflightReject(
        'task_not_registered',
        'No micro-task is registered for this answer frame. Call lesson_set_micro_task first.',
      );
    }
    const mismatch = compareTaskAndAnswerFrame(task, element);
    if (mismatch !== null) {
      return preflightReject('task_frame_mismatch', MISMATCH_MESSAGES[mismatch]);
    }
    return PREFLIGHT_ACCEPTED;
  }

  /**
   * Records a validated result from our own MCP server and returns a typed outcome.
   *
   * TRUST RULE (ADR 0014): This method MUST be called only by the app's own MCP host after zod
   * validation of both tool input and output. Never construct or forward reports from ACP
   * `tool_call` / `tool_call_update` events, display titles, or agent text.
   *
   * Validation & re-registration rules:
   * - Untrusted or malformed payloads are rejected with `invalid_report` without throwing raw
   *   contents.
   * - Reports targeting a different `lessonId` (when `options.lessonId` is configured) are
   *   rejected with `lesson_mismatch`.
   * - Re-registering a task id whose answer was already submitted is rejected with
   *   `task_already_submitted`.
   * - Only `lesson_set_micro_task`, `board_add_frame`, and `board_add_answer_frame` are tracked.
   *   Reports for all other valid catalog tools (e.g. `submit_verdict`, chat, other board tools)
   *   are accepted as a no-op in every phase.
   * - `lesson_set_micro_task` and `board_add_answer_frame` outside an active stage turn
   *   (`phase !== 'agent_turn'`) are rejected with `no_active_turn` without throwing and leave
   *   state unchanged so late reports never corrupt current state or become tool failures.
   *   `board_add_frame` outside `agent_turn` is accepted as a no-op without changing stage state.
   * - Before the stage has a complete task/frame pair, re-registering an unsubmitted task replaces
   *   it for the current stage. If an answer frame already references that task id (without a
   *   matched task yet), all matching fields (`check`, `unit`, `directions`, `options`) are
   *   re-validated via the same comparison used by `preflightToolCall()`.
   * - Once the stage has a complete task/frame pair, any further `lesson_set_micro_task` or
   *   `board_add_answer_frame` report is rejected with `stage_task_already_set` without replacing
   *   the first complete pair.
   */
  reportToolResult(call: ToolResultReport): ToolReportOutcome {
    const parsed = parseToolResultReport(call);
    if (!parsed.ok) {
      return reject('invalid_report', 'Invalid tool result report.');
    }

    const report = parsed.data;
    if (report.toolName === SET_MICRO_TASK) {
      if (
        report.output.taskId !== report.input.task.id ||
        report.output.check !== report.input.task.check
      ) {
        return reject('invalid_report', 'Invalid tool result report.');
      }
      if (
        this.#opts.lessonId !== undefined &&
        report.input.lessonId !== undefined &&
        report.input.lessonId !== this.#opts.lessonId
      ) {
        return reject('lesson_mismatch', 'Tool result targets a different lesson.');
      }
      if (this.#submittedTaskIds.has(report.input.task.id)) {
        return reject('task_already_submitted', 'Micro-task answer has already been submitted.');
      }
      if (this.#state.phase !== 'agent_turn') {
        return reject('no_active_turn', 'No stage turn is active.');
      }
      if (this.#hasCompletePair()) {
        return reject('stage_task_already_set', STAGE_TASK_ALREADY_SET_MESSAGE);
      }
      const task = report.input.task;
      this.#stageTasks.set(task.id, task);
      if (this.#state.answerFrame?.taskId === task.id) {
        return this.#resolveTask();
      }
      return ACCEPTED;
    }

    if (report.toolName === ADD_FRAME) {
      if (this.#state.phase !== 'agent_turn') return ACCEPTED;
      this.#patch({ activeFrameId: report.output.id });
      return ACCEPTED;
    }

    if (report.toolName === ADD_ANSWER_FRAME) {
      if (this.#state.phase !== 'agent_turn') {
        return reject('no_active_turn', 'No stage turn is active.');
      }
      if (this.#hasCompletePair()) {
        return reject('stage_task_already_set', STAGE_TASK_ALREADY_SET_MESSAGE);
      }
      this.#answerFrameElement = report.input.element;
      this.#patch({
        answerFrame: {
          frameId: report.output.id,
          taskId: report.input.element.answer,
          check: report.input.element.check,
        },
      });
      return this.#resolveTask();
    }

    // Untracked catalog tools (e.g. submit_verdict, other board/materials/learner tools) are
    // accepted as a no-op in every phase.
    return ACCEPTED;
  }

  #resolveTask(): ToolReportOutcome {
    const frame = this.#state.answerFrame;
    const frameElement = this.#answerFrameElement;
    if (!frame || !frameElement) return ACCEPTED;
    const task = this.#stageTasks.get(frame.taskId);
    if (!task) {
      this.#patch({ activeTask: null, stallReason: null });
      return ACCEPTED;
    }
    const mismatch = compareTaskAndAnswerFrame(task, frameElement);
    if (mismatch !== null) {
      this.#patch({ activeTask: null, stallReason: 'task_frame_mismatch' });
      return reject('task_frame_mismatch', MISMATCH_MESSAGES[mismatch]);
    }
    this.#patch({ activeTask: toPublicTask(task), stallReason: null });
    return ACCEPTED;
  }

  /** Sends the stage prompt to the agent and waits for the turn to end. */
  async runStage(stageId: string): Promise<LessonRunnerState> {
    if (this.#state.phase === 'agent_turn') throw new Error('A stage turn is already running.');
    const stage = this.#findStage(stageId);
    this.#stageTasks.clear();
    this.#answerFrameElement = null;
    this.#activeCheck = null;
    this.#acceptedVerdictForCheck = null;
    this.#previousLastCheck = null;
    this.#patch({
      phase: 'agent_turn',
      stageId: stage.id,
      activeFrameId: null,
      answerFrame: null,
      activeTask: null,
      attempt: 0,
      stallReason: null,
      stopReason: null,
      toolsCalled: [],
      foreignToolCalls: 0,
      lastCheck: null,
      hintLevel: 'none',
    });

    const { mcpServerName } = this.#opts;
    const unsubscribe = this.#opts.session.onEvent((event) => {
      if (event.type !== 'tool_call') return;
      if (event.identity?.serverName === mcpServerName) {
        this.#patch({ toolsCalled: [...this.#state.toolsCalled, event.identity.toolName] });
      } else {
        this.#patch({ foreignToolCalls: this.#state.foreignToolCalls + 1 });
      }
    });

    let result: PromptResult;
    try {
      const stageText = buildStagePrompt(this.#opts.prompts, this.#opts.template, stage);
      const text = this.#systemSent
        ? stageText
        : `${buildSystemPrompt(this.#opts.prompts, this.#opts.template, this.#opts.context)}\n\n${stageText}`;
      result = await this.#opts.session.prompt([{ type: 'text', text }]);
      this.#systemSent = true;
    } catch (error) {
      this.#patch({ phase: 'failed' });
      throw error;
    } finally {
      unsubscribe();
    }

    const taskReady = this.#hasCompletePair();
    this.#patch({ stopReason: result.stopReason });
    if (result.stopReason === 'end_turn') {
      if (!this.#state.answerFrame) {
        this.#patch({ phase: 'stalled', stallReason: 'no_answer_frame' });
      } else if (!this.#state.activeTask) {
        this.#patch({
          phase: 'stalled',
          stallReason: this.#state.stallReason ?? 'task_not_registered',
        });
      } else {
        this.#patch({ phase: 'awaiting_answer', stallReason: null });
      }
    } else if (keepsReadyTaskAwaiting(result.stopReason) && taskReady) {
      this.#patch({ phase: 'awaiting_answer', stallReason: null });
    } else {
      this.#patch({ phase: 'failed' });
    }
    return this.#state;
  }

  /**
   * Checks the student's answer. number/direction/choice are graded here by code and increment
   * `attempt` immediately; freehand (`answer` omitted) starts an active model check (phase
   * `needs_model`) without incrementing `attempt` until a verdict is accepted.
   *
   * After `partial` or `wrong`, the same task may be submitted again until `correct`.
   * Throws `LessonRunnerError` with code:
   * - `check_in_progress` when a freehand model check is already active
   * - `task_already_correct` when the task already received a `correct` verdict
   * - `cannot_submit` in other phases or when no task/frame is ready
   * - `invalid_answer` when the answer is missing, malformed, or wrong type (no state change)
   *
   * Returns the internal `CheckResult` (including `rubric` for host/model grading of freehand
   * tasks). Never send it directly over IPC or write it to logs; use `toPublicCheckResult()` or
   * `getState().lastCheck` (student-safe `PublicCheckResult`) instead.
   */
  submitAnswer(answer?: AnswerValue | null): CheckResult {
    const { phase, activeTask, answerFrame, hintLevel, lastCheck } = this.#state;
    if (phase === 'needs_model') {
      throw new LessonRunnerError('check_in_progress', 'A model check is already in progress.');
    }
    const lastVerdictStatus = lastCheck?.kind === 'verdict' ? lastCheck.verdict.status : null;
    if (phase === 'checked' && lastVerdictStatus === 'correct') {
      throw new LessonRunnerError(
        'task_already_correct',
        'Task has already been answered correctly.',
      );
    }
    const canRetry =
      phase === 'checked' && (lastVerdictStatus === 'partial' || lastVerdictStatus === 'wrong');
    const fullTask = activeTask ? this.#stageTasks.get(activeTask.id) : undefined;
    if ((phase !== 'awaiting_answer' && !canRetry) || !activeTask || !fullTask || !answerFrame) {
      throw new LessonRunnerError('cannot_submit', `Cannot submit an answer in phase "${phase}".`);
    }

    const validatedAnswer = validateSubmittedAnswer(fullTask, answer);
    const result = checkAnswer(fullTask, validatedAnswer, {
      frameId: answerFrame.frameId,
      hintLevel,
      language: this.#opts.prompts.language,
    });
    this.#submittedTaskIds.add(fullTask.id);
    if (result.kind === 'needs_model') {
      this.#previousLastCheck = lastCheck;
      this.#acceptedVerdictForCheck = null;
      this.#activeCheck = { taskId: fullTask.id, frameId: answerFrame.frameId };
      this.#patch({
        lastCheck: toPublicCheckResult(result),
        phase: 'needs_model',
      });
      return result;
    }

    const nextAttempt = this.#incrementAttempt(fullTask.id);
    this.#acceptedVerdictForCheck = null;
    this.#previousLastCheck = null;
    this.#patch({
      lastCheck: toPublicCheckResult(result),
      phase: 'checked',
      attempt: nextAttempt,
    });
    return result;
  }

  /**
   * Accepts a model verdict from `submit_verdict` for the currently active `freehand` check.
   * Accepts only when a check is active, `taskId` matches, `frameId` matches or is omitted, and
   * no verdict has been accepted for this check yet. On acceptance, moves to `checked` and
   * increments `attempt` by one.
   */
  acceptVerdict(input: SubmitVerdictInput): VerdictOutcome {
    const parsed = SubmitVerdictInput.safeParse(input);
    if (!parsed.success) {
      return rejectVerdict('invalid_verdict', 'Invalid verdict payload.');
    }
    const data = parsed.data;
    const active = this.#activeCheck;
    if (!active) {
      const prev = this.#acceptedVerdictForCheck;
      if (
        this.#state.phase === 'checked' &&
        prev !== null &&
        data.taskId === prev.taskId &&
        (data.frameId === undefined || data.frameId === prev.frameId)
      ) {
        return rejectVerdict(
          'verdict_already_submitted',
          'A verdict has already been accepted for this check.',
        );
      }
      return rejectVerdict('no_active_check', 'No model check is currently active.');
    }

    if (data.taskId !== active.taskId) {
      return rejectVerdict('verdict_mismatch', 'Verdict taskId does not match the active check.');
    }
    if (data.frameId !== undefined && data.frameId !== active.frameId) {
      return rejectVerdict('verdict_mismatch', 'Verdict frameId does not match the active check.');
    }

    const fullTask = this.#stageTasks.get(active.taskId);
    const nextHintAvailable =
      data.status === 'correct'
        ? false
        : (fullTask?.hints?.some(
            (step) => HINT_RANK[step.level] > HINT_RANK[this.#state.hintLevel],
          ) ?? false);

    const verdict: Verdict = Verdict.parse({
      taskId: data.taskId,
      frameId: active.frameId,
      status: data.status,
      summary: data.summary,
      ...(data.comments !== undefined && data.comments.length > 0
        ? { comments: data.comments }
        : {}),
      checkedBy: 'model',
      nextHintAvailable,
    });

    this.#activeCheck = null;
    this.#acceptedVerdictForCheck = { taskId: active.taskId, frameId: active.frameId };
    this.#previousLastCheck = null;
    const nextAttempt = this.#incrementAttempt(active.taskId);
    this.#patch({
      phase: 'checked',
      lastCheck: toPublicCheckResult({ kind: 'verdict', verdict }),
      attempt: nextAttempt,
    });
    return { accepted: true, verdict };
  }

  /**
   * Cancels the active `freehand` model check, returning to `awaiting_answer` without counting
   * as an attempt. Restores the previous verdict (if retrying) or clears `lastCheck`.
   */
  cancelActiveCheck(): EndCheckOutcome {
    return this.#endActiveCheck('cancelled');
  }

  /**
   * Ends the active `freehand` model check after a failure or turn completion without a verdict,
   * returning to `awaiting_answer` without counting as an attempt.
   */
  failActiveCheck(reason: 'failed' | 'no_verdict' = 'failed'): EndCheckOutcome {
    return this.#endActiveCheck(reason);
  }

  #endActiveCheck(reason: EndCheckReason): EndCheckOutcome {
    if (!this.#activeCheck || this.#state.phase !== 'needs_model') {
      return {
        ended: false,
        code: 'no_active_check',
        message: 'No model check is currently active.',
      };
    }
    const restoredLastCheck = this.#previousLastCheck;
    this.#activeCheck = null;
    this.#previousLastCheck = null;
    this.#patch({
      phase: 'awaiting_answer',
      lastCheck: restoredLastCheck,
    });
    return { ended: true, reason, state: this.#state };
  }

  #findStage(stageId: string): LessonTemplateStage {
    const stage = this.#opts.template.stages.find((s) => s.id === stageId);
    if (!stage) {
      throw new Error(
        `Stage "${stageId}" is not in template "${this.#opts.template.id}" (stages: ${this.#opts.template.stages.map((s) => s.id).join(', ')}).`,
      );
    }
    return stage;
  }
}
