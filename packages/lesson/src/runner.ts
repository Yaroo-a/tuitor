// Lesson runner (LESSON-01, updated for CONTRACT-08 in LESSON-07).
//
// Flow: runStage() sends the stage prompt (system prompt only on the first turn) to the agent
// session; the agent registers a micro-task via `lesson_set_micro_task` and places the board
// elements including `board_add_answer_frame`; the app's MCP host reports validated tool results
// via reportToolResult(). When an answer frame and its micro-task are matched (in either order),
// the runner waits for the student's answer (phase `awaiting_answer`). submitAnswer() checks
// number/direction/choice with @tutor/checkers; freehand becomes `needs_model` (the «Перевір»
// flow itself is AGENT-05).
//
// Trust & leakage boundary (docs/adr/0014-micro-task-registration.md):
// - reportToolResult() MUST be called only by the app's own MCP host after zod validation of
//   tool input and output — NEVER from ACP `tool_call` / `tool_call_update` events, display
//   titles, or agent text.
// - Full `MicroTask` objects (expectedAnswer, tolerance, hints, rubric) stay private inside the
//   runner. getState() (meant for IPC/renderer) exposes only `PublicMicroTask` (via
//   `toPublicMicroTask`) and `PublicCheckResult` (omits `rubric` on `needs_model`).
// - Error messages and rejection outcomes never echo raw task contents or validation inputs.
import { checkAnswer } from '@tutor/checkers';
import type { CheckResult, CodeVerdictResult, NeedsModelResult } from '@tutor/checkers';
import { parseToolResultReport, toPublicMicroTask } from '@tutor/contracts';
import type {
  AgentSession,
  AnswerValue,
  BoardElementId,
  CheckType,
  HintLevel,
  LessonId,
  LessonTemplate,
  LessonTemplateStage,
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

/**
 * Rejection codes returned by `reportToolResult()` so the MCP host can turn rejections into
 * safe tool errors without exposing task contents.
 */
export type ToolReportRejectionCode =
  | 'invalid_report'
  | 'no_active_turn'
  | 'lesson_mismatch'
  | 'task_already_submitted'
  | 'task_frame_mismatch';

/**
 * Outcome returned by `reportToolResult()`.
 *
 * Note on `task_frame_mismatch`: this rejection is returned **after** the runner has already
 * updated state (recorded the task or answer frame and set `activeTask: null` with
 * `stallReason: 'task_frame_mismatch'`). The board/task side effect did happen; the host should
 * tell the model to fix the check type, not to repeat the same call blindly.
 */
export type ToolReportOutcome =
  | { readonly accepted: true }
  | {
      readonly accepted: false;
      readonly code: ToolReportRejectionCode;
      readonly message: string;
    };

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
  readonly prompts: TutorPromptTexts;
  readonly context: LessonPromptContext;
  /** Name under which our MCP server is registered in the session (from app config). */
  readonly mcpServerName: string;
  /** Optional lesson id used to reject `lesson_set_micro_task` reports targeting another lesson. */
  readonly lessonId?: LessonId;
}

const ADD_ANSWER_FRAME = 'board_add_answer_frame';
const ADD_FRAME = 'board_add_frame';
const SET_MICRO_TASK = 'lesson_set_micro_task';

const ACCEPTED: ToolReportOutcome = { accepted: true };

function reject(code: ToolReportRejectionCode, message: string): ToolReportOutcome {
  return { accepted: false, code, message };
}

function toPublicTask(task: MicroTask): PublicMicroTask {
  try {
    return toPublicMicroTask(task);
  } catch {
    throw new Error('Failed to project micro-task to public form.');
  }
}

function toPublicCheckResult(result: CheckResult): PublicCheckResult {
  if (result.kind === 'verdict') return result;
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
  #systemSent = false;
  #state: LessonRunnerState = {
    phase: 'idle',
    stageId: null,
    activeFrameId: null,
    answerFrame: null,
    activeTask: null,
    hintLevel: 'none',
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
   *   (`phase !== 'agent_turn'`) are rejected with `no_active_turn` so ended turns never corrupt
   *   current state. `board_add_frame` outside `agent_turn` (e.g. the model draws while the
   *   student is answering or during a check) is a legitimate board action, so it is accepted as
   *   a no-op without changing stage state. Note: `ToolResultReport` has no
   *   `turnId`/`stageId`/`callId`, so the host must not deliver delayed in-flight reports from a
   *   previous stage after a new turn starts.
   * - Re-registering an unsubmitted task replaces it for the current stage. If an answer frame
   *   already references that task id, check types are re-validated immediately: a match updates
   *   `activeTask` (public projection) and clears any previous mismatch; a mismatch sets
   *   `activeTask: null`, `stallReason: 'task_frame_mismatch'`, and returns
   *   `task_frame_mismatch` (the side effect already happened — tell the model to fix the check
   *   type, not to repeat the call blindly).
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
      const task = report.input.task;
      this.#stageTasks.set(task.id, task);
      if (this.#state.answerFrame?.taskId === task.id) {
        return this.#resolveTask()
          ? ACCEPTED
          : reject('task_frame_mismatch', 'Micro-task check type does not match the answer frame.');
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
      this.#patch({
        answerFrame: {
          frameId: report.output.id,
          taskId: report.input.element.answer,
          check: report.input.element.check,
        },
      });
      if (!this.#resolveTask()) {
        return reject(
          'task_frame_mismatch',
          'Micro-task check type does not match the answer frame.',
        );
      }
      return ACCEPTED;
    }

    // Untracked catalog tools (e.g. submit_verdict, other board/materials/learner tools) are
    // accepted as a no-op in every phase.
    return ACCEPTED;
  }

  #resolveTask(): boolean {
    const frame = this.#state.answerFrame;
    if (!frame) return true;
    const task = this.#stageTasks.get(frame.taskId);
    if (!task) {
      this.#patch({ activeTask: null, stallReason: null });
      return true;
    }
    if (task.check !== frame.check) {
      this.#patch({ activeTask: null, stallReason: 'task_frame_mismatch' });
      return false;
    }
    this.#patch({ activeTask: toPublicTask(task), stallReason: null });
    return true;
  }

  /** Sends the stage prompt to the agent and waits for the turn to end. */
  async runStage(stageId: string): Promise<LessonRunnerState> {
    if (this.#state.phase === 'agent_turn') throw new Error('A stage turn is already running.');
    const stage = this.#findStage(stageId);
    this.#stageTasks.clear();
    this.#patch({
      phase: 'agent_turn',
      stageId: stage.id,
      activeFrameId: null,
      answerFrame: null,
      activeTask: null,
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

    this.#patch({ stopReason: result.stopReason });
    if (result.stopReason !== 'end_turn') {
      this.#patch({ phase: 'failed' });
    } else if (!this.#state.answerFrame) {
      this.#patch({ phase: 'stalled', stallReason: 'no_answer_frame' });
    } else if (!this.#state.activeTask) {
      this.#patch({
        phase: 'stalled',
        stallReason: this.#state.stallReason ?? 'task_not_registered',
      });
    } else {
      this.#patch({ phase: 'awaiting_answer', stallReason: null });
    }
    return this.#state;
  }

  /**
   * Checks the student's answer. number/direction/choice are graded here by code; freehand
   * (`answer` omitted) yields `needs_model` for the «Перевір» flow (AGENT-05).
   *
   * Returns the full `CheckResult` (including `rubric` for host/model grading of freehand tasks).
   * Never send the returned value over IPC or write it to logs; use `getState().lastCheck`
   * (student-safe `PublicCheckResult`) instead.
   */
  submitAnswer(answer?: AnswerValue | null): CheckResult {
    const { phase, activeTask, answerFrame, hintLevel } = this.#state;
    const fullTask = activeTask ? this.#stageTasks.get(activeTask.id) : undefined;
    if (phase !== 'awaiting_answer' || !activeTask || !fullTask || !answerFrame) {
      throw new Error(`Cannot submit an answer in phase "${phase}".`);
    }
    const result = checkAnswer(fullTask, answer, { frameId: answerFrame.frameId, hintLevel });
    this.#submittedTaskIds.add(fullTask.id);
    this.#patch({
      lastCheck: toPublicCheckResult(result),
      phase: result.kind === 'needs_model' ? 'needs_model' : 'checked',
    });
    return result;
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
